/** תחזית לנקודה אחת (המיקום שלי או נקודה שנבחרה במפה): עכשיו והשעות הקרובות. */
import tzlookup from 'tz-lookup';
import { assessPoint, LEVEL_NAMES, type PointAssessment } from './assess';
import { h, fmt, num } from './dom';
import { windDirName } from './meteo';
import { fetchForecast, ForecastError, type FetchOptions } from './openmeteo';
type FetchFn = NonNullable<FetchOptions['fetchFn']>;
import { modelLabel, type Settings } from './settings';
import { windyUrl } from './share';
import { fmtAge, fmtTime } from './tz';
import type { Forecast } from './types';

export interface PointWx { lat: number; lon: number; ele: number | null; tz: string; forecast: Forecast; rows: PointAssessment[] }

/** שעות התצוגה: עכשיו, ואז כל 3 שעות עגולות עד 48 שעות קדימה */
export function wxTimes(nowMs: number, stepH = 3, hours = 48): number[] {
  const out = [nowMs];
  const step = stepH * 3600000;
  for (let t = Math.ceil((nowMs + 1800000) / step) * step; t <= nowMs + hours * 3600000; t += step) out.push(t);
  return out;
}

export async function fetchPointWx(lat: number, lon: number, ele: number | null, settings: Settings, now = Date.now(), fetchFn?: FetchFn): Promise<PointWx> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) throw new ForecastError('אין חיבור לרשת, ולכן אי אפשר למשוך תחזית לנקודה הזו.', 'network');
  const forecast = await fetchForecast([{ distM: 0, lat, lon, ele: ele ?? NaN, isPeak: false }], {
    models: settings.models, startMs: now - 3600000, endMs: now + 49 * 3600000, peakLevelsMinEle: settings.peakLevelsMinEle, now, fetchFn,
  });
  const p = forecast.points[0];
  if (!p) throw new ForecastError('לא התקבלה תחזית לנקודה הזו.', 'network');
  const rows = wxTimes(now).map((t) => assessPoint(p, t, forecast.fetchedAt, settings.thresholds));
  return { lat, lon, ele, tz: tzlookup(lat, lon), forecast, rows };
}

const dayName = (ms: number, tz: string) => new Intl.DateTimeFormat('he-IL', { weekday: 'short', timeZone: tz }).format(ms);
const v = (x: number | null, d = 0) => (x == null ? '—' : fmt(x, d));

export function renderPointWx(w: PointWx, label: string, now = Date.now()): HTMLElement {
  const cur = w.rows[0];
  const head = h('div', { class: 'sub' }, `${label} · ${w.lat.toFixed(4)}, ${w.lon.toFixed(4)}${w.ele != null ? ` · גובה ${Math.round(w.ele)} מ׳` : ''}`);
  if (w.rows.every((r) => r.missing)) return h('div', {}, head, h('div', { class: 'err', role: 'alert' }, 'התחזית התקבלה ריקה מכל המודלים. אין נתון להציג, וזה אינו אומר שמזג האוויר טוב.'));
  const row = (r: PointAssessment, i: number) => h('tr', { class: `lv${r.missing ? 'x' : r.level}` },
    h('td', {}, i === 0 ? 'עכשיו' : `${dayName(r.arriveUtc, w.tz)} ${fmtTime(r.arriveUtc, w.tz)}`),
    h('td', {}, r.missing ? '—' : `${v(r.temp.median)}°`),
    h('td', {}, r.missing ? '—' : `${v(r.wind.median)}/${v(r.gust.median)}`),
    h('td', {}, r.missing ? '—' : `${v(r.precip.median, 1)}`),
    h('td', {}, r.missing ? 'אין נתון' : r.hazards.length ? r.hazards.map((x) => x.text).join(', ') : LEVEL_NAMES[0]));
  return h('div', {}, head,
    cur.missing ? h('div', { class: 'note' }, 'אין נתון לשעה הנוכחית.') : h('div', { class: 'wx-now' },
      h('span', { class: 'big' }, num(`${v(cur.temp.median)}°`)),
      h('span', {}, 'מרגיש ', num(`${v(cur.windChill.median ?? cur.temp.median)}°`), ' · רוח ', num(v(cur.wind.median)), ' משבים ', num(v(cur.gust.median)), ' קמ"ש',
        cur.windDir != null ? ` מ${windDirName(cur.windDir)}` : '', ' · גשם ', num(`${v(cur.precip.median, 1)} מ"מ`), ' · UV ', num(v(cur.uv.median)))),
    cur.hazards.length ? h('div', { class: `nav-wx lv${cur.level}` }, cur.hazards.map((x) => x.text).join(' · ')) : null,
    w.rows.some((r) => r.lowConf) ? h('div', { class: 'note' }, 'ודאות נמוכה בחלק מהשעות: יש פער גדול בין המודלים.') : null,
    h('div', { class: 'wx-scroll' }, h('table', { class: 'wx-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'שעה'), h('th', {}, '°C'), h('th', {}, 'רוח/משב'), h('th', {}, 'מ"מ'), h('th', {}, 'מצב'))),
      h('tbody', {}, ...w.rows.map(row)))),
    h('div', { class: 'sub muted' }, `Open-Meteo, חציון של ${w.forecast.models.map(modelLabel).join(', ')}. נמשך ${fmtAge(now - w.forecast.fetchedAt)}. שעון ${w.tz}. `,
      'התחזית היא לנקודה עצמה, בלי בדיקת גשם במעלה האגן ובלי אזהרות רשמיות. ',
      h('a', { href: windyUrl(w.lat, w.lon), target: '_blank', rel: 'noopener' }, 'Windy.com')));
}
