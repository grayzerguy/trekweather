/**
 * wind chill לפי נוסחת JAG/TI 2001 (Environment Canada / NWS). T במעלות צלזיוס, V בקמ"ש בגובה 10 מ'.
 * הנוסחה תקפה רק ל-T ≤ 10°C ול-V > 4.8 קמ"ש; מחוץ לתחום מוחזרת הטמפרטורה עצמה.
 */
export function windChill(tC: number, vKmh: number): number {
  if (!(tC <= 10) || !(vKmh > 4.8)) return tC;
  const p = Math.pow(vKmh, 0.16);
  return 13.12 + 0.6215 * tC - 11.37 * p + 0.3965 * tC * p;
}

/** טמפרטורת הנורה הלחה לפי Stull (2011), מטמפרטורה ולחות יחסית. גיבוי כשה-API לא מחזיר אותה. */
export function wetBulbStull(tC: number, rh: number): number {
  return (
    tC * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(tC + rh) -
    Math.atan(rh - 1.676331) +
    0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) -
    4.686035
  );
}

/** מדד אי-הנוחות (עומס חום) של השירות המטאורולוגי: ממוצע הטמפרטורה היבשה והלחה */
export function discomfortIndex(tDry: number, tWet: number): number {
  return (tDry + tWet) / 2;
}

/** לחץ באטמוספירה התקנית (ISA) בגובה נתון, ב-hPa */
export function standardPressure(heightM: number): number {
  return 1013.25 * Math.pow(1 - 2.25577e-5 * heightM, 5.25588);
}

/** רמות הלחץ שקיימות בכל שלושת המודלים (ECMWF, GFS, ICON) */
export const COMMON_LEVELS = [1000, 925, 850, 700, 600, 500, 400, 300, 250, 200];

/**
 * בוחר ארבע רמות לחץ סביב גובה הפסגה: שתיים מתחת לפסגה (לחץ גבוה יותר) ושתיים מעליה,
 * לפי האטמוספירה התקנית. הגובה האמיתי של כל רמה נלקח אחר כך מה-geopotential height.
 */
export function levelsAround(heightM: number, available: number[] = COMMON_LEVELS): number[] {
  const p = standardPressure(heightM);
  const sorted = available.slice().sort((a, b) => b - a);
  let i = sorted.findIndex((l) => l < p);
  if (i < 0) i = sorted.length;
  const from = Math.max(0, Math.min(sorted.length - 4, i - 2));
  return sorted.slice(from, from + 4);
}

export interface LevelValue {
  /** geopotential height במטרים */
  gph: number | null;
  temp: number | null;
  windSpeed: number | null;
  windDir: number | null;
}

export interface SummitValue {
  temp: number | null;
  windSpeed: number | null;
  windDir: number | null;
  /** הרמות ששימשו לחישוב (hPa) */
  between: [number, number];
  /** true כשגובה הפסגה מחוץ לטווח הרמות והערך נלקח מהרמה הקרובה */
  clamped: boolean;
}

const toRad = Math.PI / 180;

/**
 * אינטרפולציה ליניארית בגובה (לפי geopotential height) בין שתי רמות הלחץ שעוטפות את הפסגה.
 * הרוח עוברת אינטרפולציה ברכיבי u/v כדי שכיוון 350° ו-10° לא יתמצעו ל-180°.
 * אם הפסגה מחוץ לטווח ביותר מ-maxOutsideM מוחזר null: לא ממציאים ערך.
 */
export function interpolateToHeight(
  levels: number[],
  values: LevelValue[],
  heightM: number,
  maxOutsideM = 300,
): SummitValue | null {
  const rows = levels
    .map((l, i) => ({ l, v: values[i] }))
    .filter((r) => r.v && r.v.gph != null)
    .sort((a, b) => (a.v.gph as number) - (b.v.gph as number));
  if (rows.length < 2) return null;
  let lo = rows[0];
  let hi = rows[1];
  let clamped = false;
  const top = rows[rows.length - 1];
  if (heightM < (lo.v.gph as number)) {
    if ((lo.v.gph as number) - heightM > maxOutsideM) return null;
    clamped = true;
    hi = lo;
  } else if (heightM > (top.v.gph as number)) {
    if (heightM - (top.v.gph as number) > maxOutsideM) return null;
    clamped = true;
    lo = top;
    hi = top;
  } else {
    for (let i = 0; i < rows.length - 1; i++) {
      if (heightM >= (rows[i].v.gph as number) && heightM <= (rows[i + 1].v.gph as number)) {
        lo = rows[i];
        hi = rows[i + 1];
        break;
      }
    }
  }
  const span = (hi.v.gph as number) - (lo.v.gph as number);
  const f = span > 0 ? (heightM - (lo.v.gph as number)) / span : 0;
  const lin = (a: number | null, b: number | null) => (a == null || b == null ? null : a + f * (b - a));
  let windSpeed: number | null = null;
  let windDir: number | null = null;
  const a = lo.v;
  const b = hi.v;
  if (a.windSpeed != null && b.windSpeed != null) {
    if (a.windDir != null && b.windDir != null) {
      const ua = -a.windSpeed * Math.sin(a.windDir * toRad);
      const va = -a.windSpeed * Math.cos(a.windDir * toRad);
      const ub = -b.windSpeed * Math.sin(b.windDir * toRad);
      const vb = -b.windSpeed * Math.cos(b.windDir * toRad);
      const u = ua + f * (ub - ua);
      const v = va + f * (vb - va);
      windDir = (Math.atan2(-u, -v) / toRad + 360) % 360;
    }
    // מהירות: אינטרפולציה של הגודל, כדי שרוחות הפוכות בשתי הרמות לא יתבטלו לאפס
    windSpeed = lin(a.windSpeed, b.windSpeed);
  }
  return { temp: lin(a.temp, b.temp), windSpeed, windDir, between: [lo.l, hi.l], clamped };
}

const DIRS = ['צפון', 'צפון-מזרח', 'מזרח', 'דרום-מזרח', 'דרום', 'דרום-מערב', 'מערב', 'צפון-מערב'];

/** כיוון שממנו נושבת הרוח, במילים */
export function windDirName(deg: number): string {
  return DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

/** קודי מזג אוויר של WMO שמציינים סופת רעמים */
export const isThunderCode = (code: number | null) => code === 95 || code === 96 || code === 97 || code === 99;
