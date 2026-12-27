import type { Forecast, ForecastPoint, ModelSeries } from './types';
import { levelsAround } from './meteo';

export const API = 'https://api.open-meteo.com/v1';

export const SURFACE_VARS = [
  'temperature_2m',
  'relative_humidity_2m',
  'wet_bulb_temperature_2m',
  'precipitation',
  'snowfall',
  'precipitation_probability',
  'wind_speed_10m',
  'wind_gusts_10m',
  'wind_direction_10m',
  'uv_index',
  'cape',
  'weather_code',
  'freezing_level_height',
];

export const LEVEL_VARS = ['temperature', 'wind_speed', 'wind_direction', 'geopotential_height'];

/** טווח התחזית המרבי של Open-Meteo בימים */
export const MAX_FORECAST_DAYS = 16;

export class ForecastError extends Error {
  constructor(
    message: string,
    public kind: 'network' | 'rate' | 'api' | 'range',
  ) {
    super(message);
  }
}

export interface FetchPoint {
  distM: number;
  lat: number;
  lon: number;
  ele: number;
  isPeak: boolean;
}

const r5 = (n: number) => n.toFixed(5);
export const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function buildForecastUrl(points: FetchPoint[], vars: string[], models: string[], startMs: number, endMs: number): string {
  const q = [
    `latitude=${points.map((p) => r5(p.lat)).join(',')}`,
    `longitude=${points.map((p) => r5(p.lon)).join(',')}`,
    `elevation=${points.map((p) => Math.round(p.ele)).join(',')}`,
    `hourly=${vars.join(',')}`,
    `models=${models.join(',')}`,
    `start_date=${isoDate(startMs)}`,
    `end_date=${isoDate(endMs)}`,
    'timeformat=unixtime',
    'timezone=GMT',
    'wind_speed_unit=kmh',
  ];
  return `${API}/forecast?${q.join('&')}`;
}

/**
 * מפרק את מפתחות התשובה. כשמבקשים כמה מודלים Open-Meteo מחזיר "<משתנה>_<מודל>";
 * עם מודל יחיד המפתח הוא שם המשתנה בלבד. הפירוק לפי שמות המשתנים שביקשנו, כך שהוא
 * אינו תלוי בשם המדויק שהשרת נותן למודל.
 */
export function parseHourly(hourly: Record<string, unknown>, vars: string[], models: string[]): Record<string, ModelSeries> {
  const sorted = vars.slice().sort((a, b) => b.length - a.length);
  const out: Record<string, ModelSeries> = {};
  for (const key of Object.keys(hourly)) {
    if (key === 'time') continue;
    const v = sorted.find((name) => key === name || key.startsWith(name + '_'));
    if (!v) continue;
    const model = key === v ? models[0] : key.slice(v.length + 1);
    const arr = hourly[key];
    if (!Array.isArray(arr)) continue;
    (out[model] ??= {})[v] = arr.map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : null));
  }
  return out;
}

type FetchFn = (url: string) => Promise<Response>;

export async function getJson(url: string, fetchFn: FetchFn): Promise<any> {
  let res: Response;
  try {
    res = await fetchFn(url);
  } catch {
    throw new ForecastError('אין חיבור ל-Open-Meteo. בדוק את החיבור לרשת ונסה שוב.', 'network');
  }
  if (res.status === 429) {
    throw new ForecastError('Open-Meteo דחה את הבקשה: מכסת הקריאות מוצתה. נסה שוב מאוחר יותר.', 'rate');
  }
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    /* גוף לא תקין מטופל למטה */
  }
  if (!res.ok || body?.error) {
    throw new ForecastError(`Open-Meteo החזיר שגיאה: ${body?.reason ?? 'HTTP ' + res.status}`, 'api');
  }
  if (body == null) throw new ForecastError('התקבלה מ-Open-Meteo תשובה שאינה ניתנת לקריאה.', 'api');
  return body;
}

/** ספריות המטא-דאטה של כל מודל, לקבלת זמן הריצה האחרונה */
const META_DIRS: Record<string, string[]> = {
  ecmwf_ifs025: ['ecmwf_ifs025'],
  ecmwf_ifs: ['ecmwf_ifs'],
  gfs_seamless: ['ncep_gfs013', 'ncep_gfs025'],
  ncep_gfs_seamless: ['ncep_gfs013', 'ncep_gfs025'],
  icon_seamless: ['dwd_icon_global_native', 'dwd_icon'],
  dwd_icon_seamless: ['dwd_icon_global_native', 'dwd_icon'],
};

async function fetchModelRun(model: string, fetchFn: FetchFn): Promise<number | null> {
  for (const dir of META_DIRS[model] ?? []) {
    try {
      const res = await fetchFn(`https://api.open-meteo.com/data/${dir}/static/meta.json`);
      if (!res.ok) continue;
      const j = await res.json();
      if (typeof j?.last_run_initialisation_time === 'number') return j.last_run_initialisation_time;
    } catch {
      return null;
    }
  }
  return null;
}

export interface FetchOptions {
  models: string[];
  startMs: number;
  endMs: number;
  peakLevelsMinEle: number;
  /** משתני קרקע נוספים מעבר ל-SURFACE_VARS, למשל cloud_cover */
  extraVars?: string[];
  maxLevelPeaks?: number;
  now?: number;
  fetchFn?: FetchFn;
  onProgress?: (done: number, total: number) => void;
}

/**
 * מביא תחזית לכל נקודות הדגימה. הבקשות נשלחות בזו אחר זו (Open-Meteo מעבד בקשה אחת
 * בכל פעם ללקוח חינמי) ובקבוצות של עד 25 נקודות.
 */
export async function fetchForecast(points: FetchPoint[], opt: FetchOptions): Promise<Forecast> {
  const fetchFn = opt.fetchFn ?? ((u: string) => fetch(u));
  const vars = opt.extraVars?.length ? [...SURFACE_VARS, ...opt.extraVars] : SURFACE_VARS;
  const now = opt.now ?? Date.now();
  const horizon = now + MAX_FORECAST_DAYS * 86400000;
  if (opt.startMs > horizon) {
    throw new ForecastError(`הטיול מתחיל מעבר לטווח התחזית (${MAX_FORECAST_DAYS} ימים). אין תחזית להציג.`, 'range');
  }
  if (opt.endMs < now - 86400000) {
    throw new ForecastError('תאריך הטיול כבר עבר. עדכן את תאריך היציאה כדי לקבל תחזית.', 'range');
  }
  const endMs = Math.min(opt.endMs, horizon - 86400000);
  const startMs = Math.min(opt.startMs, endMs);

  const levelPeaks = points
    .filter((p) => p.isPeak && p.ele >= opt.peakLevelsMinEle)
    .sort((a, b) => b.ele - a.ele)
    .slice(0, opt.maxLevelPeaks ?? 5);
  const chunks: FetchPoint[][] = [];
  for (let i = 0; i < points.length; i += 25) chunks.push(points.slice(i, i + 25));
  const total = chunks.length + levelPeaks.length + opt.models.length;
  let done = 0;
  const tick = () => opt.onProgress?.(++done, total);

  const out: ForecastPoint[] = [];
  for (const chunk of chunks) {
    const body = await getJson(buildForecastUrl(chunk, vars, opt.models, startMs, endMs), fetchFn);
    const list: any[] = Array.isArray(body) ? body : [body];
    if (list.length !== chunk.length) throw new ForecastError('התקבל מ-Open-Meteo מספר נקודות שונה ממה שהתבקש.', 'api');
    chunk.forEach((p, i) => {
      const h = list[i]?.hourly;
      if (!h || !Array.isArray(h.time)) throw new ForecastError('בתשובה של Open-Meteo חסרים נתונים שעתיים.', 'api');
      out.push({ ...p, times: h.time, data: parseHourly(h, vars, opt.models) });
    });
    tick();
  }

  for (const peak of levelPeaks) {
    const levels = levelsAround(peak.ele);
    const vars = levels.flatMap((l) => LEVEL_VARS.map((v) => `${v}_${l}hPa`));
    const target = out.find((p) => p.distM === peak.distM);
    try {
      const body = await getJson(buildForecastUrl([peak], vars, opt.models, startMs, endMs), fetchFn);
      const h = (Array.isArray(body) ? body[0] : body)?.hourly;
      if (target && h) {
        target.levels = levels;
        target.levelData = parseHourly(h, vars, opt.models);
      }
    } catch (e) {
      // שכבות הלחץ הן תוספת: אם נכשלו, התחזית בגובה הקרקע עדיין מוצגת והחוסר מסומן בממשק
      if (e instanceof ForecastError && e.kind === 'rate') throw e;
    }
    tick();
  }

  const modelRuns: Record<string, number | null> = {};
  for (const m of opt.models) {
    modelRuns[m] = await fetchModelRun(m, fetchFn);
    tick();
  }
  const models = Array.from(new Set(out.flatMap((p) => Object.keys(p.data))));
  return { fetchedAt: now, models: models.length ? models : opt.models, modelRuns, points: out };
}

/** גבהים מ-Copernicus GLO-90 דרך Open-Meteo, עד 100 נקודות בבקשה */
export async function fetchElevations(lat: number[], lon: number[], fetchFn: FetchFn = (u) => fetch(u)): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < lat.length; i += 100) {
    const la = lat.slice(i, i + 100).map(r5).join(',');
    const lo = lon.slice(i, i + 100).map(r5).join(',');
    const body = await getJson(`${API}/elevation?latitude=${la}&longitude=${lo}`, fetchFn);
    if (!Array.isArray(body.elevation)) throw new ForecastError('תשובת הגבהים של Open-Meteo אינה תקינה.', 'api');
    out.push(...body.elevation.map((x: unknown) => (typeof x === 'number' ? x : NaN)));
  }
  return out;
}
