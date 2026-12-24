import type { Forecast, ForecastPoint, ModelSeries } from './types';
import type { Thresholds } from './settings';
import { discomfortIndex, interpolateToHeight, isThunderCode, wetBulbStull, windChill, type LevelValue, type SummitValue } from './meteo';
import { fmtDay, fmtTime } from './tz';

export interface Stat {
  median: number | null;
  min: number | null;
  max: number | null;
  byModel: Record<string, number | null>;
  /** מספר המודלים שהחזירו ערך */
  n: number;
}

export type HazardType = 'thunder' | 'gust' | 'cold' | 'rain' | 'snow' | 'heat' | 'uv';

export interface Hazard {
  type: HazardType;
  level: 1 | 2 | 3;
  value: number;
  text: string;
}

export interface PointAssessment {
  distM: number;
  ele: number;
  isPeak: boolean;
  arriveUtc: number;
  /** אין נתוני תחזית לשעת ההגעה (מחוץ לטווח או שכל המודלים החזירו ריק) */
  missing: boolean;
  temp: Stat;
  wind: Stat;
  gust: Stat;
  windDir: number | null;
  precip: Stat;
  precipProb: Stat;
  snow: Stat;
  uv: Stat;
  cape: Stat;
  freezing: Stat;
  windChill: Stat;
  heat: Stat;
  thunderModels: string[];
  summit: Record<string, SummitValue | null> | null;
  summitWind: Stat | null;
  summitTemp: Stat | null;
  level: 0 | 1 | 2 | 3;
  hazards: Hazard[];
  lowConf: boolean;
  lowConfReasons: string[];
}

export interface Assessment {
  points: PointAssessment[];
  summary: string;
  level: 0 | 1 | 2 | 3;
  lowConf: boolean;
}

function stat(byModel: Record<string, number | null>): Stat {
  const vals = Object.values(byModel).filter((v): v is number => v != null && Number.isFinite(v));
  if (vals.length === 0) return { median: null, min: null, max: null, byModel, n: 0 };
  vals.sort((a, b) => a - b);
  const mid = vals.length >> 1;
  const median = vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
  return { median, min: vals[0], max: vals[vals.length - 1], byModel, n: vals.length };
}

/** ערך בשעת ההגעה: אינטרפולציה ליניארית בין שתי השעות העוטפות */
export function interpHourly(times: number[], arr: (number | null)[] | undefined, tSec: number): number | null {
  if (!arr || times.length === 0 || tSec < times[0] || tSec > times[times.length - 1]) return null;
  const step = times.length > 1 ? times[1] - times[0] : 3600;
  const x = (tSec - times[0]) / step;
  const i = Math.floor(x);
  const a = arr[i];
  const b = arr[Math.min(i + 1, arr.length - 1)];
  if (a == null && b == null) return null;
  if (a == null) return x - i >= 0.5 ? b : null;
  if (b == null) return x - i < 0.5 ? a : null;
  return a + (x - i) * (b - a);
}

/** ערך מצטבר (גשם, שלג): הסכום של השעה שבה נופלת שעת ההגעה. ב-Open-Meteo הערך שייך לשעה שקדמה לחותמת. */
export function bucketHourly(times: number[], arr: (number | null)[] | undefined, tSec: number): number | null {
  if (!arr || times.length === 0 || tSec < times[0] - 3600 || tSec > times[times.length - 1]) return null;
  const step = times.length > 1 ? times[1] - times[0] : 3600;
  const i = Math.max(0, Math.ceil((tSec - times[0]) / step));
  return arr[Math.min(i, arr.length - 1)] ?? null;
}

function perModel(p: ForecastPoint, fn: (s: ModelSeries) => number | null): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const m of Object.keys(p.data)) out[m] = fn(p.data[m]);
  return out;
}

function levelOf(value: number | null, th: readonly number[], descending = false): 0 | 1 | 2 | 3 {
  if (value == null) return 0;
  let lvl = 0;
  for (let i = 0; i < th.length; i++) if (descending ? value <= th[i] : value >= th[i]) lvl = i + 1;
  return lvl as 0 | 1 | 2 | 3;
}

const r0 = (n: number) => String(Math.round(n));
const r1 = (n: number) => (Math.round(n * 10) / 10).toString();

export function assessPoint(p: ForecastPoint, arriveUtc: number, fetchedAt: number, th: Thresholds): PointAssessment {
  const t = arriveUtc / 1000;
  const temp = stat(perModel(p, (s) => interpHourly(p.times, s.temperature_2m, t)));
  const wind = stat(perModel(p, (s) => interpHourly(p.times, s.wind_speed_10m, t)));
  const gust = stat(perModel(p, (s) => interpHourly(p.times, s.wind_gusts_10m, t)));
  const precip = stat(perModel(p, (s) => bucketHourly(p.times, s.precipitation, t)));
  const precipProb = stat(perModel(p, (s) => bucketHourly(p.times, s.precipitation_probability, t)));
  const snow = stat(perModel(p, (s) => bucketHourly(p.times, s.snowfall, t)));
  const uv = stat(perModel(p, (s) => interpHourly(p.times, s.uv_index, t)));
  const cape = stat(perModel(p, (s) => interpHourly(p.times, s.cape, t)));
  const freezing = stat(perModel(p, (s) => interpHourly(p.times, s.freezing_level_height, t)));
  const chill = stat(
    perModel(p, (s) => {
      const T = interpHourly(p.times, s.temperature_2m, t);
      const V = interpHourly(p.times, s.wind_speed_10m, t);
      return T == null || V == null ? null : windChill(T, V);
    }),
  );
  const heat = stat(
    perModel(p, (s) => {
      const T = interpHourly(p.times, s.temperature_2m, t);
      if (T == null) return null;
      let Tw = interpHourly(p.times, s.wet_bulb_temperature_2m, t);
      if (Tw == null) {
        const rh = interpHourly(p.times, s.relative_humidity_2m, t);
        if (rh == null) return null;
        Tw = wetBulbStull(T, rh);
      }
      return discomfortIndex(T, Tw);
    }),
  );
  const thunderModels: string[] = [];
  for (const m of Object.keys(p.data)) {
    const codes = p.data[m].weather_code;
    if (!codes || p.times.length === 0) continue;
    const i = Math.floor((t - p.times[0]) / 3600);
    if (isThunderCode(codes[i] ?? null) || isThunderCode(codes[i + 1] ?? null)) thunderModels.push(m);
  }
  let windDir: number | null = null;
  for (const m of Object.keys(p.data)) {
    const d = bucketHourly(p.times, p.data[m].wind_direction_10m, t);
    if (d != null) {
      windDir = d;
      break;
    }
  }

  let summit: Record<string, SummitValue | null> | null = null;
  let summitWind: Stat | null = null;
  let summitTemp: Stat | null = null;
  if (p.levels && p.levelData) {
    summit = {};
    for (const m of Object.keys(p.levelData)) {
      const s = p.levelData[m];
      const vals: LevelValue[] = p.levels.map((l) => ({
        gph: interpHourly(p.times, s[`geopotential_height_${l}hPa`], t),
        temp: interpHourly(p.times, s[`temperature_${l}hPa`], t),
        windSpeed: interpHourly(p.times, s[`wind_speed_${l}hPa`], t),
        windDir: interpHourly(p.times, s[`wind_direction_${l}hPa`], t),
      }));
      summit[m] = interpolateToHeight(p.levels, vals, p.ele);
    }
    const pick = (f: (v: SummitValue) => number | null) =>
      stat(Object.fromEntries(Object.entries(summit!).map(([m, v]) => [m, v ? f(v) : null])));
    summitWind = pick((v) => v.windSpeed);
    summitTemp = pick((v) => v.temp);
  }

  const missing = temp.n === 0 && gust.n === 0 && precip.n === 0;
  const hazards: Hazard[] = [];
  const add = (type: HazardType, level: number, value: number, text: string) => {
    if (level > 0) hazards.push({ type, level: level as 1 | 2 | 3, value, text });
  };
  // הערכת הסיכון שמרנית: לכל משתנה נלקח הערך המחמיר מבין המודלים
  if (thunderModels.length) add('thunder', thunderModels.length >= 2 ? 3 : 2, thunderModels.length, 'סיכון לסופת רעמים');
  else if (cape.max != null && (precip.max ?? 0) >= 0.1) {
    add('thunder', levelOf(cape.max, th.cape), cape.max, `אי-יציבות גבוהה (CAPE ${r0(cape.max)})`);
  }
  const gustWorst = Math.max(gust.max ?? -Infinity, summitWind?.max ?? -Infinity);
  if (Number.isFinite(gustWorst)) {
    const fromSummit = (summitWind?.max ?? -Infinity) > (gust.max ?? -Infinity);
    add('gust', levelOf(gustWorst, th.gust), gustWorst, `${fromSummit ? 'רוח בגובה הפסגה' : 'משבי רוח'} עד ${r0(gustWorst)} קמ"ש`);
  }
  let coldWorst = chill.min;
  if (summitTemp?.min != null && summitWind?.max != null) {
    const sc = windChill(summitTemp.min, summitWind.max);
    if (coldWorst == null || sc < coldWorst) coldWorst = sc;
  }
  if (coldWorst != null) add('cold', levelOf(coldWorst, th.windChill, true), coldWorst, `קור מורגש עד ${r0(coldWorst)}°`);
  if (precip.max != null) add('rain', levelOf(precip.max - (snow.max ?? 0) * 0.7, th.rain), precip.max, `גשם עד ${r1(precip.max)} מ"מ/שעה`);
  if (snow.max != null) add('snow', levelOf(snow.max, th.snow), snow.max, `שלג עד ${r1(snow.max)} ס"מ/שעה`);
  if (heat.max != null) add('heat', levelOf(heat.max, th.heat), heat.max, `עומס חום (מדד ${r0(heat.max)})`);
  if (uv.max != null) add('uv', levelOf(uv.max, th.uv), uv.max, `קרינת UV ${r0(uv.max)}`);

  const reasons: string[] = [];
  if (!missing) {
    const leadDays = (arriveUtc - fetchedAt) / 86400000;
    if (leadDays > th.lowConfDays) reasons.push(`טווח של ${r0(leadDays)} ימים`);
    if (temp.n === 1) reasons.push('רק מודל אחד זמין');
    if (temp.n > 1 && temp.max! - temp.min! > th.spreadTemp) reasons.push(`פער של ${r0(temp.max! - temp.min!)}° בין המודלים`);
    if (gust.n > 1 && gust.max! - gust.min! > th.spreadGust) reasons.push(`פער של ${r0(gust.max! - gust.min!)} קמ"ש במשבים`);
    if (precip.n > 1 && precip.max! - precip.min! >= th.spreadRain) reasons.push('המודלים חלוקים לגבי גשם');
  }
  const level = hazards.reduce<number>((m, h) => Math.max(m, h.level), 0) as 0 | 1 | 2 | 3;
  return {
    distM: p.distM, ele: p.ele, isPeak: p.isPeak, arriveUtc, missing,
    temp, wind, gust, windDir, precip, precipProb, snow, uv, cape, freezing, windChill: chill, heat,
    thunderModels, summit, summitWind, summitTemp, level, hazards,
    lowConf: reasons.length > 0, lowConfReasons: reasons,
  };
}

const PRIORITY: HazardType[] = ['thunder', 'gust', 'cold', 'rain', 'snow', 'heat', 'uv'];
const SHORT: Record<HazardType, string> = {
  thunder: 'סופות רעמים', gust: 'רוח', cold: 'קור', rain: 'גשם', snow: 'שלג', heat: 'עומס חום', uv: 'UV',
};
export const LEVEL_NAMES = ['תקין', 'זהירות', 'אזהרה', 'סכנה'];

const km = (m: number) => (Math.round(m / 100) / 10).toString();

/** משפט סיכום אחד: מה הבעיה, איפה ומתי */
export function summarize(points: PointAssessment[], tz: string): string {
  if (points.length === 0 || points.every((p) => p.missing)) {
    return 'אין נתוני תחזית לשעות הטיול. לא ניתן להעריך את התנאים.';
  }
  const partial = points.some((p) => p.missing);
  const lowConf = points.some((p) => p.lowConf);
  let best: { type: HazardType; level: number; count: number } | null = null;
  for (const type of PRIORITY) {
    let level = 0;
    let count = 0;
    for (const p of points) for (const h of p.hazards) if (h.type === type) {
      if (h.level > level) { level = h.level; count = 1; } else if (h.level === level) count++;
    }
    if (level > 0 && (!best || level > best.level)) best = { type, level, count };
  }
  const tail = (partial ? ' לחלק מהמסלול אין נתוני תחזית.' : '') + (lowConf ? ' ודאות נמוכה בחלק מהנקודות.' : '');
  if (!best) return 'לא נמצאו חריגות מעל ספי האזהרה בתחזית. זו תחזית ולא הבטחה.' + tail;
  const hit = points.filter((p) => p.hazards.some((h) => h.type === best!.type && h.level === best!.level));
  const hz = hit.map((p) => p.hazards.find((h) => h.type === best!.type)!);
  const worst = hz.reduce((a, b) => (best!.type === 'cold' ? (b.value < a.value ? b : a) : b.value > a.value ? b : a));
  const first = hit[0];
  const last = hit[hit.length - 1];
  const where = first === last ? `בק"מ ${km(first.distM)}` : `בק"מ ${km(first.distM)}–${km(last.distM)}`;
  const sameDay = fmtDay(first.arriveUtc, tz) === fmtDay(last.arriveUtc, tz);
  const when =
    first === last
      ? `${fmtDay(first.arriveUtc, tz)} בסביבות ${fmtTime(first.arriveUtc, tz)}`
      : sameDay
        ? `${fmtDay(first.arriveUtc, tz)} בין ${fmtTime(first.arriveUtc, tz)} ל-${fmtTime(last.arriveUtc, tz)}`
        : `מ${fmtDay(first.arriveUtc, tz)} ${fmtTime(first.arriveUtc, tz)} עד ${fmtDay(last.arriveUtc, tz)} ${fmtTime(last.arriveUtc, tz)}`;
  const others = PRIORITY.filter((t) => t !== best!.type && points.some((p) => p.hazards.some((h) => h.type === t && h.level >= 2)));
  const more = others.length ? ` בנוסף: ${others.map((t) => SHORT[t]).join(', ')}.` : '';
  return `${LEVEL_NAMES[best.level]}: ${worst.text} ${where}, ${when}.${more}${tail}`;
}

/**
 * מעריך את כל נקודות התחזית. arriveAt מחזיר את שעת ההגעה (UTC, אלפיות שנייה) למרחק נתון במסלול.
 */
export function assess(forecast: Forecast, arriveAt: (distM: number) => number, th: Thresholds, tz: string): Assessment {
  const points = forecast.points.map((p) => assessPoint(p, arriveAt(p.distM), forecast.fetchedAt, th));
  return {
    points,
    summary: summarize(points, tz),
    level: points.reduce<number>((m, p) => Math.max(m, p.level), 0) as 0 | 1 | 2 | 3,
    lowConf: points.some((p) => p.lowConf),
  };
}
