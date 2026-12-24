/** בדיקת "גשם במעלה האגן" לטיול: טעינת רשת הזרימה, משיכת גשם חזוי לנקודות באגן, והרכבת התוצאה */
import { assessUpstream, basinPoints, cellAt, HydroError, parseFlow, routeReaches, UpstreamCounter, upstreamCells, type FlowGrid, type RainSeries, type UpstreamRain } from './hydro';
import { mapCache } from './mapcache';
import { API, ForecastError, getJson, isoDate, MAX_FORECAST_DAYS, parseHourly } from './openmeteo';

export const FLOW_FILE = 'flow.bin.gz';
/** תקרת גודל אגן לסריקה: כ-6,500 קמ"ר. באגן גדול יותר נבדק החלק הקרוב למסלול. */
const MAX_BASIN_CELLS = 400000;
const POINTS_PER_BASIN = 12;
const MAX_POINTS = 50;

export interface FloodReach {
  fromM: number;
  toM: number;
  areaKm2: number;
  /** האגן גדול מהתקרה, ונבדק רק חלקו הקרוב */
  truncated: boolean;
  points: number;
  rain: UpstreamRain;
}

export interface FloodCheck {
  checkedAt: number;
  /** ok: נבדק. outside: המסלול מחוץ לאזור שיש לו רשת זרימה. */
  status: 'ok' | 'outside';
  /** חלק מהמסלול מחוץ לרשת */
  partlyOutside: boolean;
  reaches: FloodReach[];
  /** קטעי נחל קטנים שלא נבדקו כי היו יותר מדי */
  dropped: number;
  minKm2: number;
  thresholds: [number, number, number];
  models: string[];
  gridBuiltAt: string;
}

let grid: Promise<FlowGrid> | null = null;

/** יש שרתים שמגישים את הקובץ עם Content-Encoding והדפדפן כבר פתח אותו, ויש שמגישים אותו כמות שהוא. מזהים לפי התוכן. */
async function gunzip(res: Response): Promise<ArrayBuffer> {
  const buf = await res.arrayBuffer();
  const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;
  if (typeof DecompressionStream === 'undefined') throw new HydroError('הדפדפן הזה ישן מדי לפתיחת קובץ האגנים.');
  try {
    return await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  } catch {
    throw new HydroError('קובץ האגנים פגום ולא נפתח.');
  }
}

/** רשת הזרימה: מהעותק השמור בטלפון, ואם אין, מהשרת (כ-2.5MB, פעם אחת) */
export function loadFlowGrid(baseUrl: string, fetchFn: typeof fetch = fetch): Promise<FlowGrid> {
  grid ??= (async () => {
    const url = baseUrl + FLOW_FILE;
    const cache = await mapCache();
    let res = (await cache?.match(url)) ?? null;
    if (!res) {
      let net: Response;
      try {
        net = await fetchFn(url);
      } catch {
        throw new HydroError('קובץ האגנים לא ירד (אין חיבור). בדיקת הגשם במעלה האגן לא בוצעה.');
      }
      if (!net.ok) throw new HydroError(`קובץ האגנים לא זמין בשרת (HTTP ${net.status}). בדיקת הגשם במעלה האגן לא בוצעה.`);
      await cache?.put(url, net.clone()).catch(() => {});
      res = net;
    }
    return parseFlow(await gunzip(res));
  })();
  grid.catch(() => { grid = null; });
  return grid;
}

export async function hasFlowGrid(baseUrl: string): Promise<boolean> {
  return !!(await (await mapCache())?.match(baseUrl + FLOW_FILE));
}

type FetchFn = (url: string) => Promise<Response>;

/** גשם שעתי חזוי לנקודות, מכל המודלים */
export async function fetchRain(points: { lat: number; lon: number }[], startMs: number, endMs: number, models: string[], fetchFn: FetchFn = (u) => fetch(u)): Promise<RainSeries[]> {
  const out: RainSeries[] = [];
  for (let i = 0; i < points.length; i += 25) {
    const chunk = points.slice(i, i + 25);
    const url = `${API}/forecast?latitude=${chunk.map((p) => p.lat.toFixed(3)).join(',')}&longitude=${chunk.map((p) => p.lon.toFixed(3)).join(',')}`
      + `&hourly=precipitation&models=${models.join(',')}&start_date=${isoDate(startMs)}&end_date=${isoDate(endMs)}&timeformat=unixtime&timezone=GMT`;
    const body = await getJson(url, fetchFn);
    const list: any[] = Array.isArray(body) ? body : [body];
    if (list.length !== chunk.length) throw new ForecastError('התקבל מ-Open-Meteo מספר נקודות שונה ממה שהתבקש.', 'api');
    chunk.forEach((p, k) => {
      const h = list[k]?.hourly;
      if (!h || !Array.isArray(h.time)) throw new ForecastError('בתשובה של Open-Meteo חסרים נתונים שעתיים.', 'api');
      const parsed = parseHourly(h, ['precipitation'], models);
      out.push({ lat: p.lat, lon: p.lon, times: h.time, byModel: Object.fromEntries(Object.entries(parsed).map(([m, v]) => [m, v.precipitation ?? []])) });
    });
  }
  return out;
}

export interface FloodInput {
  lat: number[];
  lon: number[];
  dist: number[];
  arriveAt: (distM: number) => number;
  minKm2: number;
  thresholds: [number, number, number];
  models: string[];
  now?: number;
  fetchFn?: FetchFn;
}

export async function checkFlood(g: FlowGrid, input: FloodInput): Promise<FloodCheck> {
  const now = input.now ?? Date.now();
  const base = { checkedAt: now, minKm2: input.minKm2, thresholds: input.thresholds, models: input.models, gridBuiltAt: g.builtAt };
  if (input.lat.every((la, i) => cellAt(g, la, input.lon[i]) < 0)) return { ...base, status: 'outside', partlyOutside: true, reaches: [], dropped: 0 };
  const found = routeReaches(g, input.lat, input.lon, input.dist, { minKm2: input.minKm2 }, new UpstreamCounter(g));
  const plans = found.reaches.map((r) => {
    const basin = upstreamCells(g, r.outlet, MAX_BASIN_CELLS);
    return { reach: r, truncated: basin.truncated, points: basinPoints(g, basin.cells, POINTS_PER_BASIN) };
  });
  // נקודה אחת משרתת כמה קטעים כשהאגנים חופפים
  const key = (p: { lat: number; lon: number }) => `${p.lat.toFixed(2)},${p.lon.toFixed(2)}`;
  const unique = new Map<string, { lat: number; lon: number }>();
  for (const p of plans) for (const pt of p.points) if (unique.size < MAX_POINTS && !unique.has(key(pt))) unique.set(key(pt), pt);
  let series: RainSeries[] = [];
  if (plans.length) {
    const horizon = now + (MAX_FORECAST_DAYS - 1) * 86400000;
    const start = Math.min(...plans.map((p) => input.arriveAt(p.reach.fromM))) - 24 * 3600000;
    const end = Math.max(...plans.map((p) => input.arriveAt(p.reach.toM)));
    if (start > horizon) throw new ForecastError(`הטיול מעבר לטווח התחזית (${MAX_FORECAST_DAYS} ימים). הגשם במעלה האגן לא נבדק.`, 'range');
    if (end < now - 5 * 86400000) throw new ForecastError('תאריך הטיול עבר. הגשם במעלה האגן לא נבדק.', 'range');
    series = await fetchRain([...unique.values()], start, Math.min(end, horizon), input.models, input.fetchFn);
  }
  const byKey = new Map(series.map((s, i) => [[...unique.keys()][i], s]));
  return {
    ...base, status: 'ok', partlyOutside: found.outside, dropped: found.dropped,
    reaches: plans.map((p) => {
      const mine = p.points.map((pt) => byKey.get(key(pt))).filter((s): s is RainSeries => !!s);
      return { fromM: p.reach.fromM, toM: p.reach.toM, areaKm2: p.reach.areaKm2, truncated: p.truncated, points: mine.length,
        rain: assessUpstream(mine, input.arriveAt(p.reach.fromM), input.arriveAt(p.reach.toM), input.thresholds) };
    }),
  };
}

/** הרמה החמורה ביותר בבדיקה; null כשאין קטעי נחל או שאין נתונים לאף אחד מהם */
export function floodLevel(f: FloodCheck | null | undefined): 0 | 1 | 2 | 3 | null {
  if (!f || f.status !== 'ok') return null;
  let level: 0 | 1 | 2 | 3 | null = null;
  for (const r of f.reaches) if (r.rain.level != null && (level == null || r.rain.level > level)) level = r.rain.level;
  return level;
}
