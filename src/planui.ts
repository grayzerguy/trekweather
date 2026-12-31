/** כרטיס "תכנון": אור וחושך, אל-חזור, מתי לצאת, ציוד, שינויים בתחזית, נקודות בדרך ואיכות אוויר */
import { demSampler, exposureAlong, exposureSummary, type ExposureSummary } from './terrain';
import { h, km, set } from './dom';
import { fmtAge, fmtDay, fmtDayTime, fmtDuration, fmtTime, localParts, localToUtc } from './tz';
import { avalancheService, darkSections, dayLight, forecastChanges, gearList, moonAt, rankDepartures, stormStart, turnaround, type DepartureOption } from './planning';
import { eaqiBand } from './airq';
import { fetchPois, POI_NAMES, PoiError } from './poi';
import { fetchForecast, ForecastError, type FetchPoint } from './openmeteo';
import { floodLevel } from './flood';
import { litresText, WATER_SOURCE, waterPlan } from './fieldguide';
import type { Assessment } from './assess';
import type { Derived } from './route';
import type { Settings } from './settings';
import type { Forecast, Trip } from './types';

export interface PlanCtx {
  trip: Trip;
  d: Derived;
  a: Assessment | null;
  settings: Settings;
  save: () => Promise<unknown>;
  /** המשתמש בחר שעת יציאה חדשה מהדירוג */
  setDeparture: (utc: number) => void;
}

const H = 3600000;
const section = (title: string, open: boolean, ...body: (Node | string | null)[]) => h('details', { open }, h('summary', {}, title), ...body);
const ext = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener' }, text);

/** מצב שנשמר בין רינדורים של אותו מסך: הדירוג האחרון והודעות */
export interface PlanState {
  ranking: { fetchedAt: number; forDepart: number; options: DepartureOption[] } | null;
  rankMsg: string;
  rankBusy: boolean;
  poiMsg: string;
  poiBusy: boolean;
  shade: { forDepart: number; sum: ExposureSummary } | null;
  shadeMsg: string;
  shadeBusy: boolean;
}
export const newPlanState = (): PlanState => ({ ranking: null, rankMsg: '', rankBusy: false, poiMsg: '', poiBusy: false, shade: null, shadeMsg: '', shadeBusy: false });

export function renderPlanning(box: HTMLElement, ctx: PlanCtx, st: PlanState): void {
  const { trip, d, a, settings } = ctx;
  const tz = trip.tz;
  const n = trip.lat.length - 1;
  const rerender = () => renderPlanning(box, ctx, st);
  const arrive = d.timeline.arrive;
  const end = d.timeline.endUtc;
  const multiDay = trip.plan.nights.length > 0;

  // ---------- אור וחושך ----------
  const startDay = dayLight(trip.lat[0], trip.lon[0], trip.plan.departUtc);
  const endDay = dayLight(trip.lat[n], trip.lon[n], end);
  const dark = darkSections(d.dist, trip.lat, trip.lon, arrive);
  const darkMin = Math.round(dark.reduce((s, x) => s + (x.toT - x.fromT), 0) / 60000);
  const beforeDuskMin = endDay.dusk == null ? null : Math.round((endDay.dusk - end) / 60000);
  const tm = (t: number | null) => (t == null ? 'אין' : fmtTime(t, tz));
  const moon = moonAt(trip.lat[n], trip.lon[n], endDay.dusk ?? end);
  // צל ושמש: לפי בקשה בלבד, כי החישוב מוריד אריחי גובה
  const shadeFresh = st.shade && st.shade.forDepart === trip.plan.departUtc ? st.shade.sum : null;
  const shadeBtn = h('button', { disabled: st.shadeBusy, onclick: async () => {
    st.shadeBusy = true; st.shadeMsg = ''; rerender();
    try {
      const step = Math.max(1, Math.round(trip.lat.length / 120));
      const idx: number[] = [];
      for (let i = 0; i < trip.lat.length; i += step) idx.push(i);
      const { fetchDemTile } = await import('./map');
      const exp = await exposureAlong(idx.map((i) => ({ lat: trip.lat[i], lon: trip.lon[i], t: arrive[i] })), demSampler(fetchDemTile));
      st.shade = { forDepart: trip.plan.departUtc, sum: exposureSummary(idx.map((i) => d.dist[i]).concat(d.totalM), exp) };
    } catch {
      st.shadeMsg = navigator.onLine === false ? 'אין רשת, ונתוני הגובה של האזור אינם שמורים בטלפון. לא חושב.' : 'טעינת נתוני הגובה נכשלה. לא חושב.';
    }
    st.shadeBusy = false; rerender();
  } }, st.shadeBusy ? 'מחשב…' : shadeFresh ? 'חשב שוב צל ושמש' : 'חשב צל ושמש לאורך המסלול');
  const pct = (m: number) => `${Math.round((m / Math.max(1, d.totalM)) * 100)}%`;
  const shadeBox = h('div', {},
    shadeFresh ? h('p', {}, h('b', {}, 'לפי שעות ההגעה: '), `${pct(shadeFresh.sunM)} מהמסלול בשמש ישירה, ${pct(shadeFresh.shadeM)} בצל ההרים${shadeFresh.nightM > 0 ? `, ${pct(shadeFresh.nightM)} אחרי השקיעה` : ''}.`,
      shadeFresh.longestSun ? ` הקטע הרצוף הארוך ביותר בשמש: ק"מ \u2066${km(shadeFresh.longestSun.fromM)}–${km(shadeFresh.longestSun.toM)}\u2069.` : '') : null,
    st.shadeMsg ? h('p', { class: 'err' }, st.shadeMsg) : null,
    shadeBtn,
    h('p', { class: 'muted small' }, 'צל מטופוגרפיה בלבד, בלי עננים, עצים וקירות קניון צרים. "בשמש" אינו מדד לעומס חום.'));
  const light = section('אור וחושך', dark.length > 0,
    h('p', {}, `ביום היציאה (${fmtDay(trip.plan.departUtc, tz)}): זריחה ${tm(startDay.sunrise)}, שקיעה ${tm(startDay.sunset)}.`),
    h('p', {}, `ביום הסיום: שקיעה ${tm(endDay.sunset)}, חשכה ${tm(endDay.dusk)}. סיום מתוכנן ${fmtTime(end, tz)}`,
      beforeDuskMin == null ? '.' : beforeDuskMin >= 0 ? `, ${fmtDuration(beforeDuskMin * 60000)} לפני החשכה.` : `, ${fmtDuration(-beforeDuskMin * 60000)} אחרי החשכה.`),
    dark.length
      ? h('div', { class: 'nav-wx lv1' }, h('b', {}, `${darkMin} דקות הליכה בחושך: `), dark.map((s) => `ק"מ \u2066${km(s.fromM)}–${km(s.toM)}\u2069 (${fmtTime(s.fromT, tz)}–${fmtTime(s.toT, tz)})`).join(', '), '.')
      : h('p', {}, 'לפי התוכנית כל המסלול באור.'),
    h('p', {}, `ירח בערב הסיום: ${Math.round(moon.fraction * 100)}% מואר, ${moon.altitude > 0 ? `${Math.round(moon.altitude)}° מעל האופק בתחילת החשכה` : 'מתחת לאופק בתחילת החשכה'}. `, moon.bright ? 'בשמיים בהירים הוא נותן אור של ממש, אבל לא מחליף פנס.' : 'אל תבנה על אור ירח.'),
    shadeBox,
    h('p', { class: 'muted small' }, '"חשכה" היא סוף הדמדומים האזרחיים. בקניון או ביער חשוך מוקדם יותר.'));

  // ---------- שעת אל-חזור ----------
  let turnBody: (Node | string | null)[];
  if (multiDay) turnBody = [h('p', {}, 'בטיול עם לינה שעת אל-חזור אינה מחושבת.')];
  else if (endDay.dusk == null) turnBody = [h('p', {}, 'באזור הזה אין חשכה ביום הטיול, ולכן אין מועד לחשב מולו.')];
  else {
    const storm = trip.forecast ? stormStart(trip.forecast, settings.thresholds, trip.plan.departUtc, endDay.dusk) : null;
    const byStorm = storm != null && storm.t < endDay.dusk;
    const deadline = byStorm ? storm!.t : endDay.dusk;
    const t = turnaround(d.dist, d.ele, arrive, trip.plan, deadline);
    turnBody = !t ? [h('p', {}, 'המסלול קצר מדי לחישוב.')] : [
      h('p', {}, h('b', {}, `המועד: ${fmtTime(deadline, tz)}, `), byStorm ? `תחילת מזג האוויר הקשה לפי התחזית (${storm!.text} בק"מ ${km(storm!.distM)}). החשכה ב-${fmtTime(endDay.dusk, tz)}.` : 'החשכה.',
        trip.forecast ? '' : ' אין תחזית, ולכן המועד הוא החשכה בלבד.'),
      t.marginMs >= 0
        ? h('p', {}, `בקצב המתוכנן תסיים ${fmtDuration(t.marginMs)} לפני המועד.`)
        : h('div', { class: 'nav-wx lv2' }, h('b', {}, `בקצב המתוכנן תסיים ${fmtDuration(-t.marginMs)} אחרי המועד. `), 'הקדם את היציאה או קצר את המסלול.'),
      h('p', {}, 'השעה האחרונה להיות בכל נקודה כדי לסיים עד המועד:'),
      h('table', { class: 'plain' }, h('tbody', {}, ...t.marks.map((m) => h('tr', {},
        h('td', {}, `ק"מ ${km(m.distM)}`), h('td', {}, h('b', {}, fmtTime(m.latestT, tz))), h('td', {}, m.via === 'back' ? 'ואז לחזור להתחלה' : 'ואז להמשיך לסוף'), h('td', { class: 'muted' }, `מתוכנן ${fmtTime(m.plannedT, tz)}`))))),
      h('p', {}, `עד ק"מ ${km(t.commitM)} (מתוכנן ${fmtTime(t.commitT, tz)}) החזרה להתחלה קצרה יותר מההמשך. אחריו קצר יותר להמשיך.`),
      h('p', { class: 'muted small' }, 'החישוב מניח את הקצב שהגדרת גם בדרך חזרה, בלי הפסקות נוספות, ושאפשר לחזור באותה דרך. השאר מרווח.'),
    ];
  }
  const turn = section('שעת אל-חזור', false, ...turnBody);

  // ---------- מתי הכי כדאי לצאת ----------
  const runRanking = async () => {
    if (st.rankBusy) return;
    st.rankBusy = true; st.rankMsg = ''; rerender();
    try {
      if (!navigator.onLine) throw new ForecastError('אין חיבור לרשת.', 'network');
      const now = Date.now();
      const lp = localParts(trip.plan.departUtc, tz);
      const day0 = Math.max(localToUtc(lp.y, lp.mo, lp.d, 0, 0, tz) - 86400000, now);
      const duration = end - trip.plan.departUtc;
      // עד 10 נקודות לאורך המסלול, כדי לחסוך במכסת הקריאות
      const stepS = Math.max(1, Math.ceil(d.samples.length / 10));
      const pts: FetchPoint[] = d.samples.filter((s, i) => i % stepS === 0 || i === d.samples.length - 1 || s.isPeak).slice(0, 14)
        .map((s) => ({ distM: s.distM, lat: trip.lat[s.index], lon: trip.lon[s.index], ele: d.hasEle ? d.ele[s.index] : NaN, isPeak: false }));
      const wide: Forecast = await fetchForecast(pts, { models: settings.models, startMs: day0, endMs: day0 + 3 * 86400000 + duration, peakLevelsMinEle: 99999, maxLevelPeaks: 0 });
      const cands: number[] = [];
      for (let dayN = 0; dayN < 4; dayN++) {
        const p = localParts(day0 + dayN * 86400000 + 12 * H, tz);
        for (let hour = 4; hour <= 15; hour++) {
          const t = localToUtc(p.y, p.mo, p.d, hour, 0, tz);
          if (t > now && t < day0 + 4 * 86400000) cands.push(t);
        }
      }
      if (!cands.includes(trip.plan.departUtc) && trip.plan.departUtc > now) cands.push(trip.plan.departUtc);
      const options = rankDepartures(wide, settings.thresholds, tz, trip.plan.departUtc, d.arriveAt, end, { dist: d.dist, lat: trip.lat, lon: trip.lon, arrive }, cands);
      st.ranking = { fetchedAt: now, forDepart: trip.plan.departUtc, options };
    } catch (e) {
      st.rankMsg = e instanceof ForecastError ? e.message : 'ההשוואה נכשלה: ' + (e as Error).message;
    }
    st.rankBusy = false; rerender();
  };
  const rk = st.ranking && st.ranking.forDepart === trip.plan.departUtc ? st.ranking : null;
  const optRow = (o: DepartureOption, rank: number, current: boolean) => h('div', { class: `nav-wx ${o.score == null ? 'lvx' : 'lv' + o.level}` },
    h('b', {}, `${rank}. ${fmtDayTime(o.departUtc, tz)}`), current ? ' (הבחירה הנוכחית)' : '', ` · סיום ${fmtTime(o.endUtc, tz)}`,
    h('div', {}, o.summary),
    o.reasons.length ? h('div', { class: 'muted small' }, o.reasons.join(' · ')) : null,
    current || o.score == null ? null : h('button', { class: 'small', style: 'margin-top:6px', onclick: () => ctx.setDeparture(o.departUtc) }, 'בחר את המועד הזה'));
  let whenBody: (Node | string | null)[];
  if (multiDay) whenBody = [h('p', {}, 'בטיול עם לינה ההשוואה אינה זמינה.')];
  else {
    const scored = rk ? rk.options.filter((o) => o.score != null) : [];
    const curIdx = rk ? rk.options.findIndex((o) => o.departUtc === trip.plan.departUtc) : -1;
    whenBody = [
      h('p', {}, 'משווה יציאה בכל שעה עגולה בין 04:00 ל-15:00, מהיום שלפני המועד שבחרת ועד יומיים אחריו, לפי אותם ספי סיכון ועם קנס על הליכה בחושך.'),
      h('button', { class: 'block', disabled: st.rankBusy, onclick: () => void runRanking() }, st.rankBusy ? 'משווה…' : rk ? 'השווה שוב' : 'השווה מועדי יציאה'),
      st.rankMsg ? h('div', { class: 'err', role: 'alert', style: 'margin-top:8px' }, st.rankMsg + ' אין דירוג להציג.') : null,
      rk && scored.length === 0 ? h('div', { class: 'note', style: 'margin-top:8px' }, 'לאף אחד מהמועדים אין נתוני תחזית מלאים, ולכן אין דירוג.') : null,
      ...(rk ? scored.slice(0, 5).map((o, i) => optRow(o, i + 1, o.departUtc === trip.plan.departUtc)) : []),
      rk && curIdx >= 5 && rk.options[curIdx].score != null ? optRow(rk.options[curIdx], curIdx + 1, true) : null,
      rk && scored.length ? h('p', { class: 'muted small' }, `דורגו ${scored.length} מועדים, לפי תחזית שנמשכה ${fmtAge(Date.now() - rk.fetchedAt)}. הדירוג לפי התחזית בלבד, בלי אזהרות רשמיות ובלי גשם במעלה האגן.`) : null,
    ];
  }
  const when = section('מתי הכי כדאי לצאת', !!rk || st.rankBusy || !!st.rankMsg, ...whenBody);

  // ---------- ציוד ----------
  const gear = a
    ? gearList(a.points, { hours: (end - trip.plan.departUtc) / H, darkMin, beforeDuskMin, maxEle: d.hasEle ? d.maxEle : 0, upstreamRain: (floodLevel(trip.flood) ?? 0) >= 1 })
    : null;
  const gearSec = section('רשימת ציוד לפי התחזית', false,
    gear ? h('ul', { class: 'gear' }, ...gear.map((g) => h('li', {}, h('b', {}, g.item), h('div', { class: 'muted small' }, g.why))))
      : h('p', {}, 'אין תחזית, ולכן אין רשימה. לחץ "עדכן תחזית".'),
    gear ? h('p', { class: 'muted small' }, 'הרשימה נגזרת מהתחזית ומהתוכנית בלבד. היא אינה מחליפה ציוד שהמסלול עצמו דורש (חבלים, מפה, ביגוד החלפה).') : null);

  // ---------- מים ----------
  const heatVals = a ? a.points.map((p) => p.heat.max).filter((v): v is number => v != null) : [];
  const heatMax = heatVals.length ? Math.max(...heatVals) : null;
  const wp = waterPlan((end - trip.plan.departUtc) / H, heatMax, settings.thresholds.heat[1]);
  const waterSec = section('כמה מים לקחת', false,
    !wp ? h('p', {}, 'אין משך טיול, ולכן אין חישוב.')
      : h('div', {},
        wp.litres != null
          ? h('p', {}, h('b', { class: 'water-big' }, `לפחות ${litresText(wp.litres)} לאדם`), ` (${wp.heavy ? 'עומס חום כבד' : 'עומס חום רגיל'}, ${wp.beyondTable ? 'שורת 10 השעות' : `עד ${wp.bandH} שעות`}).`)
          : h('p', {}, h('b', { class: 'water-big' }, `לפחות ${litresText(wp.normalL)} לאדם`), `, ובעומס חום כבד ${litresText(wp.heavyL)}. אין תחזית, ולכן מצב החום לא ידוע.`),
        wp.beyondTable ? h('div', { class: 'note' }, 'הטיול ארוך מ-10 שעות, והטבלה הרשמית מסתיימת שם. הכמות שמוצגת היא ל-10 שעות בלבד: תכנן נקודות מילוי או מים נוספים.') : null,
        h('p', { class: 'muted small' }, `המפתח: ליטר לאדם לשעת פעילות, וליטר ורבע בעומס חום כבד, כולל גיבוי. הוא נכתב לטיולי בתי ספר ואין בו מספר נפרד למבוגרים. "כבד" נקבע כאן לפי סף מדד אי-הנוחות שבהגדרות (${settings.thresholds.heat[1]})${heatMax != null ? `, והמדד המרבי החזוי במסלול הוא ${Math.round(heatMax)}` : ''}. המסמך מורה להתאים את הכמות לאופי המסלול ולכושר המשתתפים. `),
        h('p', { class: 'muted small' }, 'מקור: ', ext(WATER_SOURCE.url, WATER_SOURCE.name), '.')));

  // ---------- מה השתנה ----------
  let changeSec: HTMLElement | null = null;
  if (trip.lastCheck && trip.prevCheck) {
    const c = forecastChanges(trip.prevCheck, trip.lastCheck);
    const since = `בין הבדיקה ב-${fmtDayTime(trip.prevCheck.at, tz)} לבדיקה ב-${fmtDayTime(trip.lastCheck.at, tz)}`;
    changeSec = section('מה השתנה בתחזית', c.comparable && c.lines.length > 0,
      !c.comparable ? h('p', {}, `שעת היציאה שונתה ${since}, ולכן אין השוואה.`)
        : c.lines.length ? h('div', {}, h('p', {}, since + ':'), h('ul', {}, ...c.lines.map((l) => h('li', {}, l))))
          : h('p', {}, `אין שינוי משמעותי ${since}.`),
      h('p', { class: 'muted small' }, 'שינוי "משמעותי": רמת סיכון, 3°C, 15 קמ"ש במשבים או 1 מ"מ גשם לשעה.'));
  } else if (trip.lastCheck) {
    changeSec = section('מה השתנה בתחזית', false, h('p', {}, `יש בדיקה אחת בלבד (${fmtDayTime(trip.lastCheck.at, tz)}). אחרי העדכון הבא יוצג כאן מה השתנה.`));
  }

  // ---------- מים, מחסה ומילוט ----------
  const loadPois = async () => {
    if (st.poiBusy) return;
    st.poiBusy = true; st.poiMsg = ''; rerender();
    try {
      if (!navigator.onLine) throw new PoiError('אין חיבור לרשת.');
      trip.pois = await fetchPois(trip.lat, trip.lon, d.dist);
      document.querySelectorAll('.tw-share-box').forEach((el) => (el as any).twRefresh?.());
      await ctx.save();
    } catch (e) {
      st.poiMsg = e instanceof PoiError ? e.message : 'החיפוש נכשל: ' + (e as Error).message;
    }
    st.poiBusy = false; rerender();
  };
  const pois = trip.pois ?? null;
  const poiSec = section('מים, מחסה, נקודות מילוט וקטעים קשים', !!pois && pois.items.length > 0,
    h('div', { class: 'note' }, 'המידע מ-OpenStreetMap ואינו מאומת: מעיין יכול להיות יבש או לא ראוי לשתייה, מחסה יכול להיות הרוס, וכביש אינו מבטיח רכב או קליטה. אל תתכנן את כמות המים על סמך הרשימה.'),
    pois ? (pois.items.length
      ? h('table', { class: 'plain' }, h('tbody', {}, ...pois.items.map((p) => h('tr', {},
        h('td', {}, `ק"מ ${km(p.alongM)}`), h('td', {}, h('b', {}, POI_NAMES[p.kind]), p.name ? ` ${p.name}` : '', p.note ? h('div', { class: 'muted small' }, p.note) : null),
        h('td', { class: 'muted' }, p.offM < 30 ? 'על המסלול' : `${Math.round(p.offM / 10) * 10} מ' מהמסלול`)))))
      : h('p', {}, `לא נמצאו ב-OpenStreetMap נקודות כאלה עד ${pois.radiusM} מ' מהמסלול. זה אינו אומר שאין מים או מחסה, רק שהם לא ממופים.`)) : null,
    pois && !pois.items.some((p) => p.kind === 'hard') ? h('p', { class: 'muted small' }, 'לא נמצאו קטעים שמדורגים ב-OpenStreetMap כקשים. רוב השבילים אינם מדורגים, ולכן זה אינו אומר שהמסלול קל.') : null,
    pois?.truncated ? h('p', { class: 'muted small' }, 'הרשימה קוצרה.') : null,
    st.poiMsg ? h('div', { class: 'err', role: 'alert' }, st.poiMsg + (pois ? ' מוצגת הרשימה הקודמת.' : ' אין רשימה להציג.')) : null,
    h('button', { class: 'block', disabled: st.poiBusy, onclick: () => void loadPois() }, st.poiBusy ? 'מחפש…' : pois ? 'חפש שוב' : 'חפש לאורך המסלול'),
    pois ? h('p', { class: 'muted small' }, `© OpenStreetMap contributors (ODbL), דרך Overpass API. נמשך ${fmtAge(Date.now() - pois.fetchedAt)}.`) : null);

  // ---------- אבק ואיכות אוויר ----------
  const air = trip.air ?? null;
  let airBody: (Node | string | null)[];
  if (!air && !trip.airError) airBody = [h('p', {}, 'עדיין לא נבדק. לחץ "עדכן תחזית".')];
  else if (!air || air.eaqi == null) airBody = [h('div', { class: air ? 'note' : 'err' }, (trip.airError || 'אין נתוני איכות אוויר לשעות הטיול.') + ' לא ידוע מה איכות האוויר.')];
  else {
    const band = eaqiBand(air.eaqi);
    airBody = [
      h('div', { class: `nav-wx lv${band.level}` }, h('b', {}, `מדד איכות האוויר האירופי: ${Math.round(air.eaqi)} (${band.name})`), air.peakAt ? `, שיא ב${fmtDayTime(air.peakAt, tz)}` : '', '.',
        h('div', {}, `PM10 עד ${air.pm10 == null ? '?' : Math.round(air.pm10)} מק"ג/מ"ק, PM2.5 עד ${air.pm25 == null ? '?' : Math.round(air.pm25)}, אבק עד ${air.dust == null ? '?' : Math.round(air.dust)}.`)),
      band.level >= 1 ? h('p', {}, 'באוויר כזה מאמץ ממושך קשה יותר, במיוחד לבעלי מחלות נשימה ולב. שקול לקצר או לדחות.') : null,
      air.coverage < 0.75 ? h('p', { class: 'muted small' }, 'הנתונים מכסים רק חלק משעות הטיול.') : null,
      trip.airError ? h('div', { class: 'err' }, trip.airError + ` מוצגת הבדיקה הקודמת.`) : null,
      h('p', { class: 'muted small' }, `מקור: Open-Meteo Air Quality, מודל CAMS (Copernicus). נמשך ${fmtAge(Date.now() - air.fetchedAt)}. המודל גס ואינו רואה אבק מקומי. מדד: עד 60 תקין, 60–80 גרוע, מעל 80 גרוע מאוד.`),
    ];
  }
  const airSec = section('אבק ואיכות אוויר', !!air && air.eaqi != null && eaqiBand(air.eaqi).level >= 1, ...airBody);

  // ---------- מפולות ----------
  let avSec: HTMLElement | null = null;
  const snowy = !!a && a.points.some((p) => !p.missing && ((p.snow.max ?? 0) > 0 || (p.freezing.min != null && p.ele > 1500 && p.freezing.min < p.ele)));
  if (snowy) {
    const mid = Math.floor(n / 2);
    const svc = avalancheService(trip.lat[mid], trip.lon[mid]);
    avSec = section('שלג ומפולות', true,
      h('div', { class: 'note' }, 'בתחזית יש שלג או קיפאון בגובה המסלול. האפליקציה אינה מעריכה סיכון מפולות.'),
      svc ? h('p', {}, 'תחזית המפולות הרשמית לאזור: ', ext(svc.url, svc.name), '.')
        : h('p', {}, 'לא ידועה לנו תחזית מפולות רשמית לאזור הזה. בדוק מול מדריכים או רשויות מקומיות.'));
  }

  set(box, h('h2', {}, 'תכנון חכם'), light, turn, when, gearSec, waterSec, changeSec, poiSec, airSec, avSec);
}
