/** חישובים מנתוני הגובה (DEM): הצללת שיפועים, וצל או שמש לאורך המסלול. לוגיקה בלבד, בלי תלות בדפדפן. */
import * as SunCalc from 'suncalc';

export interface Dem { width: number; height: number; data: Float32Array }

/** דרגות השיפוע המוצגות. מתחת ל-27° המפה נשארת נקייה. הספים מקובלים במפות שיפועים לשלג; הבחירה והצבעים של האפליקציה. */
export const SLOPE_CLASSES: { min: number; rgb: [number, number, number]; label: string }[] = [
  { min: 27, rgb: [255, 221, 0], label: '27°–30°' },
  { min: 30, rgb: [255, 152, 0], label: '30°–35°' },
  { min: 35, rgb: [229, 57, 53], label: '35°–40°' },
  { min: 40, rgb: [142, 36, 170], label: '40°–45°' },
  { min: 45, rgb: [40, 40, 70], label: 'מעל 45°' },
];
export const slopeClass = (deg: number) => { let c = null; for (const k of SLOPE_CLASSES) if (deg >= k.min) c = k; return c; };

const EARTH = 40075016.686;
export const tileLat = (z: number, y: number) => { const n = Math.PI - (2 * Math.PI * (y + 0.5)) / 2 ** z; return (Math.atan(Math.sinh(n)) * 180) / Math.PI; };

/** שיפוע במעלות לכל פיקסל באריח, מהפרשי גובה מרכזיים (בשוליים: חד-צדדיים) */
export function slopeDegrees(t: Dem, z: number, y: number): Float32Array {
  const { width: w, height: hgt, data } = t;
  const px = (EARTH * Math.cos((tileLat(z, y) * Math.PI) / 180)) / (2 ** z * w);
  const out = new Float32Array(w * hgt);
  for (let r = 0; r < hgt; r++) {
    const r0 = Math.max(0, r - 1), r1 = Math.min(hgt - 1, r + 1);
    for (let c = 0; c < w; c++) {
      const c0 = Math.max(0, c - 1), c1 = Math.min(w - 1, c + 1);
      const dzdx = (data[r * w + c1] - data[r * w + c0]) / ((c1 - c0) * px);
      const dzdy = (data[r1 * w + c] - data[r0 * w + c]) / ((r1 - r0) * px);
      const v = (Math.atan(Math.hypot(dzdx, dzdy)) * 180) / Math.PI;
      out[r * w + c] = Number.isFinite(v) ? v : 0;
    }
  }
  return out;
}

/** תמונת RGBA של האריח: שקוף מתחת ל-27°, וצבע לפי דרגת השיפוע מעליו */
export function slopeRgba(t: Dem, z: number, y: number): Uint8ClampedArray {
  const deg = slopeDegrees(t, z, y);
  const out = new Uint8ClampedArray(deg.length * 4);
  for (let i = 0; i < deg.length; i++) {
    const c = slopeClass(deg[i]);
    if (!c) continue;
    out[i * 4] = c.rgb[0]; out[i * 4 + 1] = c.rgb[1]; out[i * 4 + 2] = c.rgb[2]; out[i * 4 + 3] = 255;
  }
  return out;
}

// ---------- צל ושמש ----------

export type Exposure = 'sun' | 'shade' | 'night';
export type Sampler = (lat: number, lon: number) => Promise<number>;

/** דוגם גובה מאריחי DEM בזום קבוע, עם מטמון לאריחים */
export function demSampler(fetchTile: (z: number, x: number, y: number) => Promise<Dem>, z = 11): Sampler {
  const cache = new Map<string, Promise<Dem>>();
  return async (lat, lon) => {
    const n = 2 ** z;
    const fx = ((lon + 180) / 360) * n;
    const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
    const fy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
    const x = Math.floor(fx), y = Math.floor(fy);
    const key = `${x}/${y}`;
    let p = cache.get(key);
    if (!p) { p = fetchTile(z, x, y); cache.set(key, p); }
    const t = await p;
    const c = Math.min(t.width - 1, Math.floor((fx - x) * t.width));
    const r = Math.min(t.height - 1, Math.floor((fy - y) * t.height));
    return t.data[r * t.width + c];
  };
}

export const RAY_MAX_M = 6000;

/**
 * לכל נקודה ושעה: האם השמש מתחת לאופק (night), מוסתרת על ידי הרכס שבכיוונה (shade), או גלויה (sun).
 * בודק את קו הראייה אל השמש עד RAY_MAX_M מטרים. טופוגרפיה בלבד: בלי עננים, עצים או מצוקים שקטנים מרזולוציית הנתונים.
 */
export async function exposureAlong(pts: { lat: number; lon: number; t: number }[], sample: Sampler): Promise<Exposure[]> {
  const out: Exposure[] = [];
  for (const p of pts) {
    const pos = SunCalc.getPosition(new Date(p.t), p.lat, p.lon);
    if (pos.altitude <= 0) { out.push('night'); continue; }
    // suncalc 2: מעלות, אזימוט בכיוון השעון מהצפון
    const bearing = (pos.azimuth * Math.PI) / 180;
    const tanAlt = Math.tan((pos.altitude * Math.PI) / 180);
    const h0 = (await sample(p.lat, p.lon)) + 1.5;
    let shaded = false;
    for (let dist = 60; dist <= RAY_MAX_M; dist *= 1.15) {
      // מעבר לגובה הזה שום דבר על פני כדור הארץ לא יסתיר: אין טעם להמשיך
      if (dist * tanAlt > 6000) break;
      const lat = p.lat + (dist * Math.cos(bearing)) / 111320;
      const lon = p.lon + (dist * Math.sin(bearing)) / (111320 * Math.cos((p.lat * Math.PI) / 180));
      const hgt = await sample(lat, lon);
      if (Number.isFinite(hgt) && (hgt - h0) / dist > tanAlt) { shaded = true; break; }
    }
    out.push(shaded ? 'shade' : 'sun');
  }
  return out;
}

export interface ExposureSummary { sunM: number; shadeM: number; nightM: number; longestSun: { fromM: number; toM: number } | null }

/** אורך המסלול בכל מצב, והקטע הרצוף הארוך ביותר בשמש. כל נקודה מייצגת את המקטע עד הנקודה הבאה. */
export function exposureSummary(distM: number[], exp: Exposure[]): ExposureSummary {
  const s: ExposureSummary = { sunM: 0, shadeM: 0, nightM: 0, longestSun: null };
  let runFrom: number | null = null;
  const close = (to: number) => {
    if (runFrom != null && (!s.longestSun || to - runFrom > s.longestSun.toM - s.longestSun.fromM)) s.longestSun = { fromM: runFrom, toM: to };
    runFrom = null;
  };
  for (let i = 0; i < exp.length; i++) {
    const len = i + 1 < distM.length ? distM[i + 1] - distM[i] : 0;
    if (exp[i] === 'sun') { s.sunM += len; if (runFrom == null) runFrom = distM[i]; }
    else { close(distM[i]); if (exp[i] === 'shade') s.shadeM += len; else s.nightM += len; }
  }
  close(distM[Math.min(distM.length, exp.length) - 1] ?? 0);
  return s;
}
