/** מפה כהה: היפוך בהירות של צבעי מפת הבסיס בלבד. שכבות המידע (רדאר, שלג, שיפועים, המסלול, המיקום) שומרות על הצבעים שלהן. לוגיקה בלבד. */

type Rgba = [number, number, number, number];

function parseColor(s: string): Rgba | null {
  const t = s.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,8})$/.exec(t);
  if (m) {
    const x = m[1];
    if (x.length === 3 || x.length === 4) {
      const v = [...x].map((c) => parseInt(c + c, 16));
      return [v[0], v[1], v[2], x.length === 4 ? v[3] / 255 : 1];
    }
    if (x.length === 6 || x.length === 8) return [parseInt(x.slice(0, 2), 16), parseInt(x.slice(2, 4), 16), parseInt(x.slice(4, 6), 16), x.length === 8 ? parseInt(x.slice(6, 8), 16) / 255 : 1];
    return null;
  }
  m = /^rgba?\(([^)]+)\)$/.exec(t);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean);
    if (p.length < 3) return null;
    const ch = (v: string) => (v.endsWith('%') ? (parseFloat(v) * 255) / 100 : parseFloat(v));
    const a = p[3] == null ? 1 : p[3].endsWith('%') ? parseFloat(p[3]) / 100 : parseFloat(p[3]);
    const out: Rgba = [ch(p[0]), ch(p[1]), ch(p[2]), a];
    return out.every(Number.isFinite) ? out : null;
  }
  m = /^hsla?\(([^)]+)\)$/.exec(t);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean);
    if (p.length < 3) return null;
    const a = p[3] == null ? 1 : p[3].endsWith('%') ? parseFloat(p[3]) / 100 : parseFloat(p[3]);
    const [r, g, b] = hslToRgb(parseFloat(p[0]), parseFloat(p[1]) / 100, parseFloat(p[2]) / 100);
    const out: Rgba = [r, g, b, a];
    return out.every(Number.isFinite) ? out : null;
  }
  return null;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + ((h % 360) + 360) % 360 / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, dlt = max - min;
  if (dlt === 0) return [0, 0, l];
  const s = dlt / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / dlt) % 6 : max === g ? (b - r) / dlt + 2 : (r - g) / dlt + 4;
  return [h * 60, Math.min(1, s), l];
}

/** היפוך הבהירות של צבע אחד: בהיר נהיה כהה ולהפך, הגוון נשמר. מחרוזת שאינה צבע מוחזרת כמו שהיא. */
export function darkColor(s: string): string {
  const c = parseColor(s);
  if (!c) return s;
  const [h, sat, l] = rgbToHsl(c[0], c[1], c[2]);
  // לא שחור מוחלט ולא לבן מוחלט: רקע כהה-אפור וכיתוב בהיר שאינו מסנוור; מעט פחות רוויה
  const [r, g, b] = hslToRgb(h, sat * 0.8, 0.09 + 0.8 * (1 - l));
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${+c[3].toFixed(3)})`;
}

/** ערך של מאפיין צבע בסגנון המפה: מחרוזת, ביטוי או פונקציית stops. שמות צבעים (red, black) בתוך ביטוי אינם נוגעים, כי הם יכולים להיות ערכי השוואה. */
export function darkPaint(v: unknown, top = true): unknown {
  if (typeof v === 'string') {
    if (top && v === 'white') return darkColor('#fff');
    if (top && v === 'black') return darkColor('#000');
    return darkColor(v);
  }
  if (Array.isArray(v)) return v.map((x) => darkPaint(x, false));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, darkPaint(x, false)]));
  return v;
}

/** שכבות ששומרות על הצבעים שלהן גם במפה כהה: שכבות מידע, המסלול, סימון השבילים והמיקום */
const KEEP = /^(tw-snow|tw-slope|tw-hillshade|radar|sat|cloud|route|samples|rec-|me-|draft-|trails-|hike-trail$|hike-trail-track$|hike-trail-road$|hike-trail-label)/;
export const keepsColors = (layerId: string, type: string) => type === 'raster' || type === 'hillshade' || KEEP.test(layerId);
