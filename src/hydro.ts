/**
 * "גשם במעלה האגן": זיהוי קטעי מסלול שעוברים בנחל, מציאת האגן שמתנקז אליהם, ובדיקת גשם חזוי בכל האגן.
 * מבוסס על רשת כיווני זרימה שחושבה ממודל גבהים (mapbuild/flowgrid.py). זה חישוב, לא מיפוי רשמי,
 * והוא לעולם אינו מפיק "בטוח משיטפון": רק "נחזה גשם" או "לא נחזה גשם נכון לזמן התחזית".
 */

export interface FlowGrid {
  z: number;
  tile: number;
  /** פיקסל גלובלי (בזום z) של הפינה הצפון-מערבית */
  x0: number;
  y0: number;
  w: number;
  h: number;
  /** כיוון הזרימה של כל תא: 0-7, או 255 למוצא (ים, ים המלח, שולי הרשת) */
  dir: Uint8Array;
  builtAt: string;
  source: string;
}

export const OUTLET = 255;
// מזרח, דרום-מזרח, דרום, דרום-מערב, מערב, צפון-מערב, צפון, צפון-מזרח
const DX = [1, 1, 0, -1, -1, -1, 0, 1];
const DY = [0, 1, 1, 1, 0, -1, -1, -1];

export class HydroError extends Error {}

/** מפרק את הקובץ אחרי פתיחת ה-gzip: אורך כותרת, כותרת JSON, ואז בייט כיוון לכל תא */
export function parseFlow(raw: ArrayBuffer): FlowGrid {
  const view = new DataView(raw);
  if (raw.byteLength < 8) throw new HydroError('קובץ האגנים קצר מדי.');
  const n = view.getUint32(0, true);
  if (n <= 0 || n > 4096 || 4 + n > raw.byteLength) throw new HydroError('קובץ האגנים אינו במבנה המוכר.');
  let hdr: any;
  try {
    hdr = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, n)));
  } catch {
    throw new HydroError('כותרת קובץ האגנים אינה ניתנת לקריאה.');
  }
  const ok = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
  if (hdr?.format !== 'trekweather-flow-1' || ![hdr.z, hdr.tile, hdr.x0, hdr.y0, hdr.w, hdr.h].every(ok) || hdr.w * hdr.h === 0 || hdr.w * hdr.h > 40e6) {
    throw new HydroError('קובץ האגנים אינו במבנה המוכר.');
  }
  if (raw.byteLength < 4 + n + hdr.w * hdr.h) throw new HydroError('קובץ האגנים קטוע.');
  return { z: hdr.z, tile: hdr.tile, x0: hdr.x0, y0: hdr.y0, w: hdr.w, h: hdr.h, dir: new Uint8Array(raw, 4 + n, hdr.w * hdr.h), builtAt: String(hdr.builtAt ?? ''), source: String(hdr.source ?? '') };
}

const worldPx = (g: FlowGrid) => 2 ** g.z * g.tile;

/** התא שמכיל נקודה, או -1 מחוץ לרשת */
export function cellAt(g: FlowGrid, lat: number, lon: number): number {
  const n = worldPx(g);
  const r = (lat * Math.PI) / 180;
  const x = Math.floor(((lon + 180) / 360) * n) - g.x0;
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n) - g.y0;
  return x < 0 || y < 0 || x >= g.w || y >= g.h ? -1 : y * g.w + x;
}

export function cellCenter(g: FlowGrid, cell: number): { lat: number; lon: number } {
  const n = worldPx(g);
  const x = (cell % g.w) + g.x0 + 0.5;
  const y = Math.floor(cell / g.w) + g.y0 + 0.5;
  return { lon: (x / n) * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI };
}

/** שטח תא בקמ"ר בקו הרוחב שלו */
export function cellKm2(g: FlowGrid, cell: number): number {
  const side = (40075016.686 / worldPx(g)) * Math.cos((cellCenter(g, cell).lat * Math.PI) / 180);
  return (side * side) / 1e6;
}

/** התאים שמתנקזים ישירות אל התא */
function inflows(g: FlowGrid, cell: number, out: number[]): number {
  const x = cell % g.w;
  const y = (cell - x) / g.w;
  let n = 0;
  for (let k = 0; k < 8; k++) {
    const nx = x + DX[k], ny = y + DY[k];
    if (nx < 0 || ny < 0 || nx >= g.w || ny >= g.h) continue;
    const j = ny * g.w + nx;
    if (g.dir[j] === ((k + 4) & 7)) out[n++] = j;
  }
  return n;
}

/** מספר התאים במעלה כל תא (כולל עצמו), עם זיכרון, כך שאגנים חופפים נסרקים פעם אחת */
export class UpstreamCounter {
  private cache = new Map<number, number>();
  constructor(private g: FlowGrid) {}
  count(start: number): number {
    const hit = this.cache.get(start);
    if (hit != null) return hit;
    const g = this.g;
    // מעבר לעומק בלי רקורסיה: תא נסגר אחרי שכל הזורמים אליו נסגרו
    const stack: number[] = [start];
    const tmp: number[] = new Array(8);
    while (stack.length) {
      const c = stack[stack.length - 1];
      if (this.cache.has(c)) { stack.pop(); continue; }
      const n = inflows(g, c, tmp);
      let sum = 1, ready = true;
      for (let i = 0; i < n; i++) {
        const v = this.cache.get(tmp[i]);
        if (v == null) { ready = false; stack.push(tmp[i]); } else sum += v;
      }
      if (ready) { this.cache.set(c, sum); stack.pop(); }
    }
    return this.cache.get(start)!;
  }
}

/** כל התאים במעלה, מהקרוב לרחוק. אם האגן גדול מ-maxCells מוחזר החלק הקרוב ו-truncated. */
export function upstreamCells(g: FlowGrid, outlet: number, maxCells: number): { cells: Int32Array; truncated: boolean } {
  const out = new Int32Array(maxCells);
  const tmp: number[] = new Array(8);
  let head = 0, tail = 0, truncated = false;
  out[tail++] = outlet;
  while (head < tail) {
    const n = inflows(g, out[head++], tmp);
    for (let i = 0; i < n; i++) {
      if (tail >= maxCells) { truncated = true; break; }
      out[tail++] = tmp[i];
    }
    if (truncated) break;
  }
  return { cells: out.subarray(0, tail), truncated };
}

export interface Reach {
  /** תחום הקטע לאורך המסלול, במטרים */
  fromM: number;
  toM: number;
  /** התא עם שטח ההיקוות הגדול ביותר בקטע */
  outlet: number;
  areaKm2: number;
}

export interface ReachOptions {
  /** שטח היקוות מינימלי כדי שנקודה תיחשב "בנחל" */
  minKm2: number;
  /** מרווח הדגימה לאורך המסלול */
  stepM?: number;
  /** פער שמתחתיו שני קטעים מתאחדים */
  mergeGapM?: number;
  maxReaches?: number;
}

/**
 * קטעי המסלול שעוברים בנחל או חוצים אותו. לכל נקודה נבדקים התא שלה ושמונת שכניו,
 * כי שביל בנחל צר עובר לעיתים תא אחד (כ-130 מ') לצד קו הזרימה המחושב.
 */
export function routeReaches(g: FlowGrid, lat: number[], lon: number[], dist: number[], opt: ReachOptions, counter = new UpstreamCounter(g)): { reaches: Reach[]; outside: boolean; dropped: number } {
  const step = opt.stepM ?? 80;
  const gap = opt.mergeGapM ?? 400;
  const samples: { m: number; cell: number; km2: number }[] = [];
  let outside = false;
  const seen = new Map<number, { cell: number; km2: number }>();
  const probe = (la: number, lo: number, m: number) => {
    const c = cellAt(g, la, lo);
    if (c < 0) { outside = true; return; }
    let best = seen.get(c);
    if (!best) {
      best = { cell: c, km2: 0 };
      const x = c % g.w, y = (c - x) / g.w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= g.w || ny >= g.h) continue;
        const j = ny * g.w + nx;
        if (g.dir[j] === OUTLET) continue;
        const km2 = counter.count(j) * cellKm2(g, j);
        if (km2 > best.km2) best = { cell: j, km2 };
      }
      seen.set(c, best);
    }
    samples.push({ m, cell: best.cell, km2: best.km2 });
  };
  for (let i = 0; i < lat.length; i++) {
    if (i > 0) {
      const seg = dist[i] - dist[i - 1];
      const parts = Math.min(200, Math.floor(seg / step));
      for (let k = 1; k <= parts; k++) {
        const t = k / (parts + 1);
        probe(lat[i - 1] + (lat[i] - lat[i - 1]) * t, lon[i - 1] + (lon[i] - lon[i - 1]) * t, dist[i - 1] + seg * t);
      }
    }
    probe(lat[i], lon[i], dist[i]);
  }
  const reaches: Reach[] = [];
  let cur: Reach | null = null;
  for (const s of samples) {
    if (s.km2 < opt.minKm2) continue;
    if (cur && s.m - cur.toM <= gap) {
      cur.toM = s.m;
      if (s.km2 > cur.areaKm2) { cur.areaKm2 = s.km2; cur.outlet = s.cell; }
    } else {
      cur = { fromM: s.m, toM: s.m, outlet: s.cell, areaKm2: s.km2 };
      reaches.push(cur);
    }
  }
  const max = opt.maxReaches ?? 8;
  const kept = reaches.slice().sort((a, b) => b.areaKm2 - a.areaKm2).slice(0, max).sort((a, b) => a.fromM - b.fromM);
  return { reaches: kept, outside, dropped: reaches.length - kept.length };
}

/** נקודות דגימה לתחזית בתוך האגן: מרכז הכובד של תאי האגן בכל משבצת, עם משבצות שגדלות עד שמספר הנקודות מספיק קטן */
export function basinPoints(g: FlowGrid, cells: Int32Array, maxPoints: number, blockDeg = 0.1): { lat: number; lon: number; share: number }[] {
  for (let size = blockDeg; ; size *= 1.5) {
    const blocks = new Map<string, { lat: number; lon: number; n: number }>();
    for (let i = 0; i < cells.length; i++) {
      const p = cellCenter(g, cells[i]);
      const key = `${Math.floor(p.lat / size)}:${Math.floor(p.lon / size)}`;
      const b = blocks.get(key);
      if (b) { b.lat += p.lat; b.lon += p.lon; b.n++; } else blocks.set(key, { lat: p.lat, lon: p.lon, n: 1 });
    }
    if (blocks.size <= maxPoints || size > 2) {
      return [...blocks.values()].sort((a, b) => b.n - a.n).slice(0, maxPoints).map((b) => ({ lat: b.lat / b.n, lon: b.lon / b.n, share: b.n / cells.length }));
    }
  }
}

export interface RainSeries {
  lat: number;
  lon: number;
  /** שניות UTC */
  times: number[];
  /** מודל -> מ"מ לשעה (null כשחסר) */
  byModel: Record<string, (number | null)[]>;
}

export interface UpstreamRain {
  /** 0 = לא נחזה גשם, 1-3 לפי הספים. null = אין מספיק נתונים */
  level: 0 | 1 | 2 | 3 | null;
  /** הסכום הגדול ביותר בחלון, בנקודה ובמודל הרטובים ביותר, במ"מ */
  maxSumMm: number | null;
  /** העוצמה השעתית הגבוהה ביותר, במ"מ לשעה */
  maxRateMm: number | null;
  /** שעת השיא (אלפיות שנייה UTC) והמודל שנתן אותה */
  peakAt: number | null;
  wettestModel: string | null;
  /** כמה מהמודלים חוזים גשם כלשהו */
  modelsWithRain: number;
  models: number;
  /** חלק החלון שיש עליו נתונים, 0-1 */
  coverage: number;
  windowStart: number;
  windowEnd: number;
}

/**
 * גשם חזוי באגן בחלון שמתחיל lookbackH שעות לפני ההגעה לקטע ומסתיים ביציאה ממנו.
 * נלקח המקרה הרטוב ביותר מבין הנקודות והמודלים: באזהרת שיטפון עדיף להחמיר.
 */
export function assessUpstream(series: RainSeries[], arriveFromMs: number, arriveToMs: number, thresholds: [number, number, number], lookbackH = 24): UpstreamRain {
  const windowStart = arriveFromMs - lookbackH * 3600000;
  const windowEnd = arriveToMs;
  const needed = Math.max(1, Math.round((windowEnd - windowStart) / 3600000));
  let maxSum: number | null = null, maxRate: number | null = null, peakAt: number | null = null, wettest: string | null = null;
  let bestCover = 0;
  const rainy = new Set<string>();
  const models = new Set<string>();
  for (const s of series) {
    for (const [model, vals] of Object.entries(s.byModel)) {
      let sum = 0, have = 0;
      for (let i = 0; i < s.times.length; i++) {
        // הערך בשעה t הוא הגשם שירד בשעה שהסתיימה ב-t
        const t = s.times[i] * 1000;
        if (t <= windowStart || t > windowEnd + 3599999) continue;
        const v = vals[i];
        if (v == null) continue;
        have++;
        sum += v;
        if (maxRate == null || v > maxRate) { maxRate = v; peakAt = t; }
      }
      if (have === 0) continue;
      models.add(model);
      bestCover = Math.max(bestCover, Math.min(1, have / needed));
      if (sum >= thresholds[0]) rainy.add(model);
      if (maxSum == null || sum > maxSum) { maxSum = sum; wettest = model; }
    }
  }
  let level: UpstreamRain['level'] = null;
  if (maxSum != null && bestCover >= 0.75) level = maxSum >= thresholds[2] ? 3 : maxSum >= thresholds[1] ? 2 : maxSum >= thresholds[0] ? 1 : 0;
  // גם עם נתונים חלקיים, גשם שכן נחזה מוצג כאזהרה; רק "לא נחזה גשם" דורש כיסוי מלא
  else if (maxSum != null && maxSum >= thresholds[0]) level = maxSum >= thresholds[2] ? 3 : maxSum >= thresholds[1] ? 2 : 1;
  return { level, maxSumMm: maxSum, maxRateMm: maxRate, peakAt: maxRate != null && maxRate > 0 ? peakAt : null, wettestModel: wettest, modelsWithRain: rainy.size, models: models.size, coverage: bestCover, windowStart, windowEnd };
}
