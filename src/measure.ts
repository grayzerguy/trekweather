/** מדידת מרחק על המפה מנקודה לנקודה: מרחק בקו אווירי לכל קטע, סכום וכיוון. לוגיקה בלבד. */
import { haversine } from './geo';
import { bearing } from './nav';

export interface MeasureStats {
  /** אורך כל קטע, במטרים */
  legs: number[];
  totalM: number;
  /** כיוון הקטע האחרון, במעלות מהצפון; null כשיש פחות משתי נקודות */
  lastBearing: number | null;
  /** מרחק בקו ישר מהנקודה הראשונה לאחרונה */
  directM: number;
}

/** נקודות כ-[lat, lon] */
export function measureStats(pts: [number, number][]): MeasureStats {
  const legs: number[] = [];
  for (let i = 1; i < pts.length; i++) legs.push(haversine(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
  const n = pts.length;
  return {
    legs,
    totalM: legs.reduce((a, b) => a + b, 0),
    lastBearing: n >= 2 ? bearing(pts[n - 2][0], pts[n - 2][1], pts[n - 1][0], pts[n - 1][1]) : null,
    directM: n >= 2 ? haversine(pts[0][0], pts[0][1], pts[n - 1][0], pts[n - 1][1]) : 0,
  };
}

// ---------- מרחק הליכה בפועל ----------

/** קטע לאורך מסלול טעון, בין שתי נקודות שעליו. coords הם [lon, lat], בכיוון מ-a ל-b. */
export function alongRoute(lat: number[], lon: number[], dist: number[], a: { alongM: number; lat: number; lon: number }, b: { alongM: number; lat: number; lon: number }):
  { coords: [number, number][]; lengthM: number; iLo: number; iHi: number } {
  const fwd = a.alongM <= b.alongM;
  const lo = fwd ? a : b, hi = fwd ? b : a;
  const mid: [number, number][] = [];
  let iLo = -1, iHi = -1;
  for (let i = 0; i < dist.length; i++) {
    if (dist[i] > lo.alongM && dist[i] < hi.alongM) { mid.push([lon[i], lat[i]]); if (iLo < 0) iLo = i; iHi = i; }
  }
  const coords: [number, number][] = [[lo.lon, lo.lat], ...mid, [hi.lon, hi.lat]];
  if (!fwd) coords.reverse();
  return { coords, lengthM: hi.alongM - lo.alongM, iLo, iHi };
}

/** עלייה וירידה מצטברות מסדרת גבהים, עם סף שמסנן רעש: שינוי נספר רק כשהוא עובר את הסף */
export function ascDesc(ele: (number | null | undefined)[], threshM = 4): { asc: number; desc: number } | null {
  const e = ele.filter((v): v is number => v != null && Number.isFinite(v));
  if (e.length < 2) return null;
  let asc = 0, desc = 0, ref = e[0];
  for (const v of e) {
    if (v - ref >= threshM) { asc += v - ref; ref = v; }
    else if (ref - v >= threshM) { desc += ref - v; ref = v; }
  }
  return { asc, desc };
}

/** זמן הליכה משוער בדקות: 4 קמ"ש ועוד שעה לכל 600 מ' עלייה (אותו כלל של ברירת המחדל באפליקציה) */
export const walkMinutes = (lengthM: number, ascM: number) => Math.round((lengthM / 4000 + ascM / 600) * 60);
