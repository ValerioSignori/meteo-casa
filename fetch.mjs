// Legge il sensore SwitchBot e aggiunge la lettura ai file in data/. Gira in GitHub Actions.
import { createHmac, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const { SWITCHBOT_TOKEN: token, SWITCHBOT_SECRET: secret, DEVICE_ID: id } = process.env;
const TZ = process.env.TZ_NAME || 'Europe/Rome';
if (!token || !secret) throw new Error('Mancano i secret SWITCHBOT_TOKEN / SWITCHBOT_SECRET');

async function api(path) {
  const t = String(Date.now()), nonce = randomUUID();
  const sign = createHmac('sha256', secret).update(token + t + nonce).digest('base64');
  const r = await fetch('https://api.switch-bot.com/v1.1' + path, {
    headers: { Authorization: token, sign, t, nonce, 'Content-Type': 'application/json' },
  });
  const j = await r.json();
  if (j.statusCode !== 100) throw new Error(`SwitchBot ${j.statusCode}: ${j.message}`);
  return j.body;
}

// Primo avvio: senza DEVICE_ID stampa i dispositivi, così si copia l'id giusto.
if (!id) {
  console.log(JSON.stringify(await api('/devices'), null, 2));
  throw new Error('Imposta il secret DEVICE_ID con il deviceId del sensore qui sopra');
}

const s = await api(`/devices/${id}/status`);
if (typeof s.temperature !== 'number') throw new Error('Risposta senza temperatura: ' + JSON.stringify(s));

const now = Math.floor(Date.now() / 1000);
const day = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date()); // YYYY-MM-DD ora locale
const read = (f, def) => readFile(f, 'utf8').then(JSON.parse, () => def);

await mkdir('data', { recursive: true });
const pts = await read(`data/${day}.json`, []);
pts.push([now, s.temperature, s.humidity]);
const temps = pts.map(p => p[1]);
const daily = await read('data/daily.json', {});
daily[day] = { min: Math.min(...temps), max: Math.max(...temps) };

await writeFile(`data/${day}.json`, JSON.stringify(pts));
await writeFile('data/daily.json', JSON.stringify(daily));
await writeFile('data/latest.json', JSON.stringify({ t: now, temperature: s.temperature, humidity: s.humidity, battery: s.battery }));
console.log(day, s.temperature, '°C', s.humidity, '%');
