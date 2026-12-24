/** תכנון חכם: אור וחושך, שעת אל-חזור, דירוג שעות יציאה, רשימת ציוד ושינויים בתחזית. לוגיקה בלבד. */
import * as SunCalc from 'suncalc';
import { assess, assessPoint, type Assessment, type PointAssessment } from './assess';
import { segmentHours } from './pace';
import type { Thresholds } from './settings';
import type { Forecast, Plan } from './types';

const H = 3600000;

export interface DayLight {
  /** אלפיות שנייה UTC; null באזורים שבהם השמש אינה זורחת או אינה שוקעת באותו יום */
  dawn: number | null;
  sunrise: number | null;
  sunset: number | null;
  /** סוף הדמדומים האזרחיים: השמש 6 מעלות מתחת לאופק. מכאן חשוך להליכה בלי פנס. */
  dusk: number | null;
}

const ms = (d: Date | null | undefined) => (d && Number.isFinite(d.getTime()) ? d.getTime() : null);

/** זמני השמש ביום המקומי שמכיל את t: נבחר היום שהצהריים הסולאריים שלו הקרובים ביותר ל-t */
export function dayLight(lat: number, lon: number, t: number): DayLight {
  let best: ReturnType<typeof SunCalc.getTimes> | null = null, gap = Infinity;
  for (const shift of [-12, 0, 12]) {
    const r = SunCalc.getTimes(new Date(t + shift * H), lat, lon);
    const g = Math.abs(r.solarNoon.getTime() - t);
    if (g < gap) { gap = g; best = r; }
  }
  return { dawn: ms(best!.dawn), sunrise: ms(best!.sunrise), sunset: ms(best!.sunset), dusk: ms(best!.dusk) };
}

/** גובה השמש במעלות (suncalc 2 מחזירה מעלות, לא רדיאנים) */
export const sunAltitude = (lat: number, lon: number, t: number) => SunCalc.getPosition(new Date(t), lat, lon).altitude;
/** חשוך להליכה: השמש מתחת ל-6 מעלות מתחת לאופק */
export const isDark = (lat: number, lon: number, t: number) => sunAltitude(lat, lon, t) < -6;

export interface MoonInfo {
  /** החלק המואר, 0-1 */
  fraction: number;
  /** גובה הירח במעלות */
  altitude: number;
  /** ירח מעל 10 מעלות ומואר ביותר מחצי: נותן אור של ממש בשמיים בהירים */
  bright: boolean;
}

export function moonAt(lat: number, lon: number, t: number): MoonInfo {
  const fraction = SunCalc.getMoonIllumination(new Date(t)).fraction;
  const altitude = SunCalc.getMoonPosition(new Date(t), lat, lon).altitude;
  return { fraction, altitude, bright: altitude > 10 && fraction > 0.5 };
}

export interface DarkSection { fromM: number; toM: number; fromT: number; toT: number; moon: MoonInfo }

/** קטעי המסלול שלפי התוכנית עוברים בהם בחושך */
export function darkSections(dist: number[], lat: number[], lon: number[], arrive: number[], stepM = 400): DarkSection[] {
  const out: DarkSection[] = [];
  let cur: DarkSection | null = null, last = -Infinity;
  for (let i = 0; i < dist.length; i++) {
    if (i > 0 && i < dist.length - 1 && dist[i] - last < stepM) continue;
    last = dist[i];
    if (isDark(lat[i], lon[i], arrive[i])) {
      if (cur) { cur.toM = dist[i]; cur.toT = arrive[i]; }
      else out.push((cur = { fromM: dist[i], toM: dist[i], fromT: arrive[i], toT: arrive[i], moon: moonAt(lat[i], lon[i], arrive[i]) }));
    } else {
      // הקטע החשוך נמשך עד הדגימה הראשונה שבאור, כך שגם יציאה קצרה לפני השחר מקבלת משך
      if (cur) { cur.toM = dist[i]; cur.toT = arrive[i]; }
      cur = null;
    }
  }
  return out;
}

export interface Turnaround {
  deadline: number;
  /** מרווח הסיום לפי התוכנית: חיובי = מסיימים לפני המועד */
  marginMs: number;
  /** הנקודה שממנה ההמשך לסוף קצר מהחזרה להתחלה */
  commitM: number;
  commitT: number;
  /** בכל ציון דרך: השעה האחרונה להיות בו כדי לסיים (קדימה או חזרה) לפני המועד */
  marks: { distM: number; plannedT: number; latestT: number; via: 'back' | 'forward' }[];
}

/**
 * שעת אל-חזור. לכל נקודה מחושב כמה זמן לוקח לחזור להתחלה (באותו קצב, עם העליות של הדרך חזרה)
 * וכמה זמן נותר עד הסוף, והשעה האחרונה שבה אפשר להיות שם ועדיין לסיים עד המועד.
 */
export function turnaround(dist: number[], ele: number[], arrive: number[], plan: Plan, deadline: number, fractions = [0.25, 0.5, 0.75]): Turnaround | null {
  const n = dist.length;
  if (n < 2 || plan.nights.length > 0) return null;
  const rest = 1 + Math.max(0, plan.restMinPerHour) / 60;
  const back = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) back[i] = back[i - 1] + segmentHours(dist[i] - dist[i - 1], ele[i - 1] - ele[i], plan.speedKmh, plan.ascentMPerH) * H * rest;
  const fwd = (i: number) => arrive[n - 1] - arrive[i];
  let commit = n - 1;
  for (let i = 0; i < n; i++) if (fwd(i) <= back[i]) { commit = i; break; }
  const total = dist[n - 1];
  const marks = fractions.map((f) => {
    let i = 0;
    while (i < n - 1 && dist[i] < total * f) i++;
    const via = back[i] < fwd(i) ? ('back' as const) : ('forward' as const);
    return { distM: dist[i], plannedT: arrive[i], latestT: deadline - Math.min(back[i], fwd(i)), via };
  });
  return { deadline, marginMs: deadline - arrive[n - 1], commitM: dist[commit], commitT: arrive[commit], marks };
}

export interface StormStart { t: number; text: string; distM: number }

/** השעה הראשונה בחלון שבה נחזית באחת מנקודות המסלול סופת רעמים או גשם/שלג/רוח ברמת אזהרה ומעלה */
export function stormStart(forecast: Forecast, th: Thresholds, fromMs: number, toMs: number): StormStart | null {
  for (let t = Math.ceil(fromMs / H) * H; t <= toMs; t += H) {
    for (const p of forecast.points) {
      const a = assessPoint(p, t, forecast.fetchedAt, th);
      const hz = a.hazards.find((x) => x.type === 'thunder' || ((x.type === 'rain' || x.type === 'snow' || x.type === 'gust') && x.level >= 2));
      if (hz) return { t, text: hz.text, distM: p.distM };
    }
  }
  return null;
}

export interface DepartureOption {
  departUtc: number;
  endUtc: number;
  /** ציון: נמוך = טוב יותר. null כשאין נתוני תחזית לחלק מהמסלול */
  score: number | null;
  level: 0 | 1 | 2 | 3;
  summary: string;
  lowConf: boolean;
  /** דקות הליכה בחושך לפי התוכנית */
  darkMin: number;
  /** דקות בין הסיום לסוף הדמדומים; שלילי = מסיימים בחושך */
  beforeDuskMin: number | null;
  reasons: string[];
}

const LEVEL_WEIGHT = [0, 1, 5, 20];

/**
 * מדרג שעות יציאה. לכל מועד מזיזים את לוח הזמנים כולו ומעריכים מחדש את התחזית בכל נקודה.
 * הציון: סכום משקלי הסיכון בנקודות, ועוד קנס על הליכה בחושך ועל ודאות נמוכה.
 */
export function rankDepartures(
  forecast: Forecast, th: Thresholds, tz: string, baseDepart: number,
  arriveAt: (distM: number) => number, endUtc: number,
  route: { dist: number[]; lat: number[]; lon: number[]; arrive: number[] },
  candidates: number[],
): DepartureOption[] {
  const out = candidates.map((departUtc): DepartureOption => {
    const shift = departUtc - baseDepart;
    const a: Assessment = assess(forecast, (m) => arriveAt(m) + shift, th, tz);
    const end = endUtc + shift;
    const dark = darkSections(route.dist, route.lat, route.lon, route.arrive.map((t) => t + shift));
    const darkMin = Math.round(dark.reduce((s, x) => s + (x.toT - x.fromT), 0) / 60000);
    const n = route.lat.length - 1;
    const dusk = dayLight(route.lat[n], route.lon[n], end).dusk;
    const beforeDuskMin = dusk == null ? null : Math.round((dusk - end) / 60000);
    const missing = a.points.some((p) => p.missing);
    const reasons: string[] = [];
    let score: number | null = null;
    if (!missing) {
      score = a.points.reduce((s, p) => s + LEVEL_WEIGHT[p.level], 0) / Math.max(1, a.points.length) * 10;
      if (darkMin > 0) { score += 4 + darkMin / 15; reasons.push(`${darkMin} דקות הליכה בחושך`); }
      else if (beforeDuskMin != null && beforeDuskMin < 60) { score += 2; reasons.push(`מרווח של ${beforeDuskMin} דקות בלבד עד החשכה`); }
      if (a.lowConf) { score += 1; reasons.push('ודאות נמוכה'); }
    } else reasons.push('אין נתוני תחזית לכל המסלול');
    return { departUtc, endUtc: end, score, level: a.level, summary: a.summary, lowConf: a.lowConf, darkMin, beforeDuskMin, reasons };
  });
  return out.sort((x, y) => (x.score ?? Infinity) - (y.score ?? Infinity) || x.departUtc - y.departUtc);
}

export interface GearItem { item: string; why: string }

/** רשימת ציוד לפי התחזית. כל פריט בא עם הסיבה שלו; פריטי הבסיס מסומנים ככאלה. */
export function gearList(points: PointAssessment[], opt: { hours: number; darkMin: number; beforeDuskMin: number | null; maxEle: number; upstreamRain: boolean }): GearItem[] {
  const valid = points.filter((p) => !p.missing);
  const maxOf = (f: (p: PointAssessment) => number | null) => valid.reduce<number | null>((m, p) => { const v = f(p); return v == null ? m : m == null ? v : Math.max(m, v); }, null);
  const minOf = (f: (p: PointAssessment) => number | null) => valid.reduce<number | null>((m, p) => { const v = f(p); return v == null ? m : m == null ? v : Math.min(m, v); }, null);
  const hazard = (type: string) => valid.reduce((m, p) => Math.max(m, ...p.hazards.filter((h) => h.type === type).map((h) => h.level)), 0);
  const out: GearItem[] = [];
  const heat = hazard('heat');
  const litres = Math.max(1.5, Math.ceil(opt.hours * (heat >= 1 ? 1 : 0.5) * 2) / 2);
  out.push({ item: `מים: לפחות ${litres} ליטר לאדם`, why: `כלל אצבע של חצי ליטר לשעת הליכה${heat >= 1 ? ', וליטר לשעה בעומס חום' : ''}, ל-${Math.round(opt.hours * 10) / 10} שעות. זה אינו תקן; קח יותר אם אין מילוי בדרך.` });
  out.push({ item: 'טלפון טעון וסוללת גיבוי', why: 'בסיס: ניווט, אזהרות וחירום. המסך דלוק בזמן הניווט וצורך סוללה.' });
  out.push({ item: 'ערכת עזרה ראשונה ומזון', why: 'בסיס לכל טיול.' });
  if (opt.darkMin > 0) out.push({ item: 'פנס ראש וסוללות', why: `לפי התוכנית ${opt.darkMin} דקות הליכה בחושך.` });
  else if (opt.beforeDuskMin != null && opt.beforeDuskMin < 120) out.push({ item: 'פנס ראש', why: `הסיום המתוכנן רק ${Math.max(0, opt.beforeDuskMin)} דקות לפני החשכה; עיכוב קטן יסתיים בחושך.` });
  const rain = maxOf((p) => p.precip.max), prob = maxOf((p) => p.precipProb.max);
  if ((rain ?? 0) >= 0.2 || (prob ?? 0) >= 40) out.push({ item: 'מעיל גשם וכיסוי לתיק', why: `נחזה גשם: עד ${(rain ?? 0).toFixed(1)} מ"מ לשעה${prob != null && prob > 0 ? `, הסתברות עד ${Math.round(prob)}%` : ''}.` });
  const chill = minOf((p) => p.windChill.min), tmin = minOf((p) => p.temp.min);
  if (chill != null && chill <= 5) out.push({ item: 'שכבה חמה, כובע חם וכפפות', why: `קור מורגש עד ${Math.round(chill)}°C${tmin != null ? ` (טמפרטורה ${Math.round(tmin)}°C)` : ''}.` });
  else if (tmin != null && tmin <= 12) out.push({ item: 'שכבה חמה', why: `טמפרטורה עד ${Math.round(tmin)}°C.` });
  const gust = maxOf((p) => p.gust.max);
  if (gust != null && gust >= 39) out.push({ item: 'מעיל רוח', why: `משבים עד ${Math.round(gust)} קמ"ש.` });
  const uv = maxOf((p) => p.uv.max);
  if (uv != null && uv >= 6) out.push({ item: 'כובע רחב, משקפי שמש וקרם הגנה', why: `מדד UV עד ${Math.round(uv)}.` });
  if (heat >= 1) out.push({ item: 'מלחים או חטיף מלוח', why: 'עומס חום בתחזית.' });
  const snow = maxOf((p) => p.snow.max);
  if ((snow ?? 0) > 0) out.push({ item: 'נעליים אטומות וחותלות', why: `נחזה שלג: עד ${(snow ?? 0).toFixed(1)} ס"מ לשעה.` });
  const frz = minOf((p) => p.freezing.min);
  if (frz != null && opt.maxEle > 2500 && frz < opt.maxEle) out.push({ item: 'ציוד לשלג וקרח לפי המסלול (קרמפונים, גרזן קרח)', why: `קו האפס (${Math.round(frz)} מ') נמוך מהנקודה הגבוהה במסלול (${Math.round(opt.maxEle)} מ'). הבחירה בציוד תלויה בתנאים ובניסיון.` });
  if (hazard('thunder') >= 1) out.push({ item: 'תוכנית ירידה מרכסים ופסגות', why: 'סיכון לסופות רעמים בתחזית. זה לא ציוד אלא החלטה מראש לאן יורדים.' });
  if (opt.upstreamRain) out.push({ item: 'מסלול חלופי מחוץ לנחל', why: 'נחזה גשם במעלה האגן. בנחל אין ציוד שמגן משיטפון.' });
  if (valid.length < points.length || valid.length === 0) out.push({ item: 'הרשימה חלקית', why: 'לחלק מהמסלול אין נתוני תחזית, ולכן ייתכן שחסרים פריטים.' });
  return out;
}

export interface Snapshot {
  at: number;
  departUtc: number;
  level: number;
  summary: string;
  points: { distM: number; level: number; temp: number | null; gust: number | null; rain: number | null }[];
}

export const snapshot = (a: Assessment, at: number, departUtc: number): Snapshot => ({
  at, departUtc, level: a.level, summary: a.summary,
  points: a.points.map((p) => ({ distM: p.distM, level: p.level, temp: p.temp.median, gust: p.gust.max, rain: p.precip.max })),
});

/** מה השתנה בין שתי בדיקות. משווים רק כששעת היציאה זהה, אחרת ההבדל נובע מהתוכנית ולא מהתחזית. */
export function forecastChanges(prev: Snapshot, now: Snapshot): { comparable: boolean; lines: string[] } {
  if (prev.departUtc !== now.departUtc) return { comparable: false, lines: [] };
  const lines: string[] = [];
  const names = ['תקין', 'זהירות', 'אזהרה', 'סכנה'];
  if (now.level !== prev.level) lines.push(`רמת הסיכון הכוללת ${now.level > prev.level ? 'עלתה' : 'ירדה'} מ"${names[prev.level]}" ל"${names[now.level]}".`);
  let dT = 0, dG = 0, dR = 0, up = 0, down = 0;
  for (const p of now.points) {
    const q = prev.points.find((x) => Math.abs(x.distM - p.distM) < 50);
    if (!q) continue;
    if (p.level > q.level) up++; else if (p.level < q.level) down++;
    const d = (a: number | null, b: number | null) => (a == null || b == null ? 0 : a - b);
    if (Math.abs(d(p.temp, q.temp)) > Math.abs(dT)) dT = d(p.temp, q.temp);
    if (Math.abs(d(p.gust, q.gust)) > Math.abs(dG)) dG = d(p.gust, q.gust);
    if (Math.abs(d(p.rain, q.rain)) > Math.abs(dR)) dR = d(p.rain, q.rain);
  }
  if (up) lines.push(`ב-${up} נקודות הסיכון עלה.`);
  if (down) lines.push(`ב-${down} נקודות הסיכון ירד.`);
  if (Math.abs(dT) >= 3) lines.push(`טמפרטורה: שינוי של עד ${dT > 0 ? '+' : '−'}${Math.abs(Math.round(dT))}°C.`);
  if (Math.abs(dG) >= 15) lines.push(`משבי רוח: שינוי של עד ${dG > 0 ? '+' : '−'}${Math.abs(Math.round(dG))} קמ"ש.`);
  if (Math.abs(dR) >= 1) lines.push(`גשם: שינוי של עד ${dR > 0 ? '+' : '−'}${Math.abs(dR).toFixed(1)} מ"מ לשעה.`);
  return { comparable: true, lines };
}

/** תחזית מפולות רשמית לפי אזור. רק קישור: האפליקציה אינה מחשבת סיכון מפולות. */
export function avalancheService(lat: number, lon: number): { name: string; url: string } | null {
  const box = (s: number, w: number, n: number, e: number) => lat >= s && lat <= n && lon >= w && lon <= e;
  if (box(48, -141, 70, -110) || box(48, -110, 60, -52)) return { name: 'Avalanche Canada', url: 'https://avalanche.ca/' };
  if (box(31, -125, 49, -104) || box(54, -170, 71, -141) || box(43, -75, 46, -67)) return { name: 'Avalanche.org (שירותי המפולות של ארה"ב)', url: 'https://avalanche.org/' };
  if (box(-47.5, 166, -39, 177)) return { name: 'NZ Avalanche Advisory', url: 'https://www.avalanche.net.nz/' };
  if (box(36, -10, 71, 27)) return { name: 'EAWS: שירותי התרעת המפולות האירופיים', url: 'https://www.avalanches.org/' };
  return null;
}
