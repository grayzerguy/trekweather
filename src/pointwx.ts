/** תחזית לנקודה אחת (המיקום שלי או נקודה שנבחרה במפה): עכשיו והשעות הקרובות. */
import { icon } from './icons';
import tzlookup from 'tz-lookup';
import * as SunCalc from 'suncalc';
import { assessPoint, bucketHourly, interpHourly, type PointAssessment } from './assess';
import { h, fmt, num } from './dom';
import { windDirName } from './meteo';
import { fetchForecast, ForecastError, type FetchOptions } from './openmeteo';
type FetchFn = NonNullable<FetchOptions['fetchFn']>;
import { modelLabel, type Settings, type Thresholds } from './settings';
import { haversine } from './geo';
import { windyUrl } from './share';
import { govmapAerialUrl } from './aerial';
import { fmtAge, fmtTime, localParts } from './tz';
import type { Forecast } from './types';

export interface PointWx { lat: number; lon: number; ele: number | null; tz: string; forecast: Forecast; rows: PointAssessment[];
  /** קוד מזג אוויר (WMO) לכל שורה: החמור מבין המודלים. null כשאין נתון. */
  codes: (number | null)[];
  /** עננות באחוזים לכל שורה, לפי מודל. מודל בלי נתון (או תחזית שנשמרה לפני שהעננות נוספה) = null. */
  clouds: Record<string, (number | null)[]>;
  /** מוצגת מהזיכרון של הטלפון ולא מהרשת: למה, ובאיזה מרחק מהנקודה שנבחרה */
  saved?: { reason: string; offM: number } }

/** תחזית לנקודה כפי שהיא נשמרת בטלפון לשימוש בלי רשת */
export interface SavedWx { lat: number; lon: number; ele: number | null; tz: string; forecast: Forecast; label: string }
export const SAVED_WX_KEY = 'pointwx';
export const SAVED_WX_MAX = 12;
/** כמה שעות קדימה נמשכות ונשמרות (הטבלה מציגה 48 מתוכן, תמיד מ"עכשיו") */
export const WX_FETCH_HOURS = 120;
const SAME_POINT_M = 300;
/** עד איזה מרחק תחזית שמורה מוצגת במקום נקודה שנבחרה בלי רשת */
export const SAVED_NEAR_M = 5000;

/** מוסיף תחזית לרשימת השמורות: מחליף שמורה קודמת לאותה נקודה, החדשה ראשונה, ולכל היותר SAVED_WX_MAX */
export function addSaved(list: SavedWx[], item: SavedWx, max = SAVED_WX_MAX): SavedWx[] {
  return [item, ...list.filter((x) => haversine(x.lat, x.lon, item.lat, item.lon) > SAME_POINT_M)].slice(0, max);
}

/** השמורה הקרובה ביותר לנקודה, אם היא בטווח */
export function nearestSaved(list: SavedWx[], lat: number, lon: number, maxM = SAVED_NEAR_M): { item: SavedWx; offM: number } | null {
  let best: { item: SavedWx; offM: number } | null = null;
  for (const item of list) {
    const offM = haversine(item.lat, item.lon, lat, lon);
    if (offM <= maxM && (!best || offM < best.offM)) best = { item, offM };
  }
  return best;
}

/** בונה את שורות התצוגה מתחזית (חדשה או שמורה) לזמן הנוכחי */
export function buildWx(sv: SavedWx, th: Thresholds, now = Date.now(), saved?: PointWx['saved']): PointWx {
  const p = sv.forecast.points[0];
  const times = wxTimes(now, 1, 48);
  const rows = times.map((t) => assessPoint(p, t, sv.forecast.fetchedAt, th));
  const codes = times.map((t) => {
    let c: number | null = null;
    for (const m of Object.keys(p.data)) { const v = bucketHourly(p.times, p.data[m].weather_code, t / 1000); if (v != null && (c == null || v > c)) c = v; }
    return c;
  });
  const clouds: Record<string, (number | null)[]> = {};
  for (const m of Object.keys(p.data)) clouds[m] = times.map((t) => interpHourly(p.times, p.data[m].cloud_cover, t / 1000));
  return { lat: sv.lat, lon: sv.lon, ele: sv.ele, tz: sv.tz, forecast: sv.forecast, rows, codes, clouds, saved };
}

/** שעות התצוגה: עכשיו, ואז כל 3 שעות עגולות עד 48 שעות קדימה */
export function wxTimes(nowMs: number, stepH = 3, hours = 48): number[] {
  const out = [nowMs];
  const step = stepH * 3600000;
  for (let t = Math.ceil((nowMs + 1800000) / step) * step; t <= nowMs + hours * 3600000; t += step) out.push(t);
  return out;
}

export async function fetchPointWx(lat: number, lon: number, ele: number | null, settings: Settings, now = Date.now(), fetchFn?: FetchFn, label = ''): Promise<{ wx: PointWx; save: SavedWx }> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) throw new ForecastError('אין חיבור לרשת, ולכן אי אפשר למשוך תחזית לנקודה הזו.', 'network');
  const forecast = await fetchForecast([{ distM: 0, lat, lon, ele: ele ?? NaN, isPeak: false }], {
    models: settings.models, startMs: now - 3600000, endMs: now + WX_FETCH_HOURS * 3600000, peakLevelsMinEle: settings.peakLevelsMinEle, now, fetchFn, extraVars: ['cloud_cover'],
  });
  if (!forecast.points[0]) throw new ForecastError('לא התקבלה תחזית לנקודה הזו.', 'network');
  const save: SavedWx = { lat, lon, ele, tz: tzlookup(lat, lon), forecast, label };
  return { wx: buildWx(save, settings.thresholds, now), save };
}

const dayName = (ms: number, tz: string) => new Intl.DateTimeFormat('he-IL', { weekday: 'short', timeZone: tz }).format(ms);
const v = (x: number | null, d = 0) => (x == null ? '—' : fmt(x, d));

/** סוג הסמל לקוד מזג אוויר של WMO. לילה משנה רק את סמלי השמיים הבהירים. null = אין נתון. */
export type WxKind = 'sun' | 'moon' | 'partly' | 'partly-night' | 'cloud' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'storm';
export function wxKind(code: number | null, night: boolean): WxKind | null {
  if (code == null) return null;
  if (code >= 95) return 'storm';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if ((code >= 61 && code <= 67) || code === 81 || code === 82) return 'rain';
  if ((code >= 51 && code <= 57) || code === 80) return 'drizzle';
  if (code === 45 || code === 48) return 'fog';
  if (code === 3) return 'cloud';
  if (code === 2) return night ? 'partly-night' : 'partly';
  if (code === 1) return night ? 'moon' : 'partly';
  return night ? 'moon' : 'sun';
}
const WX_NAMES: Record<WxKind, string> = { sun: 'בהיר', moon: 'לילה בהיר', partly: 'מעונן חלקית', 'partly-night': 'מעונן חלקית', cloud: 'מעונן', fog: 'ערפל', drizzle: 'טפטוף', rain: 'גשם', snow: 'שלג', storm: 'סופת רעמים' };
/** סמל בקו למזג האוויר, צבוע לפי הסוג ועם תיאור לקורא מסך */
export function wxIconEl(code: number | null, night: boolean, size = 22): Node {
  const k = wxKind(code, night);
  if (!k) return document.createTextNode('·');
  const el = icon(`wx-${k}`, size);
  el.classList.add('wxi', `wxi-${k}`);
  el.removeAttribute('aria-hidden'); el.setAttribute('role', 'img'); el.setAttribute('aria-label', WX_NAMES[k]);
  return el;
}

/** צבע רקע לטמפרטורה: כחול בקור, ירוק במתון, אדום בחום */
export function tempColor(t: number | null): string {
  if (t == null) return 'transparent';
  const hue = Math.max(0, Math.min(250, 240 - (t + 10) * 5.4));
  return `hsl(${Math.round(hue)} 75% 78%)`;
}
const shade = (x: number | null, full: number, rgb: string) => (x == null || x <= 0 ? 'transparent' : `rgba(${rgb},${Math.min(0.85, 0.15 + (0.7 * x) / full).toFixed(2)})`);

function isNight(ms: number, lat: number, lon: number): boolean {
  const t = SunCalc.getTimes(new Date(ms), lat, lon);
  const up = t.sunrise?.getTime() ?? NaN, down = t.sunset?.getTime() ?? NaN;
  if (!Number.isFinite(up) || !Number.isFinite(down)) return false;
  return ms < up || ms > down;
}

/** חציון של ערכים קיימים; null כשאין אף ערך */
export function medianOf(vals: (number | null | undefined)[]): number | null {
  const a = vals.filter((x): x is number => x != null && Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  return a.length % 2 ? a[a.length >> 1] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
}

export function renderPointWx(w: PointWx, label: string, now = Date.now()): HTMLElement {
  const box = h('div', {});
  let compare = false;
  const draw = () => { box.replaceChildren(body(w, label, now, compare, (c) => { compare = c; draw(); })); };
  draw();
  return box;
}

function body(w: PointWx, label: string, now: number, compare: boolean, setCompare: (c: boolean) => void): HTMLElement {
  const cur = w.rows[0];
  const head = h('div', { class: 'sub' }, `${label} · ${w.lat.toFixed(4)}, ${w.lon.toFixed(4)}${w.ele != null ? ` · גובה ${Math.round(w.ele)} מ׳` : ''}`);
  const age = now - w.forecast.fetchedAt;
  const savedNote = w.saved ? h('div', { class: 'note', role: 'status' },
    h('b', {}, `${w.saved.reason} מוצגת תחזית שנשמרה בטלפון ${fmtAge(age)}`),
    w.saved.offM > 300 ? `, לנקודה במרחק ${w.saved.offM < 1000 ? Math.round(w.saved.offM / 10) * 10 + ' מ׳' : (w.saved.offM / 1000).toFixed(1) + ' ק"מ'} מהנקודה שנבחרה` : '',
    '. היא לא התעדכנה מאז.', age > 6 * 3600000 ? ' הנתונים ישנים: ייתכן שהתחזית השתנתה.' : '') : null;
  if (w.rows.every((r) => r.missing)) return h('div', {}, head, savedNote, h('div', { class: 'err', role: 'alert' },
    w.saved ? 'התחזית השמורה ישנה מדי ואינה מכסה עוד את השעות הקרובות. אין נתון להציג, וזה אינו אומר שמזג האוויר טוב.' : 'התחזית התקבלה ריקה מכל המודלים. אין נתון להציג, וזה אינו אומר שמזג האוויר טוב.'));
  // רצועת שעות אופקית: עמודה לכל שעה, שורה לכל מדד
  const cells = (fn: (r: PointAssessment, i: number) => HTMLElement) => w.rows.map((r, i) => {
    const c = fn(r, i);
    const lp = localParts(r.arriveUtc, w.tz);
    if (i > 0 && lp.h === 0) c.classList.add('daystart');
    return c;
  });
  const td = (text: string | Node, bg = 'transparent', cls = '') => h('td', { class: cls, style: bg === 'transparent' ? '' : bg.startsWith('rgba') ? `background:${bg}` : `background:${bg};color:#111` }, text);
  const line = (label: string, fn: (r: PointAssessment, i: number) => HTMLElement) => h('tr', {}, h('th', {}, label), ...cells(fn));
  const models = w.forecast.models;
  const short = (m: string) => (/ecmwf/.test(m) ? 'ECMWF' : /gfs/.test(m) ? 'GFS' : /icon/.test(m) ? 'ICON' : modelLabel(m));
  const cloudMed = (i: number) => medianOf(models.map((m) => w.clouds[m]?.[i]));
  const hasCloud = w.rows.some((_r, i) => cloudMed(i) != null);
  /** שורה לכל מודל, עם קו מפריד מעל הקבוצה */
  const perModel = (label: string, fn: (r: PointAssessment, m: string, i: number) => HTMLElement) => models.map((m, k) => {
    const tr = h('tr', { class: k === 0 ? 'grp' : '' }, h('th', {}, k === 0 ? h('b', {}, label + ' ') : null, h('span', { class: 'mdl' }, short(m))), ...cells((r, i) => fn(r, m, i)));
    return tr;
  });
  const firstOfDay = (i: number) => i === 0 || localParts(w.rows[i].arriveUtc, w.tz).h === 0;
  const hazards: string[] = [];
  let lastKey = '';
  w.rows.forEach((r, i) => {
    const key = r.hazards.map((x) => x.type + x.level).join();
    if (key && key !== lastKey && hazards.length < 4) hazards.push(`${i === 0 ? 'עכשיו' : `${dayName(r.arriveUtc, w.tz)} ${fmtTime(r.arriveUtc, w.tz)}`}: ${r.hazards.map((x) => x.text).join(', ')}`);
    lastKey = key;
  });
  const aerial = govmapAerialUrl(w.lat, w.lon, 16);
  return h('div', {}, head, savedNote,
    cur.missing ? h('div', { class: 'note' }, 'אין נתון לשעה הנוכחית.') : h('div', { class: 'wx-now' },
      h('span', { class: 'ico' }, wxIconEl(w.codes[0], isNight(cur.arriveUtc, w.lat, w.lon), 34)),
      h('span', { class: 'big' }, num(`${v(cur.temp.median)}°`)),
      h('span', {}, 'מרגיש ', num(`${v(cur.windChill.median ?? cur.temp.median)}°`), ' · רוח ', num(v(cur.wind.median)), '/', num(v(cur.gust.median)), ' קמ"ש',
        cur.windDir != null ? ` מ${windDirName(cur.windDir)}` : '', ' · UV ', num(v(cur.uv.median)))),
    h('div', { class: 'row', style: 'gap:6px;margin-bottom:6px' },
      h('button', { class: 'small' + (!compare ? ' primary' : ''), 'aria-pressed': String(!compare), onclick: () => setCompare(false) }, 'חציון המודלים'),
      h('button', { class: 'small' + (compare ? ' primary' : ''), 'aria-pressed': String(compare), onclick: () => setCompare(true) }, 'השוואת מודלים')),
    h('div', { class: 'wx-strip', tabindex: '0', 'aria-label': 'תחזית שעתית ל-48 שעות, נגללת לצדדים' }, h('table', {},
      h('tr', { class: 'day' }, h('th', {}, ''), ...cells((r, i) => td(firstOfDay(i) ? dayName(r.arriveUtc, w.tz) : '', 'transparent', 'dayname'))),
      line('שעה', (r, i) => td(i === 0 ? 'עכשיו' : String(localParts(r.arriveUtc, w.tz).h), 'transparent', i === 0 ? 'nowcol' : '')),
      line('', (r, i) => td(r.missing ? '·' : wxIconEl(w.codes[i], isNight(r.arriveUtc, w.lat, w.lon)), 'transparent', 'ico')),
      ...(compare ? [
        ...perModel('טמפ׳', (r, m) => td(v(r.temp.byModel[m] ?? null), tempColor(r.temp.byModel[m] ?? null))),
        ...perModel('גשם', (r, m) => { const x = r.precip.byModel[m] ?? null; return td(x == null ? '—' : x > 0 ? v(x, 1) : '', shade(x, 5, '40,120,255')); }),
        ...perModel('רוח', (r, m) => td(v(r.wind.byModel[m] ?? null), shade(r.wind.byModel[m] ?? null, 60, '150,90,220'))),
        ...perModel('משבים', (r, m) => td(v(r.gust.byModel[m] ?? null), shade(r.gust.byModel[m] ?? null, 80, '150,90,220'))),
        ...(hasCloud ? perModel('עננות', (_r, m, i) => { const x = w.clouds[m]?.[i] ?? null; return td(x == null ? '—' : v(x), shade(x, 100, '120,125,135')); }) : []),
      ] : [
        line('°C', (r) => td(r.missing ? '—' : v(r.temp.median), tempColor(r.missing ? null : r.temp.median))),
        line('גשם מ"מ', (r) => td(r.missing ? '—' : (r.precip.median ?? 0) > 0 ? v(r.precip.median, 1) : '', shade(r.precip.median, 5, '40,120,255'))),
        ...(hasCloud ? [line('עננות %', (_r, i) => { const x = cloudMed(i); return td(x == null ? '—' : v(x), shade(x, 100, '120,125,135')); })] : []),
        line('רוח', (r) => td(r.missing ? '—' : v(r.wind.median), shade(r.wind.median, 60, '150,90,220'))),
        line('משבים', (r) => td(r.missing ? '—' : v(r.gust.median), shade(r.gust.median, 80, '150,90,220'))),
      ]),
      line('כיוון', (r) => { const c = td(r.windDir == null ? '' : '↑'); if (r.windDir != null) { const sp = h('span', { style: `display:inline-block;transform:rotate(${Math.round(r.windDir + 180)}deg)`, 'aria-label': `מ${windDirName(r.windDir)}` }, '↑'); c.textContent = ''; c.append(sp); } return c; }),
      h('tr', { class: 'risk' }, h('th', {}, 'סיכון'), ...cells((r) => h('td', { class: `lvbar lv${r.missing ? 'x' : r.level}`, title: r.hazards.map((x) => x.text).join(', ') }))))),
    hazards.length ? h('div', { class: `nav-wx lv${Math.max(...w.rows.map((r) => r.level))}`, style: 'margin:6px 0 0' }, ...hazards.map((t) => h('div', {}, t)))
      : h('div', { class: 'sub' }, 'אין חריגה מספי הסיכון ב-48 השעות הקרובות, לפי התחזית בלבד.'),
    w.rows.some((r) => r.lowConf) ? h('div', { class: 'note' }, 'ודאות נמוכה בחלק מהשעות: יש פער גדול בין המודלים.', compare ? '' : ' לחץ "השוואת מודלים" כדי לראות היכן.') : null,
    !hasCloud ? h('div', { class: 'sub muted' }, 'אין נתוני עננות בתחזית הזו (נשמרה לפני שנוספו). רענן כשיש רשת.') : null,
    h('div', { class: 'sub muted' }, 'החץ מראה לאן הרוח נושבת. ', `Open-Meteo, חציון של ${w.forecast.models.map(modelLabel).join(', ')}. נמשך ${fmtAge(age)}. שעון ${w.tz}. `,
      'התחזית היא לנקודה עצמה, בלי בדיקת גשם במעלה האגן ובלי אזהרות רשמיות. ', w.saved ? null : 'נשמרה בטלפון לשימוש בלי רשת. ',
      h('a', { href: windyUrl(w.lat, w.lon), target: '_blank', rel: 'noopener' }, 'Windy.com'),
      aerial ? ' · ' : null, aerial ? h('a', { href: aerial, target: '_blank', rel: 'noopener' }, 'תצלום אוויר ב-GovMap') : null));
}
