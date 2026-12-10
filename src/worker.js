// Cloudflare Worker: legge il sensore SwitchBot ogni minuto (cron) e serve i dati al sito (public/).
import { STATION_URL, parseStation } from './station.js';
const TZ = 'Europe/Rome';
const dayOf = ms => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(ms); // YYYY-MM-DD ora locale
const enc = new TextEncoder();

async function switchbot(env, path) {
  const t = String(Date.now()), nonce = crypto.randomUUID();
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SWITCHBOT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(env.SWITCHBOT_TOKEN + t + nonce)));
  const r = await fetch('https://api.switch-bot.com/v1.1' + path, {
    headers: { Authorization: env.SWITCHBOT_TOKEN, sign: btoa(String.fromCharCode(...sig)), t, nonce, 'Content-Type': 'application/json' },
  });
  const j = await r.json();
  if (j.statusCode !== 100) throw new Error(`SwitchBot ${j.statusCode}: ${j.message}`);
  return j.body;
}

const json = data => Response.json(data, { headers: { 'Cache-Control': 'no-store' } });

const upsertDaily = (env, table, day, temp) => env.DB.prepare(`INSERT INTO ${table} (day, lo, hi, sum, n) VALUES (?1, ?2, ?2, ?2, 1) ON CONFLICT(day) DO UPDATE SET lo = min(${table}.lo, excluded.lo), hi = max(${table}.hi, excluded.hi), sum = ${table}.sum + excluded.sum, n = ${table}.n + 1`).bind(day, temp);

async function readSensor(env) {
  const s = await switchbot(env, `/devices/${env.DEVICE_ID}/status`);
  if (typeof s.temperature !== 'number') throw new Error('Risposta senza temperatura: ' + JSON.stringify(s));
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT OR REPLACE INTO readings (t, day, temp, hum, bat) VALUES (?, ?, ?, ?, ?)')
      .bind(Math.floor(now / 1000), dayOf(now), s.temperature, s.humidity ?? null, s.battery ?? null),
    upsertDaily(env, 'daily', dayOf(now), s.temperature),
  ]);
}

// Salva solo i punti più recenti dell'ultimo già salvato, così ogni dato entra una volta sola.
async function readStation(env) {
  const r = await fetch(STATION_URL, { headers: { 'User-Agent': 'Mozilla/5.0 (meteo-casa, lettura ogni 10 min)' } });
  if (!r.ok) throw new Error('Meteopassione HTTP ' + r.status);
  const pts = parseStation(await r.text());
  const last = (await env.DB.prepare('SELECT max(t) t FROM station').first())?.t ?? 0;
  const fresh = pts.filter(p => p[0] > last);
  if (!fresh.length) return;
  await env.DB.batch(fresh.flatMap(([t, temp, hum]) => {
    const day = dayOf(t * 1000);
    return [env.DB.prepare('INSERT OR IGNORE INTO station (t, day, temp, hum) VALUES (?, ?, ?, ?)').bind(t, day, temp, hum),
            upsertDaily(env, 'station_daily', day, temp)];
  }));
}

export default {
  async scheduled(event, env) {
    const jobs = [readSensor(env)];
    if (new Date(event.scheduledTime).getUTCMinutes() % 10 === 0) jobs.push(readStation(env)); // ogni 10 minuti, per rispetto del sito
    const errs = (await Promise.allSettled(jobs)).filter(r => r.status === 'rejected');
    if (errs.length) throw errs[0].reason;
  },

  // Solo /api/* arriva qui: il resto (index.html) lo servono gli asset statici.
  // /api/... = sensore SwitchBot (collina), /api/station/... = stazione Meteopassione (centro, lago)
  async fetch(req, env) {
    const m = new URL(req.url).pathname.match(/^\/api\/(station\/)?(latest|daily|\d{4}-\d{2}-\d{2})\.json$/);
    if (!m) return new Response('non trovato', { status: 404 });
    const [rows, daily] = m[1] ? ['station', 'station_daily'] : ['readings', 'daily'];
    if (m[2] === 'latest') {
      const r = await env.DB.prepare(`SELECT t, temp AS temperature, hum AS humidity FROM ${rows} ORDER BY t DESC LIMIT 1`).first();
      return r ? json(r) : new Response('nessun dato', { status: 404 });
    }
    if (m[2] === 'daily') {
      const { results } = await env.DB.prepare(`SELECT day, lo, hi, sum, n FROM ${daily} ORDER BY day`).all();
      return json(Object.fromEntries(results.map(r => [r.day, { min: r.lo, max: r.hi, avg: r.n ? +(r.sum / r.n).toFixed(2) : null }])));
    }
    return json(await env.DB.prepare(`SELECT t, temp, hum FROM ${rows} WHERE day = ? ORDER BY t`).bind(m[2]).raw());
  },
};
