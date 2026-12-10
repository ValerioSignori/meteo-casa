// Cloudflare Worker: legge il sensore SwitchBot ogni minuto (cron) e serve i dati al sito (public/).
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

export default {
  async scheduled(_event, env) {
    const s = await switchbot(env, `/devices/${env.DEVICE_ID}/status`);
    if (typeof s.temperature !== 'number') throw new Error('Risposta senza temperatura: ' + JSON.stringify(s));
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('INSERT OR REPLACE INTO readings (t, day, temp, hum, bat) VALUES (?, ?, ?, ?, ?)')
        .bind(Math.floor(now / 1000), dayOf(now), s.temperature, s.humidity ?? null, s.battery ?? null),
      env.DB.prepare('INSERT INTO daily (day, lo, hi, sum, n) VALUES (?1, ?2, ?2, ?2, 1) ON CONFLICT(day) DO UPDATE SET lo = min(daily.lo, excluded.lo), hi = max(daily.hi, excluded.hi), sum = daily.sum + excluded.sum, n = daily.n + 1')
        .bind(dayOf(now), s.temperature),
    ]);
  },

  // Solo /api/* arriva qui: il resto (index.html) lo servono gli asset statici.
  async fetch(req, env) {
    const p = new URL(req.url).pathname;
    if (p === '/api/latest.json') {
      const r = await env.DB.prepare('SELECT t, temp AS temperature, hum AS humidity, bat AS battery FROM readings ORDER BY t DESC LIMIT 1').first();
      return r ? json(r) : new Response('nessun dato', { status: 404 });
    }
    if (p === '/api/daily.json') {
      const { results } = await env.DB.prepare('SELECT day, lo, hi, sum, n FROM daily ORDER BY day').all();
      return json(Object.fromEntries(results.map(r => [r.day, { min: r.lo, max: r.hi, avg: r.n ? +(r.sum / r.n).toFixed(2) : null }])));
    }
    const m = p.match(/^\/api\/(\d{4}-\d{2}-\d{2})\.json$/);
    if (m) return json(await env.DB.prepare('SELECT t, temp, hum FROM readings WHERE day = ? ORDER BY t').bind(m[1]).raw());
    return new Response('non trovato', { status: 404 });
  },
};
