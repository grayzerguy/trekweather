const R = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** מרחק במטרים בין שתי נקודות (haversine) */
export function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** מרחק מצטבר במטרים. breaks: אינדקסים שבהם מתחיל מקטע חדש (לא סופרים את הקפיצה ביניהם) */
export function cumulativeDistance(lat: number[], lon: number[], breaks: number[] = []): number[] {
  const out = new Array<number>(lat.length);
  const skip = new Set(breaks);
  let d = 0;
  for (let i = 0; i < lat.length; i++) {
    if (i > 0 && !skip.has(i)) d += haversine(lat[i - 1], lon[i - 1], lat[i], lon[i]);
    out[i] = d;
  }
  return out;
}

/**
 * דילול נקודות: משמיט נקודות שקרובות מ-minSpacing לנקודה הקודמת שנשמרה (רעידות GPS בעמידה),
 * ומגדיל את המרווח עד שמספר הנקודות אינו עולה על maxPoints. מחזיר אינדקסים לשמירה.
 */
export function thinIndices(lat: number[], lon: number[], maxPoints = 8000, minSpacing = 5): number[] {
  const n = lat.length;
  if (n <= 2) return lat.map((_, i) => i);
  let spacing = minSpacing;
  for (;;) {
    const keep = [0];
    let last = 0;
    for (let i = 1; i < n - 1; i++) {
      if (haversine(lat[last], lon[last], lat[i], lon[i]) >= spacing) {
        keep.push(i);
        last = i;
      }
    }
    keep.push(n - 1);
    if (keep.length <= maxPoints) return keep;
    spacing *= Math.max(1.3, keep.length / maxPoints);
  }
}

/**
 * משלים גבהים חסרים (NaN) באינטרפולציה ליניארית לפי מרחק. בקצוות מעתיק את הערך הקרוב.
 * מחזיר null אם אין אף גובה ידוע.
 */
export function fillElevation(dist: number[], ele: number[]): { ele: number[]; filled: number } | null {
  const n = ele.length;
  const known: number[] = [];
  for (let i = 0; i < n; i++) if (Number.isFinite(ele[i])) known.push(i);
  if (known.length === 0) return null;
  const out = ele.slice();
  let filled = 0;
  for (let i = 0; i < known[0]; i++, filled++) out[i] = ele[known[0]];
  for (let i = known[known.length - 1] + 1; i < n; i++, filled++) out[i] = ele[known[known.length - 1]];
  for (let k = 0; k < known.length - 1; k++) {
    const a = known[k];
    const b = known[k + 1];
    const span = dist[b] - dist[a];
    for (let i = a + 1; i < b; i++, filled++) {
      const f = span > 0 ? (dist[i] - dist[a]) / span : 0.5;
      out[i] = ele[a] + f * (ele[b] - ele[a]);
    }
  }
  return { ele: out, filled };
}

/** אינטרפולציה ליניארית של ערך לפי מרחק לאורך המסלול */
export function interpAt(xs: number[], ys: number[], x: number): number {
  const n = xs.length;
  if (n === 0) return NaN;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  const span = xs[hi] - xs[lo];
  const f = span > 0 ? (x - xs[lo]) / span : 0;
  return ys[lo] + f * (ys[hi] - ys[lo]);
}

/** האינדקס הקרוב ביותר למרחק נתון */
export function indexAtDistance(dist: number[], d: number): number {
  let lo = 0;
  let hi = dist.length - 1;
  if (d <= dist[0]) return 0;
  if (d >= dist[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (dist[mid] <= d) lo = mid;
    else hi = mid;
  }
  return d - dist[lo] <= dist[hi] - d ? lo : hi;
}

/**
 * החלקת רעשי GPS בגובה: חציון של 5 נקודות להסרת קפיצות בודדות,
 * ואחריו ממוצע נע בחלון מרחק (ברירת מחדל 60 מ').
 */
export function smoothElevation(dist: number[], ele: number[], windowM = 60): number[] {
  const n = ele.length;
  if (n < 3) return ele.slice();
  const med = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const w: number[] = [];
    for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) w.push(ele[j]);
    w.sort((a, b) => a - b);
    med[i] = w[w.length >> 1];
  }
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + med[i];
  const out = new Array<number>(n);
  const half = windowM / 2;
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < n; i++) {
    while (dist[i] - dist[lo] > half) lo++;
    if (hi < i) hi = i;
    while (hi + 1 < n && dist[hi + 1] - dist[i] <= half) hi++;
    out[i] = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
  }
  return out;
}

/**
 * עלייה וירידה מצטברות עם סף היסטרזיס: שינוי נספר רק אחרי שהצטבר לפחות threshold מטרים
 * מאז נקודת העוגן האחרונה, כך שרעש קטן אינו מנפח את הסכום.
 */
export function ascentDescent(ele: number[], threshold = 3): { ascent: number; descent: number } {
  let ascent = 0;
  let descent = 0;
  if (ele.length === 0) return { ascent, descent };
  let anchor = ele[0];
  for (let i = 1; i < ele.length; i++) {
    const d = ele[i] - anchor;
    if (d >= threshold) {
      ascent += d;
      anchor = ele[i];
    } else if (d <= -threshold) {
      descent -= d;
      anchor = ele[i];
    }
  }
  return { ascent, descent };
}

export interface Peak {
  index: number;
  ele: number;
  prominence: number;
}

/**
 * פסגות לאורך הפרופיל: מקסימום מקומי שהבולטות שלו (ההפרש מהאוכף הגבוה מבין שני הצדדים)
 * היא לפחות minProminence. הנקודה הגבוהה במסלול נכללת תמיד.
 */
export function findPeaks(ele: number[], minProminence = 80): Peak[] {
  const n = ele.length;
  if (n === 0) return [];
  const peaks: Peak[] = [];
  let top = 0;
  for (let i = 1; i < n; i++) if (ele[i] > ele[top]) top = i;
  for (let i = 0; i < n; i++) {
    const e = ele[i];
    if ((i > 0 && ele[i - 1] > e) || (i < n - 1 && ele[i + 1] >= e)) continue;
    let minL = e;
    let higherL = false;
    for (let j = i - 1; j >= 0; j--) {
      if (ele[j] > e) {
        higherL = true;
        break;
      }
      if (ele[j] < minL) minL = ele[j];
    }
    let minR = e;
    let higherR = false;
    for (let j = i + 1; j < n; j++) {
      if (ele[j] > e) {
        higherR = true;
        break;
      }
      if (ele[j] < minR) minR = ele[j];
    }
    let prom: number;
    if (higherL && higherR) prom = e - Math.max(minL, minR);
    else if (higherL) prom = e - minL;
    else if (higherR) prom = e - minR;
    else prom = e - Math.min(minL, minR);
    if (prom >= minProminence || i === top) peaks.push({ index: i, ele: e, prominence: prom });
  }
  return peaks;
}

export interface Sample {
  index: number;
  distM: number;
  isPeak: boolean;
}

/**
 * נקודות דגימה לתחזית: כל stepM לאורך המסלול, כולל התחלה וסוף, ועוד הפסגות.
 * פסגה שקרובה מ-stepM/4 לדגימה קיימת מחליפה אותה. אם יש יותר מ-maxSamples המרווח גדל.
 */
export function samplePoints(dist: number[], peaks: Peak[], stepM = 2000, maxSamples = 60): Sample[] {
  const total = dist[dist.length - 1] ?? 0;
  let step = stepM;
  if (total / step + 1 > maxSamples) step = total / (maxSamples - 1);
  const count = Math.max(1, Math.round(total / step));
  const samples: Sample[] = [];
  for (let k = 0; k <= count; k++) {
    const d = (total * k) / count;
    const index = indexAtDistance(dist, d);
    if (samples.length && samples[samples.length - 1].index === index) continue;
    samples.push({ index, distM: dist[index], isPeak: false });
  }
  for (const p of peaks) {
    const d = dist[p.index];
    let nearest = -1;
    let best = Infinity;
    samples.forEach((s, i) => {
      const gap = Math.abs(s.distM - d);
      if (gap < best) {
        best = gap;
        nearest = i;
      }
    });
    const isEdge = nearest === 0 || nearest === samples.length - 1;
    if (best <= step / 4 && !isEdge) samples[nearest] = { index: p.index, distM: d, isPeak: true };
    else if (best === 0) samples[nearest].isPeak = true;
    else samples.push({ index: p.index, distM: d, isPeak: true });
  }
  samples.sort((a, b) => a.distM - b.distM);
  return samples;
}
