// Stazione Meteopassione di Salò (lago, 82 m): la pagina contiene le ultime 24 ore ogni 5 minuti.
export const STATION_URL = 'https://meteopassione.com/stazioni/salo-lago-di-garda';

// "10-12-2026 18:55" (ora italiana) -> secondi epoch
export function romeToEpoch(s) {
  const [, d, m, y, hh, mm] = s.match(/^(\d\d)-(\d\d)-(\d{4}) (\d\d):(\d\d)$/);
  const guess = Date.UTC(+y, m - 1, +d, +hh, +mm);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(guess).map(x => [x.type, x.value]));
  const asLocal = Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute);
  return (guess - (asLocal - guess)) / 1000;
}

// Restituisce [[t, temp, hum], ...]; lancia un errore se la pagina cambia formato.
export function parseStation(html) {
  const labels = html.match(/var label = \[([\s\S]*?)\];/)?.[1].match(/'[^']+'/g)?.map(s => s.slice(1, -1));
  const series = name => html.match(new RegExp(`label: '${name}',\\s*data: \\[([^\\]]*)\\]`))?.[1]
    .split(',').filter(x => x.trim() !== '').map(Number);
  const temp = series('Temperatura'), hum = series('Umidità');
  if (!labels?.length || temp?.length !== labels.length || hum?.length !== labels.length)
    throw new Error('Formato pagina Meteopassione cambiato');
  return labels.map((l, i) => [romeToEpoch(l), temp[i], hum[i]]).filter(p => Number.isFinite(p[1]));
}
