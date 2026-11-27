import { PLACES, RIDE, COMMUTE_MIN } from './config.js';

const HOUR = 3_600_000;

async function hourly(place) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}`
    + '&hourly=temperature_2m,precipitation,wind_gusts_10m&wind_speed_unit=kmh&timezone=Europe%2FLondon&forecast_days=3';
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Forecast unavailable (${r.status})`);
  const j = await r.json();
  return j.hourly.time.map((t, i) => ({
    t: new Date(t).getTime(),
    temp: j.hourly.temperature_2m[i],
    rain: j.hourly.precipitation[i],
    gust: j.hourly.wind_gusts_10m[i],
  }));
}

export async function getForecast() {
  const [home, uni] = await Promise.all([hourly(PLACES.home), hourly(PLACES.uni)]);
  return { home, uni };
}

function worst(series, from, to) {
  const hrs = series.filter(h => h.t >= from - HOUR && h.t <= to);
  if (!hrs.length) return null;
  return {
    gust: Math.max(...hrs.map(h => h.gust)),
    rain: Math.max(...hrs.map(h => h.rain)),
    temp: Math.min(...hrs.map(h => h.temp)),
  };
}

/** Verdict for the trip there (before first lecture) and back (after the last one). */
export function rideVerdict(fc, firstStart, lastEnd) {
  const out = firstStart - COMMUTE_MIN * 60_000;
  const legs = [worst(fc.home, out, firstStart), worst(fc.uni, out, firstStart),
    worst(fc.uni, lastEnd, lastEnd + COMMUTE_MIN * 60_000), worst(fc.home, lastEnd, lastEnd + COMMUTE_MIN * 60_000)]
    .filter(Boolean);
  if (!legs.length) return null;
  const w = {
    gust: Math.max(...legs.map(l => l.gust)),
    rain: Math.max(...legs.map(l => l.rain)),
    temp: Math.min(...legs.map(l => l.temp)),
  };
  const reasons = [];
  let level = 'ok';
  const bump = (l, why) => { reasons.push(why); if (l === 'no' || level === 'ok') level = l; };
  if (w.gust >= RIDE.noGust) bump('no', `gusts ${Math.round(w.gust)} km/h`);
  else if (w.gust >= RIDE.careGust) bump('care', `gusty, ${Math.round(w.gust)} km/h`);
  if (w.rain >= RIDE.noRain) bump('no', `heavy rain ${w.rain.toFixed(1)} mm/h`);
  else if (w.rain >= RIDE.careRain) bump('care', `showers ${w.rain.toFixed(1)} mm/h`);
  if (w.temp <= RIDE.noTemp) bump('no', `ice risk, ${Math.round(w.temp)} °C`);
  else if (w.temp <= RIDE.careTemp) bump('care', `cold, ${Math.round(w.temp)} °C`);
  const label = { ok: 'Ride', care: 'Ride, with care', no: 'Train' }[level];
  return { level, label, reasons, ...w, leaveAt: out };
}
