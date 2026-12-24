/** אבק ואיכות אוויר מ-Open-Meteo Air Quality (מודל CAMS). */
import { ForecastError, getJson, isoDate } from './openmeteo';

export const AIR_API = 'https://air-quality-api.open-meteo.com/v1/air-quality';
/** טווח התחזית של CAMS ב-Open-Meteo, בימים */
export const AIR_MAX_DAYS = 5;

export interface AirQuality {
  fetchedAt: number;
  /** הערכים הגבוהים ביותר בשעות הטיול, בכל הנקודות. null כשאין נתונים */
  eaqi: number | null;
  pm10: number | null;
  pm25: number | null;
  dust: number | null;
  /** שעת השיא של המדד, אלפיות שנייה UTC */
  peakAt: number | null;
  /** חלק שעות הטיול שיש עליהן נתונים, 0-1 */
  coverage: number;
}

/** דרגות מדד איכות האוויר האירופי (EAQI) כפי ש-Open-Meteo מפרסם: 0-20 טוב, 20-40 סביר, 40-60 בינוני, 60-80 גרוע, 80-100 גרוע מאוד, מעל 100 גרוע במיוחד */
export function eaqiBand(v: number): { name: string; level: 0 | 1 | 2 | 3 } {
  if (v < 20) return { name: 'טוב', level: 0 };
  if (v < 40) return { name: 'סביר', level: 0 };
  if (v < 60) return { name: 'בינוני', level: 0 };
  if (v < 80) return { name: 'גרוע', level: 1 };
  if (v < 100) return { name: 'גרוע מאוד', level: 2 };
  return { name: 'גרוע במיוחד', level: 3 };
}

export function summarizeAir(list: { hourly?: Record<string, unknown> }[], startMs: number, endMs: number, now: number): AirQuality {
  const out: AirQuality = { fetchedAt: now, eaqi: null, pm10: null, pm25: null, dust: null, peakAt: null, coverage: 0 };
  const needed = Math.max(1, Math.round((endMs - startMs) / 3600000) + 1);
  for (const loc of list) {
    const h = loc.hourly ?? {};
    const time = Array.isArray(h.time) ? (h.time as number[]) : [];
    const col = (k: string) => (Array.isArray(h[k]) ? (h[k] as (number | null)[]) : []);
    const aq = col('european_aqi'), pm10 = col('pm10'), pm25 = col('pm2_5'), dust = col('dust');
    let have = 0;
    for (let i = 0; i < time.length; i++) {
      const t = time[i] * 1000;
      if (t < startMs - 1800000 || t > endMs + 1800000) continue;
      if (typeof aq[i] === 'number') { have++; if (out.eaqi == null || aq[i]! > out.eaqi) { out.eaqi = aq[i]!; out.peakAt = t; } }
      if (typeof pm10[i] === 'number' && (out.pm10 == null || pm10[i]! > out.pm10)) out.pm10 = pm10[i]!;
      if (typeof pm25[i] === 'number' && (out.pm25 == null || pm25[i]! > out.pm25)) out.pm25 = pm25[i]!;
      if (typeof dust[i] === 'number' && (out.dust == null || dust[i]! > out.dust)) out.dust = dust[i]!;
    }
    out.coverage = Math.max(out.coverage, Math.min(1, have / needed));
  }
  return out;
}

export async function fetchAir(points: { lat: number; lon: number }[], startMs: number, endMs: number, fetchFn: (u: string) => Promise<Response> = (u) => fetch(u), now = Date.now()): Promise<AirQuality> {
  if (startMs > now + AIR_MAX_DAYS * 86400000) throw new ForecastError(`תחזית איכות האוויר מגיעה עד ${AIR_MAX_DAYS} ימים קדימה. הטיול מעבר לטווח.`, 'range');
  const end = Math.min(endMs, now + AIR_MAX_DAYS * 86400000);
  const url = `${AIR_API}?latitude=${points.map((p) => p.lat.toFixed(3)).join(',')}&longitude=${points.map((p) => p.lon.toFixed(3)).join(',')}`
    + `&hourly=european_aqi,pm10,pm2_5,dust&start_date=${isoDate(startMs)}&end_date=${isoDate(end)}&timeformat=unixtime&timezone=GMT`;
  const body = await getJson(url, fetchFn);
  return summarizeAir(Array.isArray(body) ? body : [body], startMs, endMs, now);
}
