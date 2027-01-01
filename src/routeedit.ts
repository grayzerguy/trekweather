/** עריכת מסלול בזמן ניווט: שומרים את המסלול עד נקודת החיתוך ומחליפים את ההמשך בקו חדש. לוגיקה בלבד. */
import { cumulativeDistance } from './geo';
import { distM } from './router';
import type { Trip } from './types';

export const EDIT_NOTE = 'המשך המסלול נערך בזמן ניווט לפי נתוני OpenStreetMap, שאינם מאומתים.';
export const NAV_ACTIVE_KEY = 'tw-nav-active';
const RESUME_MAX_MS = 12 * 3600000;

export interface TailPoint { lat: number; lon: number; ele: number }

/**
 * מחזיר טיול חדש: הנקודות עד cutM לאורך המסלול, ואחריהן tail. הפסקות ולינות שמעבר לחיתוך נמחקות,
 * והתחזית נשמרת רק לחלק שלא השתנה. null כשאין מספיק נקודות.
 */
export function spliceTrip(trip: Trip, cutM: number, tail: TailPoint[]): Trip | null {
  const n = trip.lat.length;
  if (n < 2 || tail.length < 1 || !Number.isFinite(cutM)) return null;
  const dist = cumulativeDistance(trip.lat, trip.lon);
  const cut = Math.max(0, Math.min(dist[n - 1], cutM));
  const lat: number[] = [], lon: number[] = [], ele: number[] = [];
  let i = 0;
  for (; i < n && dist[i] <= cut + 1e-6; i++) { lat.push(trip.lat[i]); lon.push(trip.lon[i]); ele.push(trip.ele[i]); }
  if (i < n && i > 0 && cut - dist[i - 1] > 1) {
    const f = (cut - dist[i - 1]) / (dist[i] - dist[i - 1]);
    lat.push(trip.lat[i - 1] + (trip.lat[i] - trip.lat[i - 1]) * f);
    lon.push(trip.lon[i - 1] + (trip.lon[i] - trip.lon[i - 1]) * f);
    const e0 = trip.ele[i - 1], e1 = trip.ele[i];
    ele.push(Number.isFinite(e0) && Number.isFinite(e1) ? e0 + (e1 - e0) * f : NaN);
  }
  for (const p of tail) {
    const k = lat.length - 1;
    if (k >= 0 && distM(lat[k], lon[k], p.lat, p.lon) < 2) continue;
    lat.push(p.lat); lon.push(p.lon); ele.push(p.ele);
  }
  if (lat.length < 2) return null;
  const known = ele.filter(Number.isFinite).length;
  const cutKm = cut / 1000;
  const fc = trip.forecast ? { ...trip.forecast, points: trip.forecast.points.filter((p) => p.distM <= cut) } : null;
  return {
    ...trip,
    lat, lon, ele,
    eleSource: known === 0 ? 'none' : known < ele.length ? 'gpx-partial' : trip.eleSource === 'none' ? 'copernicus' : trip.eleSource,
    plan: { ...trip.plan, breaks: trip.plan.breaks.filter((b) => b.km <= cutKm), nights: trip.plan.nights.filter((x) => x.km <= cutKm) },
    forecast: fc && fc.points.length ? fc : null,
    flood: null, pois: null, air: null, airError: undefined, lastCheck: null, prevCheck: null,
    warnings: trip.warnings.includes(EDIT_NOTE) ? trip.warnings : [...trip.warnings, EDIT_NOTE],
  };
}

/** הטיול שהיה פתוח בניווט כשהדף נסגר, אם זה קרה לאחרונה; אחרת null */
export function resumeNavId(raw: string | null, now: number): string | null {
  if (!raw) return null;
  const m = /^([\w-]+)\|(\d+)$/.exec(raw);
  if (!m) return null;
  const at = Number(m[2]);
  return now >= at && now - at <= RESUME_MAX_MS ? m[1] : null;
}
export const navActiveValue = (id: string, now: number) => `${id}|${now}`;
