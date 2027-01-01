import { aerialButton } from './aerial';
/** מסך הניווט: מפה במסך מלא, מיקום וכיוון, התראת ירידה מהמסלול, הקלטה, ולוח תחתון עם התקדמות ומזג אוויר */
import { clampRouteWidth } from './settings';
import { icon } from './icons';
import { searchButton } from './searchui';
import { radarControl } from './radarui';
import { AREA_NAMES, IMS_LINK, imsView, loadOfficial, TYPE_NAMES, type OfficialState } from './alerts';
import { assess, type Assessment } from './assess';
import { download, fmt, h, km, num, set } from './dom';
import { hm, homeGuide, lightLeft, lightLevel, turnText, validHome, type HomePoint } from './fieldaids';
import { floodLevel } from './flood';
import { parseGpx } from './gpx';
import { nearestOnRoute, updatedEnd, type RouteFix } from './locate';
import { createMap, fetchDemTile, type RouteMap } from './map';
import { addFix, compassName, OffRouteMonitor, OFF_ROUTE_DEFAULTS, recentSpeedKmh, remaining, smoothAngle, trackStats, trackToGpx, type GpsFix, type Track, JumpDetector } from './nav';
import { addSaved, buildWx, fetchPointWx, nearestSaved, renderPointWx, SAVED_WX_KEY, type PointWx, type SavedWx } from './pointwx';
import { ForecastError } from './openmeteo';
import { listMyPoints, shrinkPhoto, type MyPoint } from './mypoints';
import { addTrackPhoto, listTrackPhotos, shouldOfferFinish } from './trackphotos';
import { closePoiCard, openPoiCard } from './poiui';
import { alongRoute, ascDesc, measureStats, walkMinutes } from './measure';
import { fetchGraph, routingBbox, RouterError, type Graph } from './router';
import { densify } from './planner';
import { demSampler } from './terrain';
import { drawProfile, effortLegend, slopeLegend, snowLegend, waysLegend } from './profile';
import { derive, reverseTrip, tripFromGpx, type Derived } from './route';
import { spliceTrip } from './routeedit';
import { areaAt } from './areas';
import { LEVEL_COLORS, MISSING_COLOR, riskSegments } from './segments';
import type { Settings } from './settings';
import { getKv, getTrip, listTracks, putKv, putTrack, putTrip } from './store';
import { fmtAge, fmtDayTime, fmtDuration, fmtTime } from './tz';
import type { Trip } from './types';

export interface NavContext {
  app: HTMLElement;
  settings: Settings;
  saveSettings: (s: Settings) => Promise<unknown>;
  tripId: string | null;
  /** טוען את המסך מחדש (אחרי שינוי במסלול) */
  reload?: () => void;
}

const LAST_POS = 'tw-lastpos';
const dist = (m: number) => (m < 1000 ? `${Math.round(m)} מ׳` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} ק"מ`);

/** הופך הקלטה למסלול רגיל באפליקציה ומחזיר את מזהה הטיול */
export async function trackToTrip(track: Track, settings: Settings): Promise<string> {
  const trip = tripFromGpx(parseGpx(trackToGpx(track), track.name), settings);
  await putTrip(trip);
  return trip.id;
}
export const exportTrack = (track: Track) => download(`${track.name.replace(/[^\w\u0590-\u05ff -]+/g, '_') || 'track'}.gpx`, trackToGpx(track), 'application/gpx+xml');

export async function viewNav(ctx: NavContext): Promise<() => void> {
  const { app, settings } = ctx;
  const trip: Trip | null = ctx.tripId ? (await getTrip(ctx.tripId)) ?? null : null;
  if (ctx.tripId && !trip) {
    set(app, h('div', { class: 'err' }, 'הטיול לא נמצא בטלפון הזה.'), h('a', { class: 'btn', href: '#/trips' }, 'לרשימת המסלולים'));
    return () => {};
  }
  const d: Derived | null = trip ? derive(trip, settings) : null;
  const a: Assessment | null = trip?.forecast && d ? assess(trip.forecast, d.arriveAt, settings.thresholds, trip.tz) : null;
  const tz = trip?.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const save = () => void ctx.saveSettings(settings).catch(() => {});
  // עובי קו המסלול: המחוון נבנה פעם אחת, כדי שגרירה לא תיקטע כשהלוח מתרענן
  const widthOut = h('b', {}, '');
  const showWidth = () => { widthOut.textContent = `${Math.round(clampRouteWidth(settings.nav.routeWidth) * 100)}%`; };
  const widthRange = h('input', { type: 'range', min: '0.4', max: '2', step: '0.1', value: String(clampRouteWidth(settings.nav.routeWidth)), 'aria-label': 'עובי קו המסלול במפה',
    oninput: (e: Event) => { settings.nav.routeWidth = clampRouteWidth(Number((e.target as HTMLInputElement).value)); map?.setRouteWidth(settings.nav.routeWidth); showWidth(); },
    onchange: () => save() }) as HTMLInputElement;
  const widthCtl = h('div', { class: 'range-row' }, h('span', {}, 'עובי קו המסלול ', widthOut), widthRange);
  showWidth();

  let map: RouteMap | null = null;
  let disposed = false;
  const radarCtl = radarControl(() => map, tz, { get: () => settings.radarSource ?? 'auto', set: (v) => { settings.radarSource = v; save(); } }, () => (fix && !suspect ? [fix.lat, fix.lon] : null));
  let watchId: number | null = null;
  let fix: GpsFix | null = null;
  let near: RouteFix | null = null;
  let gpsError = '';
  let follow = true;
  let expanded = false;
  let compass: number | null = null;
  let compassAt = 0;
  let compassOn = false;
  let mapBearing = 0;
  let course: number | null = null;
  let arrived = false;
  let notice = '';
  let wake: any = null;
  let wakeState: 'on' | 'off' | 'unsupported' = 'wakeLock' in navigator ? 'off' : 'unsupported';
  let audio: AudioContext | null = null;
  let wakeBusy = false;
  let wakeNoteDone = (() => { try { return sessionStorage.getItem('tw-wake-note') === '1'; } catch { return false; } })();
  let wakeNoteTimer: number | null = null;
  let watchStartedAt = 0;
  let savedTrack: Track | null = null;
  const fixes: GpsFix[] = [];
  const jumps = new JumpDetector();
  let suspect = false;
  let lastJump: { distM: number; dtS: number; at: number } | null = null;
  /** מיקום שסומן ידנית על המפה: כל עוד הוא פעיל, קריאות ה-GPS אינן מוצגות */
  let manual = false;
  let picking = false;
  /** שם השטח הצבאי (לפי OpenStreetMap) שהמיקום נמצא בו, '' כשאין שם, null כשמחוץ */
  let milNow: string | null = null;
  let milRoute = '';
  const monitor = new OffRouteMonitor({ ...OFF_ROUTE_DEFAULTS, thresholdM: settings.nav.offRouteM });

  // הקלטה שלא נסגרה (האפליקציה נסגרה באמצע): ממשיכים אותה אם היא מהשעות האחרונות, אחרת סוגרים
  let rec: Track | null = null;
  for (const t of await listTracks().catch(() => [] as Track[])) {
    if (t.endedAt != null) continue;
    const last = t.t[t.t.length - 1] ?? t.startedAt;
    if (!rec && Date.now() - last < 6 * 3600000) rec = t;
    else await putTrack({ ...t, endedAt: last }).catch(() => {});
  }
  let recDirty = 0;
  let recSavedAt = Date.now();
  let photoCount = 0;
  // נקודת חזרה (רכב או תחילת הדרך): נשמרת בטלפון בלבד
  const HOME_KEY = 'tw-home';
  let home: HomePoint | null = null;
  try { home = validHome(JSON.parse(localStorage.getItem(HOME_KEY) ?? 'null')); } catch { /* אחסון חסום או פגום */ }
  let homeOn = false;
  const setHome = (hp: HomePoint) => { home = hp; try { localStorage.setItem(HOME_KEY, JSON.stringify(hp)); } catch { /* אחסון חסום */ } };
  /** היעד של "חזור לנקודת ההתחלה": נקודה שסומנה ביד, ואם אין, תחילת המסלול הטעון */
  const homeTarget = (): HomePoint | null => home ?? (trip && trip.lat.length ? { lat: trip.lat[0], lon: trip.lon[0], name: 'תחילת המסלול', at: 0 } : null);
  // הצעה לסיים את ההקלטה בסוף המסלול: מוצגת פעם אחת בכל הקלטה
  let finishOffer = false, finishAsked = false;
  if (rec) photoCount = (await listTrackPhotos(rec.id).catch(() => [])).length;

  // ---------- מבנה המסך ----------
  const mapEl = h('div', { id: 'map', dir: 'ltr' });
  const alertBox = h('div', { class: 'nav-alert hidden', role: 'alert' });
  const noteBox = h('div', { class: 'nav-note hidden', role: 'status' });
  // ---------- אזהרות רשמיות (השירות המטאורולוגי, דרך שירות האזהרות) ----------
  const officialPill = h('button', { class: 'nav-official hidden' }) as HTMLButtonElement;
  const officialBox = h('div', { class: 'nav-measure nav-pointwx hidden', role: 'status' });
  let official: OfficialState | null = null, officialOpen = false, officialTimer: number | null = null;
  function renderOfficial() {
    const st = official;
    const view = st?.cache ? imsView(st.cache.data, Date.now()) : null;
    const n = view?.active.length ?? 0;
    // בלי שירות מחובר אין מה להציג כאן; תקלה או מידע ישן מוצגים במפורש, כדי שהיעדר אזהרה לא ייקרא כ"אין אזהרות"
    const trouble = !!st?.configured && (!view || !!st.error || view.state === 'stale' || view.state === 'never');
    const show = !!st?.configured && (n > 0 || trouble);
    officialPill.classList.toggle('hidden', !show);
    root.classList.toggle('has-official', show);
    officialPill.classList.toggle('warn', n > 0);
    set(officialPill, icon('alert', 16), n > 0 ? (n === 1 ? 'אזהרה רשמית בתוקף' : `${n} אזהרות רשמיות בתוקף`) : 'אזהרות רשמיות: לא נבדק');
    officialBox.classList.toggle('hidden', !officialOpen || !show);
    if (!officialOpen || !show) return;
    set(officialBox,
      h('div', { class: 'panel-head' }, h('b', {}, 'אזהרות רשמיות'), h('button', { class: 'x', 'aria-label': 'סגור', onclick: () => { officialOpen = false; renderOfficial(); } }, icon('close', 20))),
      st!.error ? h('div', { class: 'err', role: 'alert' }, `${st!.error} ${view ? 'מוצג המצב השמור.' : 'אין מצב שמור, וזה אינו אומר שאין אזהרות.'}`) : null,
      view && (view.state === 'stale' || view.state === 'never') ? h('div', { class: 'err', role: 'alert' }, 'המקור לא נקרא לאחרונה. ייתכן שיש אזהרות שאינן מוצגות.') : null,
      ...(view?.active ?? []).map((a) => h('div', { class: 'nav-wx lv2' },
        h('b', {}, `${TYPE_NAMES[a.type] ?? a.type}, ${a.area.split(',').map((x) => AREA_NAMES[x] ?? x).join(', ')}`), h('div', {}, a.item.title), h('div', { class: 'small' }, a.item.text.slice(0, 500)))),
      view && n === 0 ? h('div', {}, view.asOf ? `לא היו אזהרות נכון ל-${fmtTime(view.asOf, tz)}.` : 'אין מידע על אזהרות.') : null,
      h('div', { class: 'muted small' }, view?.asOf ? `נכון ל-${fmtTime(view.asOf, tz)}. ` : '', 'מקור: השירות המטאורולוגי. ', h('a', { href: IMS_LINK, target: '_blank', rel: 'noopener' }, 'לאתר השמ"ט'), '. מוקד רט"ג: *3639.'),
      h('div', { class: 'row', style: 'gap:6px;margin-top:6px' }, h('button', { class: 'small', onclick: () => void refreshOfficial(0) }, 'רענן')));
  }
  async function refreshOfficial(maxAge = 10 * 60000) { official = await loadOfficial(maxAge); renderOfficial(); }
  officialPill.onclick = () => { officialOpen = !officialOpen; renderOfficial(); };
  // ---------- מדידת מרחק מנקודה לנקודה ----------
  type MLeg = { coords: [number, number][]; lengthM: number; kind: 'route' | 'trail' | 'road' | 'air'; asc: number | null; desc: number | null };
  const ON_ROUTE_M = 40, TRAIL_SNAP_M = 150;
  let measure: [number, number][] | null = null; // [lat, lon]; null = כלי המדידה סגור
  let mLegs: MLeg[] = [];
  /** כלי המדידה במצב עריכה: הקו שנמדד יחליף את המשך המסלול */
  let editing = false;
  let editBackup = false;
  if (trip) void getKv<Trip | null>(`tripbackup:${trip.id}`).then((b) => { if (b) { editBackup = true; render(); } }).catch(() => {});
  const EDIT_ON_ROUTE_M = 80;
  let mMode: 'walk' | 'air' = 'walk';
  let mBusy = false, mMsg = '', mGen = 0;
  let mGraph: Graph | null = null;
  let mRoadsOnly = false;
  const measureBox = h('div', { class: 'nav-measure hidden', role: 'status' });
  // ---- מזג אוויר בנקודה: המיקום שלי או נקודה שנבחרה במפה ----
  let wxOpen = false, wxBusy = false, wxErr = '', wxGen = 0;
  let wx: PointWx | null = null, wxLabel = '';
  const wxBox = h('div', { class: 'nav-measure nav-pointwx hidden', role: 'status' });
  const wxBtn = h('button', { class: 'fab', 'aria-label': 'מזג אוויר בנקודה', onclick: () => { if (wxOpen) closeWx(); else openWx(); } }, icon('weather', 26));
  function openWx() {
    if (measure) closeMeasure();
    wxOpen = true; picking = false; expanded = false; wx = null; wxErr = '';
    render();
    if (fix && !suspect) void loadWx(fix.lat, fix.lon, 'המיקום שלי'); else renderWx();
  }
  function closeWx() { wxOpen = false; wxGen++; wxBusy = false; wx = null; map?.showPlace(null); render(); }
  let wxSaved: SavedWx[] = [];
  let wxKey: unknown[] | null = null;
  void getKv<SavedWx[]>(SAVED_WX_KEY).then((l) => { if (Array.isArray(l)) { wxSaved = l; if (wxOpen) renderWx(); } }).catch(() => {});
  function showSaved(sv: SavedWx, reason: string, offM: number) {
    wxGen++; wxBusy = false; wxErr = ''; wxLabel = sv.label || 'נקודה שמורה';
    wx = buildWx(sv, settings.thresholds, Date.now(), { reason, offM });
    renderWx();
  }
  async function loadWx(lat: number, lon: number, label: string) {
    const gen = ++wxGen;
    wxBusy = true; wxErr = ''; wxLabel = label; renderWx();
    if (label !== 'המיקום שלי') { follow = false; map?.showPlace({ lat, lon, name: 'תחזית כאן' }); renderFabs(); } else map?.showPlace(null);
    try {
      const ele = await sampleEle(lat, lon).catch(() => null);
      const r = await fetchPointWx(lat, lon, ele, settings, Date.now(), undefined, label);
      // נשמר לשימוש בלי רשת, גם אם בינתיים נבחרה נקודה אחרת
      wxSaved = addSaved(wxSaved, r.save);
      void putKv(SAVED_WX_KEY, wxSaved).catch(() => {});
      if (gen !== wxGen) return;
      wx = r.wx;
    } catch (e) {
      if (gen !== wxGen) return;
      const msg = e instanceof ForecastError ? e.message : 'משיכת התחזית נכשלה: ' + (e as Error).message;
      const hit = nearestSaved(wxSaved, lat, lon);
      if (hit) return showSaved(hit.item, navigator.onLine ? 'משיכת התחזית נכשלה.' : 'אין רשת.', hit.offM);
      wx = null;
      wxErr = msg + (wxSaved.length ? ' אין תחזית שמורה בקרבת הנקודה הזו (עד 5 ק"מ).' : ' אין תחזיות שמורות בטלפון.') + ' אין תחזית להציג, וזה אינו אומר שמזג האוויר טוב.';
    }
    wxBusy = false; renderWx();
  }
  function renderWx() {
    wxBtn.classList.toggle('on', wxOpen);
    if (!wxOpen) { wxBox.classList.add('hidden'); wxKey = null; return; }
    wxBox.classList.remove('hidden');
    // לא מציירים מחדש כשדבר לא השתנה: ציור מחדש בכל עדכון GPS היה מאפס את הגלילה לצדדים ואת מצב ההשוואה
    const key = [wx, wxBusy, wxErr, wxLabel, !!(fix && !suspect), wxSaved, navigator.onLine];
    if (wxKey && key.every((x, i) => x === wxKey![i])) return;
    wxKey = key;
    set(wxBox,
      h('div', { class: 'panel-head' }, h('b', {}, 'מזג אוויר בנקודה'), h('button', { class: 'x', 'aria-label': 'סגור', onclick: () => closeWx() }, icon('close', 20))),
      radarCtl.el,
      h('div', { class: 'muted small' }, 'גע במפה כדי לבחור נקודה אחרת.'),
      wxBusy ? h('div', { class: 'muted' }, `מושך תחזית (${wxLabel})…`) : null,
      wxErr ? h('div', { class: 'err', role: 'alert' }, wxErr) : null,
      !wxBusy && wx ? renderPointWx(wx, wxLabel) : null,
      !wxBusy && !wx && !wxErr ? h('div', {}, 'אין עדיין מיקום GPS. גע במפה בנקודה שרוצים לבדוק.') : null,
      !wxBusy && wxSaved.length && (wxErr || wx?.saved || !navigator.onLine) ? h('div', { class: 'sub', style: 'margin-top:6px' }, h('b', {}, 'תחזיות שמורות בטלפון: '),
        h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap;margin-top:4px' }, ...wxSaved.map((sv) => h('button', { class: 'small', onclick: () => { follow = false; map?.showPlace({ lat: sv.lat, lon: sv.lon, name: 'תחזית שמורה' }); renderFabs(); showSaved(sv, 'נבחרה תחזית שמורה.', 0); } },
          `${sv.label === 'המיקום שלי' ? 'מיקום' : 'נקודה'} ${sv.lat.toFixed(3)}, ${sv.lon.toFixed(3)} · ${fmtAge(Date.now() - sv.forecast.fetchedAt)}`)))) : null,
      h('div', { class: 'row', style: 'gap:6px;margin-top:6px;flex-wrap:wrap' },
        fix && !suspect ? h('button', { class: 'small', disabled: wxBusy, onclick: () => void loadWx(fix!.lat, fix!.lon, 'המיקום שלי') }, 'במיקום שלי') : null,
        wx ? h('button', { class: 'small', disabled: wxBusy, onclick: () => void loadWx(wx!.lat, wx!.lon, wxLabel) }, 'רענן') : null));
  }
  const sampleEle = demSampler(fetchDemTile, 12);
  const measureBtn = h('button', { class: 'fab', 'aria-label': 'מדידת מרחק על המפה', onclick: () => { if (measure) closeMeasure(); else openMeasure(); } }, icon('ruler', 26));
  function drawMeasure() {
    const line = mLegs.flatMap((l) => l.coords);
    map?.setDraft(line, (measure ?? []).map(([la, lo]) => [lo, la] as [number, number]));
  }
  function resetMeasure() { mLegs = []; mBusy = false; mMsg = ''; mGen++; }
  function openMeasure() { if (wxOpen) { wxOpen = false; wxGen++; wx = null; map?.showPlace(null); } measure = []; resetMeasure(); picking = false; follow = false; expanded = false; drawMeasure(); render(); }
  function closeMeasure() { measure = null; editing = false; resetMeasure(); map?.setDraft([], []); render(); }
  /**
   * גרף דרכים שמכסה את שתי הנקודות; מוריד חדש רק כשצריך.
   * נקודות קרובות: כל השבילים והכבישים. נקודות רחוקות: כבישים בלבד, כי כל השבילים בשטח גדול הם יותר מדי לבקשה אחת.
   */
  async function measureGraph(points: { lat: number; lon: number }[]): Promise<Graph> {
    if (mGraph && points.every((p) => mGraph!.contains(p.lat, p.lon, 0.004))) {
      // גרף של כבישים בלבד אינו מתאים לנקודות קרובות, ששם רוצים גם שבילים
      if (!mRoadsOnly || !routingBbox(points)) return mGraph;
    }
    if (!navigator.onLine) throw new RouterError('אין רשת למדידה לאורך דרכים. עבור לקו אווירי.');
    const near = routingBbox(points);
    const box = near ?? routingBbox(points, 3000, 6000);
    if (!box) throw new RouterError('הנקודות רחוקות מדי (מעל כ-70 ק"מ). הוסף נקודת ביניים, או עבור לקו אווירי.');
    mGraph = await fetchGraph(box, fetch, near ? 'all' : 'roads');
    mRoadsOnly = !near;
    return mGraph;
  }
  /** עלייה וירידה לקטע שאינו על המסלול הטעון: דוגמים גבהים לאורכו מנתוני הגובה של המפה */
  function sampleLeg(leg: MLeg) {
    const pts = densify(leg.coords, 40);
    const step = Math.max(1, Math.ceil(pts.length / 150));
    const pick = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
    Promise.all(pick.map(([lo, la]) => sampleEle(la, lo).catch(() => null))).then((es) => {
      const r = ascDesc(es);
      if (r && mLegs.includes(leg)) { leg.asc = r.asc; leg.desc = r.desc; renderMeasure(); }
    }).catch(() => {});
  }
  async function addMeasure(lat: number, lon: number) {
    if (!measure || mBusy) return;
    const prev = measure[measure.length - 1] as [number, number] | undefined;
    mMsg = '';
    if (!prev && editing && trip && d) {
      // עריכה מתחילה תמיד על המסלול עצמו: משם והלאה הוא יוחלף
      const a0 = nearestOnRoute(trip.lat, trip.lon, d.dist, lat, lon);
      if (!a0 || a0.offM > EDIT_ON_ROUTE_M) { mMsg = 'גע על המסלול עצמו, בנקודה שממנה הוא ישתנה.'; return renderMeasure(); }
      measure.push([a0.lat, a0.lon]); drawMeasure(); return renderMeasure();
    }
    if (!prev) { measure.push([lat, lon]); drawMeasure(); return renderMeasure(); }
    let leg: MLeg | null = null;
    let from = prev, to: [number, number] = [lat, lon];
    if (mMode === 'air') {
      leg = { coords: [[prev[1], prev[0]], [lon, lat]], lengthM: measureStats([prev, to]).totalM, kind: 'air', asc: null, desc: null };
    } else {
      // 1. שתי הנקודות על המסלול הטעון: מודדים לאורכו, גם בלי רשת
      if (trip && d) {
        const a = nearestOnRoute(trip.lat, trip.lon, d.dist, prev[0], prev[1]), b = nearestOnRoute(trip.lat, trip.lon, d.dist, lat, lon);
        if (a && b && a.offM <= ON_ROUTE_M && b.offM <= ON_ROUTE_M) {
          const r = alongRoute(trip.lat, trip.lon, d.dist, a, b);
          const fwd = a.alongM <= b.alongM;
          const ad = d.hasEle && r.iLo >= 0 ? ascDesc(d.ele.slice(r.iLo, r.iHi + 1)) : d.hasEle ? { asc: 0, desc: 0 } : null;
          leg = { coords: r.coords, lengthM: r.lengthM, kind: 'route', asc: ad ? (fwd ? ad.asc : ad.desc) : null, desc: ad ? (fwd ? ad.desc : ad.asc) : null };
          from = [a.lat, a.lon]; to = [b.lat, b.lon];
        }
      }
      // 2. אחרת: לאורך שבילים ודרכים מ-OpenStreetMap
      if (!leg) {
        const gen = mGen, mine = measure;
        mBusy = true; mMsg = 'מחפש דרכים…'; renderMeasure();
        try {
          const g = await measureGraph([{ lat: prev[0], lon: prev[1] }, { lat, lon }]);
          if (gen !== mGen || measure !== mine) return;
          const sf = g.snap(prev[0], prev[1], TRAIL_SNAP_M), st = g.snap(lat, lon, TRAIL_SNAP_M);
          const r = sf && st ? g.route(sf, st) : null;
          if (!sf || !st) mMsg = `אין ${mRoadsOnly ? 'כביש' : 'שביל או כביש'} עד ${TRAIL_SNAP_M} מ' מ${sf ? 'הנקודה הזו' : 'הנקודה הקודמת'}. ${mRoadsOnly ? 'במרחק כזה נמדדים כבישים בלבד: גע על כביש.' : 'גע על הדרך עצמה, או עבור לקו אווירי.'}`;
          else if (!r) mMsg = 'אין חיבור בדרכים בין הנקודות. נסה נקודה קרובה יותר, או קו אווירי.';
          else { leg = { coords: r.coords, lengthM: r.lengthM, kind: mRoadsOnly ? 'road' : 'trail', asc: null, desc: null }; from = [sf.lat, sf.lon]; to = [st.lat, st.lon]; mMsg = ''; }
        } catch (e) {
          if (gen !== mGen) return;
          mMsg = e instanceof RouterError ? shortRouterMsg(e.message) : 'חיפוש הדרכים נכשל. נסה שוב, או עבור לקו אווירי.';
        }
        mBusy = false;
        if (!leg) return renderMeasure();
      }
    }
    // הנקודות מוצגות במקום שבו המדידה מתחילה ונגמרת בפועל (על השביל), לא במקום המדויק של האצבע
    if (mLegs.length === 0) measure[0] = from;
    measure.push(to); mLegs.push(leg);
    if (leg.kind !== 'route') sampleLeg(leg);
    drawMeasure(); renderMeasure();
  }
  /** הודעות שרת השבילים בנוסח קצר לחלונית המדידה; מסך תכנון המסלול מציג את הנוסח המלא */
  function shortRouterMsg(m: string): string {
    if (/עמוס או לא עונה/.test(m)) return 'שרת השבילים לא עונה כרגע (תקלה זמנית). נסה שוב בעוד דקה, או עבור לקו אווירי.';
    if (/לא סיים את השאילתה/.test(m)) return m;
    if (/אין חיבור לשרת/.test(m)) return 'אין חיבור לשרת השבילים. נסה שוב, או עבור לקו אווירי.';
    if (/לא סיים את השאילתה/.test(m)) return 'שרת השבילים לא סיים בזמן. נסה נקודות קרובות יותר.';
    const http = /HTTP (\d+)/.exec(m);
    if (http) return `שרת השבילים החזיר שגיאה (${http[1]}). נסה שוב, או עבור לקו אווירי.`;
    if (/Overpass/.test(m)) return 'תשובה לא תקינה משרת השבילים. נסה שוב, או עבור לקו אווירי.';
    return m;
  }
  function openEdit() {
    if (!trip || !d) return;
    openMeasure(); editing = true; mMode = 'walk';
    // אם עומדים על המסלול, העריכה מתחילה מהמיקום הנוכחי
    if (fix && !suspect && near && near.offM <= EDIT_ON_ROUTE_M) measure = [[near.lat, near.lon]];
    drawMeasure(); render();
  }
  async function saveEdit() {
    if (!trip || !d || !measure || !mLegs.length || mBusy) return;
    const a0 = nearestOnRoute(trip.lat, trip.lon, d.dist, measure[0][0], measure[0][1]);
    if (!a0) return;
    const line = densify(mLegs.flatMap((l) => l.coords), 50);
    const newM = mLegs.reduce((s, l) => s + l.lengthM, 0);
    if (!confirm(`המסלול מק"מ ${km(a0.alongM)} והלאה (${dist(d.totalM - a0.alongM)}) יוחלף בקו שציירת (${dist(newM)}). התחזית להמשך תימחק. להמשיך?`)) return;
    mBusy = true; mMsg = 'שומר…'; renderMeasure();
    try {
      const eles = await Promise.all(line.map(([lo, la]) => sampleEle(la, lo).catch(() => null)));
      const next = spliceTrip(trip, a0.alongM, line.map(([lo, la], i) => ({ lat: la, lon: lo, ele: eles[i] ?? NaN })));
      if (!next) throw new Error('empty');
      await putKv(`tripbackup:${trip.id}`, trip);
      if (rec && recDirty) flushRec();
      await putTrip(next);
      if (ctx.reload) ctx.reload(); else location.reload();
    } catch {
      mBusy = false; mMsg = 'השמירה נכשלה. המסלול לא שונה.'; renderMeasure();
    }
  }
  async function restoreEdit() {
    if (!trip) return;
    const old = await getKv<Trip>(`tripbackup:${trip.id}`).catch(() => null);
    if (!old || !confirm('לשחזר את המסלול כפי שהיה לפני העריכה האחרונה?')) return;
    if (rec && recDirty) flushRec();
    await putTrip(old);
    await putKv(`tripbackup:${trip.id}`, null);
    if (ctx.reload) ctx.reload(); else location.reload();
  }
  function renderMeasure() {
    measureBtn.classList.toggle('on', !!measure);
    if (!measure) { measureBox.classList.add('hidden'); return; }
    measureBox.classList.remove('hidden');
    const n = measure.length;
    const total = mLegs.reduce((a, l) => a + l.lengthM, 0);
    const lines: (Node | string | null)[] = [];
    const modeBtn = (m: 'walk' | 'air', label: string) => h('button', { class: mMode === m ? 'on' : '', 'aria-pressed': String(mMode === m), onclick: () => { mMode = m; mMsg = ''; renderMeasure(); } }, label);
    lines.push(h('div', { class: 'panel-head' }, h('b', {}, editing ? 'עריכת המשך המסלול' : 'מדידת מרחק'), h('button', { class: 'x', 'aria-label': 'סגור', onclick: () => closeMeasure() }, icon('close', 20))));
    lines.push(h('div', { class: 'seg', role: 'group', 'aria-label': 'אופן המדידה' }, modeBtn('walk', 'שבילים וכבישים'), modeBtn('air', 'קו אווירי')));
    if (n === 0) lines.push(h('div', { class: 'muted' }, editing ? 'גע על המסלול בנקודה שממנה הוא ישתנה.' : 'גע במפה בנקודה הראשונה.'));
    else if (n === 1 && !mBusy) lines.push(h('div', { class: 'muted' }, editing ? 'המסלול ישתנה מהנקודה המסומנת. גע במפה בנקודה שאליה הוא ימשיך.' : 'גע במפה בנקודה הבאה.'));
    if (mLegs.length) {
      const kinds = new Set(mLegs.map((l) => l.kind));
      const names = { route: 'לאורך המסלול הטעון', trail: 'לאורך שבילים וכבישים מ-OpenStreetMap (לא מאומת)', road: 'לאורך כבישים בלבד, כי הנקודות רחוקות (OpenStreetMap, לא מאומת)', air: 'קו אווירי' };
      const chips: [string, string][] = [];
      let paceNote = '';
      const known = mLegs.every((l) => l.asc != null && l.desc != null);
      if (known) {
        const asc = mLegs.reduce((a, l) => a + l.asc!, 0), desc = mLegs.reduce((a, l) => a + l.desc!, 0);
        chips.push(['עלייה', `${Math.round(asc)} מ׳`], ['ירידה', `${Math.round(desc)} מ׳`]);
        if (!kinds.has('air') && !kinds.has('road')) { const m = walkMinutes(total, asc); chips.push(['הליכה', m < 60 ? `כ-${m} דק׳` : `כ-${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} שע׳`]); paceNote = ' · זמן לפי 4 קמ"ש ועוד שעה לכל 600 מ׳ עלייה'; }
      }
      const st = measureStats(measure);
      if (!(kinds.size === 1 && kinds.has('air') && mLegs.length === 1)) chips.push(['קו אווירי', dist(st.directM)]);
      else chips.push(['כיוון', `${compassName(st.lastBearing!)} ${Math.round(st.lastBearing!)}°`]);
      if (mLegs.length > 1) chips.push(['קטע אחרון', dist(mLegs[mLegs.length - 1].lengthM)]);
      lines.push(h('div', { class: 'big' }, dist(total), mLegs.length > 1 ? h('span', { class: 'muted small' }, ` ${mLegs.length} קטעים`) : null));
      lines.push(h('div', { class: 'mchips' }, ...chips.map(([k, v]) => h('span', {}, h('i', {}, k), v))));
      if (!mMsg || mBusy) lines.push(h('div', { class: 'muted small' }, [...kinds].map((k) => names[k]).join(' + ') + paceNote));
    }
    if (mMsg) lines.push(h('div', { class: 'sub' + (mBusy ? ' muted' : ' warn') }, mMsg));
    if (editing && mLegs.length) lines.push(h('button', { class: 'primary block', style: 'margin-top:8px', disabled: mBusy, onclick: () => void saveEdit() }, 'שמור: החלף את המשך המסלול'));
    set(measureBox, ...lines,
      fix && !suspect || n ? h('div', { class: 'row', style: 'gap:6px;margin-top:8px;flex-wrap:wrap' },
        fix && !suspect ? h('button', { class: 'small', disabled: mBusy, onclick: () => void addMeasure(fix!.lat, fix!.lon) }, icon('locate', 18), n ? 'עד המיקום שלי' : 'מהמיקום שלי') : null,
        n ? h('button', { class: 'small', disabled: mBusy, 'aria-label': 'בטל נקודה', onclick: () => { measure!.pop(); if (mLegs.length > measure!.length - 1) mLegs.pop(); mMsg = ''; drawMeasure(); renderMeasure(); } }, icon('undo', 18), 'בטל') : null,
        n ? h('button', { class: 'small', onclick: () => { measure = []; resetMeasure(); drawMeasure(); renderMeasure(); } }, 'נקה') : null) : null);
  }
  const summary = h('div', { class: 'nav-summary' });
  const details = h('div', { class: 'nav-details hidden' });
  const canvas = h('canvas', { class: 'profile', role: 'img', 'aria-label': 'פרופיל גובה עם המיקום הנוכחי' });
  const handle = h('button', { class: 'nav-handle', 'aria-label': 'הרחב או כווץ את לוח הנתונים', 'aria-expanded': 'false', onclick: () => toggleSheet() }, h('span', {}));
  const followBtn = h('button', { class: 'fab', 'aria-label': 'המיקום שלי', onclick: () => onFollow() }, icon('locate', 26));
  const needle = h('span', { class: 'needle' }, h('i', {}), 'N');
  const compassBtn = h('button', { class: 'fab compass', 'aria-label': 'כיוון המפה', onclick: () => onCompass() }, needle);
  const recBtn = h('button', { class: 'fab rec', 'aria-label': 'הקלטת מסלול', onclick: () => onRecord() }, icon('record', 26));
  // צילום בזמן הקלטה: המצלמה של הטלפון נפתחת דרך שדה קובץ, והתמונה נשמרת מוקטנת עם המיקום הנוכחי
  const photoInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'hidden', 'aria-hidden': 'true', tabindex: '-1', onchange: () => void onPhoto() }) as HTMLInputElement;
  const photoBtn = h('button', { class: 'fab hidden', 'aria-label': 'צלם תמונה למסלול', onclick: () => photoInput.click() }, icon('camera', 26));
  const finishBox = h('div', { class: 'nav-finish hidden', role: 'alert' });
  const homeBox = h('div', { class: 'nav-home hidden', role: 'status' });
  let view3d = false;
  const btn3d = h('button', { class: 'fab d3', 'aria-label': 'תצוגת תלת־ממד', 'aria-pressed': 'false', onclick: () => {
    if (!map) return;
    if (!view3d && !map.set3d(true)) { say('אין במפה נתוני גובה לאזור הזה כרגע, ולכן אין תצוגת תלת־ממד.'); return; }
    if (view3d) map.set3d(false);
    view3d = !view3d;
    btn3d.classList.toggle('on', view3d); btn3d.setAttribute('aria-pressed', String(view3d));
    if (view3d) say('תלת־ממד: שתי אצבעות למעלה ולמטה משנות את זווית המבט. הגבהים מודגשים פי 1.5.');
  } }, '3D');
  const fitBtn = trip ? h('button', { class: 'fab', 'aria-label': 'הצג את כל המסלול', onclick: () => { follow = false; settings.nav.headingUp = false; map?.setBearing(0); map?.fitRoute(); renderFabs(); } }, icon('fit', 26)) : null;
  const root = h('div', { class: 'nav' },
    mapEl,
    h('div', { class: 'nav-top' },
      h('a', { class: 'btn icon', href: trip ? `#/trip/${trip.id}` : '#/trips', 'aria-label': trip ? 'חזרה לפרטי הטיול' : 'מסלולים ותפריט' }, trip ? icon('back') : icon('menu')),
      h('div', { class: 'nav-title' }, trip ? trip.name : 'TrekWeather'),
      searchButton(() => map?.center() ?? null, (t) => { follow = false; renderFabs(); map?.showPlace(t); }),
      trip ? null : h('a', { class: 'btn icon', href: '#/settings', 'aria-label': 'הגדרות' }, icon('settings'))),
    alertBox, noteBox, officialPill, officialBox, measureBox, wxBox, finishBox, homeBox, photoInput,
    h('div', { class: 'nav-fabs' }, wxBtn, measureBtn, followBtn, compassBtn, btn3d, fitBtn, photoBtn, recBtn),
    h('div', { class: 'nav-sheet' }, handle, summary, details),
  );
  document.documentElement.classList.add('navmode');
  set(app, root);

  // ---------- צליל ורטט ----------
  // iOS מאפשר להפעיל צליל רק מתוך מגע של המשתמש (click/touchend), ומשהה אותו אחרי מעבר לרקע:
  // בכל מגע יוצרים את ההקשר אם חסר, ומחדשים אותו אם אינו פעיל
  const unlockAudio = () => {
    if (!settings.nav.sound) return;
    try {
      if (!audio) {
        const AC = (window as any).AudioContext ?? (window as any).webkitAudioContext;
        if (AC) audio = new AC();
      }
      if (audio && audio.state !== 'running') void audio.resume().catch(() => {});
    } catch { /* אין צליל בדפדפן הזה */ }
  };
  for (const ev of ['click', 'touchend', 'pointerup']) root.addEventListener(ev, unlockAudio, { passive: true });
  function beep(times: number, hz: number) {
    try { navigator.vibrate?.(times > 1 ? [300, 150, 300, 150, 300] : 200); } catch { /* אין רטט */ }
    if (!audio || !settings.nav.sound) return;
    if (audio.state !== 'running') void audio.resume().catch(() => {});
    for (let i = 0; i < times; i++) {
      const o = audio.createOscillator(), g = audio.createGain();
      const t0 = audio.currentTime + i * 0.35;
      o.frequency.value = hz;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.5, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.25);
      o.connect(g).connect(audio.destination);
      o.start(t0);
      o.stop(t0 + 0.3);
    }
  }

  // ---------- מסך דלוק ----------
  async function acquireWake() {
    if (wakeState === 'unsupported' || !settings.nav.keepAwake || document.visibilityState !== 'visible' || watchId == null) return;
    if (wakeBusy) return;
    wakeBusy = true;
    try {
      const w = await (navigator as any).wakeLock.request('screen');
      if (disposed || watchId == null) { try { w.release?.(); } catch { /* כבר שוחרר */ } return; }
      releaseWake();
      wake = w;
      wakeState = 'on';
      w.addEventListener?.('release', () => { if (wake === w) { wakeState = 'off'; render(); } });
    } catch {
      wakeState = 'off';
    } finally {
      wakeBusy = false;
    }
    render();
  }
  const releaseWake = () => { try { wake?.release?.(); } catch { /* כבר שוחרר */ } wake = null; };
  const onVisible = () => {
    if (document.visibilityState === 'visible') { restartWatch(); void acquireWake(); render(); }
    else if (rec && recDirty) flushRec();
  };
  const onPageHide = () => { if (rec && recDirty) flushRec(); };
  document.addEventListener('visibilitychange', onVisible);
  void refreshOfficial();
  officialTimer = window.setInterval(() => { if (!document.hidden) void refreshOfficial(); }, 10 * 60000);
  window.addEventListener('pagehide', onPageHide);

  // ---------- מצפן ----------
  const onOrient = (e: any) => {
    let hdg: number | null = null;
    if (typeof e.webkitCompassHeading === 'number' && e.webkitCompassHeading >= 0) hdg = e.webkitCompassHeading;
    else if (e.absolute === true && typeof e.alpha === 'number') hdg = 360 - e.alpha;
    if (hdg == null) return;
    hdg = (hdg + (screen.orientation?.angle ?? 0) + 360) % 360;
    compass = smoothAngle(compass, hdg, 0.25);
    const now = Date.now();
    if (now - compassAt > 150) { compassAt = now; applyHeading(); }
  };
  async function enableCompass(): Promise<boolean> {
    if (compassOn) return true;
    const DOE = (window as any).DeviceOrientationEvent;
    if (!DOE) return false;
    try {
      if (typeof DOE.requestPermission === 'function' && (await DOE.requestPermission()) !== 'granted') return false;
    } catch {
      return false;
    }
    window.addEventListener('deviceorientationabsolute', onOrient as EventListener);
    window.addEventListener('deviceorientation', onOrient as EventListener);
    compassOn = true;
    return true;
  }
  // המצפן מופעל במגע הראשון במסך, ולא רק בלחיצה על N: באייפון בקשת ההרשאה לחיישני התנועה חייבת לבוא מתוך מגע.
  // כך החץ שעל הנקודה הכחולה מסתובב עם הטלפון גם בעמידה במקום.
  let compassAsked = false;
  const firstTapCompass = () => {
    if (compassAsked || compassOn) return;
    compassAsked = true;
    void enableCompass().then((ok) => { if (ok && !disposed) applyHeading(); });
  };
  root.addEventListener('click', firstTapCompass);
  /** כיוון: מצפן אם התקבלה ממנו קריאה בשניות האחרונות, אחרת כיוון התנועה מה-GPS */
  const heading = () => (compass != null && Date.now() - compassAt < 3000 ? compass : course);
  function applyHeading() {
    const hd = heading();
    map?.setHeading(hd);
    if (homeOn) renderHome();
    if (settings.nav.headingUp && follow && hd != null) map?.setBearing(hd);
  }

  // ---------- GPS ----------
  function stopGps() {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    releaseWake();
  }
  const openWatch = () => { watchStartedAt = Date.now(); return navigator.geolocation.watchPosition(onPosition, (err) => {
    gpsError = err.code === 1 ? 'אין הרשאת מיקום. אשר לאפליקציה גישה למיקום בהגדרות הטלפון ולחץ שוב על כפתור המיקום.'
      : err.code === 3 ? 'לא התקבל מיקום בזמן. נסה במקום פתוח לשמיים.' : 'המיקום אינו זמין כרגע.';
    if (err.code === 1) stopGps();
    render();
  }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 30000 }); };
  /** אחרי חזרה מרקע iOS עלול להפסיק לשלוח מיקום למעקב הישן: סוגרים ופותחים אותו מחדש */
  function restartWatch() {
    if (watchId == null || disposed || !('geolocation' in navigator)) return;
    try { navigator.geolocation.clearWatch(watchId); } catch { /* כבר נסגר */ }
    watchId = openWatch();
  }
  function startGps() {
    gpsError = '';
    if (!('geolocation' in navigator)) {
      gpsError = 'הדפדפן הזה אינו תומך במיקום.';
      return render();
    }
    if (watchId != null) return;
    watchId = openWatch();
    if (!settings.nav.autoGps) { settings.nav.autoGps = true; save(); }
    void acquireWake();
    render();
  }
  function onPosition(pos: GeolocationPosition) {
    if (disposed) return;
    const c = pos.coords;
    const raw: GpsFix = { lat: c.latitude, lon: c.longitude, accuracyM: c.accuracy, ele: c.altitude != null && Number.isFinite(c.altitude) ? c.altitude : null, at: pos.timestamp || Date.now() };
    gpsError = '';
    const jr = jumps.update(raw);
    suspect = jr.suspect;
    if (jr.jump) { lastJump = { ...jr.jump, at: Date.now() }; beep(2, 300); }
    // מיקום ידני פעיל: ה-GPS אינו מוצג. מיקום חשוד: הנקודה הכחולה נשארת במקום האחרון שנחשב אמין
    if (manual || (suspect && fix)) return render();
    fix = raw;
    checkMilitary();
    fixes.push(fix);
    if (fixes.length > 40) fixes.shift();
    if (c.heading != null && Number.isFinite(c.heading) && (c.speed ?? 0) > 0.7) course = smoothAngle(course, c.heading, 0.5);
    try { localStorage.setItem(LAST_POS, `${fix.lat.toFixed(4)},${fix.lon.toFixed(4)}`); } catch { /* אחסון חסום */ }

    if (trip && d) {
      near = nearestOnRoute(trip.lat, trip.lon, d.dist, fix.lat, fix.lon, near?.alongM);
      if (near && !suspect) {
        const ev = monitor.update(near.offM, fix.accuracyM, fix.at);
        if (ev === 'left' || ev === 'still-off') beep(3, 880);
        else if (ev === 'returned') beep(1, 520);
        if (!arrived && d.totalM - near.alongM < 30 && near.offM < 50 && fix.accuracyM <= 60) {
          arrived = true;
          notice = 'הגעת לסוף המסלול.';
          beep(1, 660);
        }
        if (rec && !finishAsked && shouldOfferFinish(d.totalM, near.alongM, near.offM, fix.accuracyM, trackStats(rec).distanceM)) {
          finishAsked = true; finishOffer = true; notice = '';
        }
      }
    }
    if (rec && !suspect && addFix(rec, fix)) {
      recDirty++;
      map?.setTrack(rec.lat, rec.lon);
      if (recDirty >= 5 || Date.now() - recSavedAt > 30000) flushRec();
    }
    map?.setPosition({ lat: fix.lat, lon: fix.lon, accuracyM: fix.accuracyM, onRoute: near && near.offM > 15 ? { lat: near.lat, lon: near.lon } : null }, follow);
    applyHeading();
    render();
  }
  function checkMilitary() {
    if (!fix || !map) return;
    const hit = areaAt(fix.lat, fix.lon, map.militaryAreas());
    if (hit != null && milNow == null) beep(2, 440);
    milNow = hit;
  }
  function onMapClick(lat: number, lon: number) {
    if (measure) return void addMeasure(lat, lon);
    if (wxOpen) return void loadWx(lat, lon, 'נקודה שנבחרה במפה');
    if (!picking) return;
    picking = false;
    manual = true;
    suspect = false;
    fix = { lat, lon, accuracyM: 0, ele: null, at: Date.now() };
    near = trip && d ? nearestOnRoute(trip.lat, trip.lon, d.dist, lat, lon) : null;
    follow = false;
    map?.setPosition({ lat, lon, accuracyM: 0, onRoute: near && near.offM > 15 ? { lat: near.lat, lon: near.lon } : null }, false);
    checkMilitary();
    render();
  }
  async function onPhoto() {
    const file = photoInput.files?.[0];
    photoInput.value = '';
    if (!file || !rec) return;
    // המיקום: הקריאה האחרונה מה-GPS, ואם אין, הנקודה האחרונה שהוקלטה
    const n = rec.lat.length;
    const at = fix ? { lat: fix.lat, lon: fix.lon } : n ? { lat: rec.lat[n - 1], lon: rec.lon[n - 1] } : null;
    if (!at) { say('אין עדיין מיקום, ולכן התמונה לא נשמרה. נסה שוב כשתופיע הנקודה הכחולה.'); return; }
    try {
      const list = await addTrackPhoto(rec.id, await shrinkPhoto(file), at.lat, at.lon, Date.now());
      photoCount = list.length;
      say(`התמונה נשמרה במסלול (${photoCount}). היא תופיע בסיכום הטיול.`);
    } catch (e) {
      say('התמונה לא נשמרה: ' + ((e as Error).message || 'שגיאה') );
    }
  }
  function say(text: string) { notice = text; render(); setTimeout(() => { if (notice === text) { notice = ''; render(); } }, 8000); }
  async function onBacktrack() {
    if (!rec || rec.lat.length < 2) return;
    flushRec();
    const id = await trackToTrip({ ...rec, name: `חזרה: ${rec.name}` }, settings);
    const t = await getTrip(id);
    if (t) await putTrip(reverseTrip(t));
    location.hash = `#/nav/${id}`;
  }
  function flushRec() {
    if (!rec) return;
    recDirty = 0;
    recSavedAt = Date.now();
    void putTrack(rec).catch(() => { notice = 'שמירת ההקלטה בטלפון נכשלה (ייתכן שאין מקום פנוי).'; render(); });
  }

  // ---------- כפתורים ----------
  function onFollow() {
    if (watchId == null) return startGps();
    follow = true;
    if (fix) map?.setPosition({ lat: fix.lat, lon: fix.lon, accuracyM: fix.accuracyM, onRoute: near && near.offM > 15 ? { lat: near.lat, lon: near.lon } : null }, true);
    applyHeading();
    renderFabs();
  }
  async function onCompass() {
    // מפה שסובבה ביד: הלחיצה הראשונה מצפינה אותה
    if (!settings.nav.headingUp && Math.abs(mapBearing) > 2) {
      map?.setBearing(0);
      return;
    }
    if (!settings.nav.headingUp) {
      const ok = await enableCompass();
      settings.nav.headingUp = true;
      follow = true;
      if (!ok && course == null) notice = 'המצפן אינו זמין בדפדפן הזה. המפה תסתובב לפי כיוון ההליכה כשתהיה בתנועה.';
    } else {
      settings.nav.headingUp = false;
      map?.setBearing(0);
    }
    save();
    applyHeading();
    render();
  }
  function onRecord() {
    if (rec) {
      rec.endedAt = Date.now();
      const done = rec;
      rec = null;
      void putTrack(done).catch(() => {});
      savedTrack = done.lat.length > 1 ? done : null;
      finishOffer = false;
      notice = done.lat.length > 1 ? '' : 'ההקלטה נעצרה. לא נקלטו נקודות מדויקות מספיק, ולכן לא נשמר מסלול.';
      expanded = true;
    } else {
      const now = Date.now();
      rec = { id: `trk-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`, tripId: trip?.id ?? null, name: `הקלטה ${fmtDayTime(now, tz)}`, startedAt: now, endedAt: null, lat: [], lon: [], ele: [], t: [] };
      savedTrack = null;
      photoCount = 0; finishOffer = false; finishAsked = false;
      // נקודת חזרה אוטומטית בתחילת הקלטה, אם לא סומנה אחת ב-12 השעות האחרונות
      if (fix && !manual && (!home || now - home.at > 12 * 3600000)) setHome({ lat: fix.lat, lon: fix.lon, name: 'תחילת ההקלטה', at: now });
      map?.setTrack([], []);
      if (fix) addFix(rec, fix);
      flushRec();
      if (watchId == null) startGps();
    }
    render();
  }
  function toggleSheet() {
    expanded = !expanded;
    render();
  }

  // ---------- תצוגה ----------
  const cell = (value: string, label: string, cls = '') => h('div', { class: cls }, h('b', {}, num(value)), h('span', {}, label));
  function renderFabs() {
    renderMeasure();
    renderWx();
    followBtn.classList.toggle('on', watchId != null && follow);
    followBtn.classList.toggle('off', watchId == null);
    compassBtn.classList.toggle('on', settings.nav.headingUp);
    // המחט מצביעה תמיד לצפון האמיתי על המפה
    needle.style.transform = `rotate(${-mapBearing}deg)`;
    compassBtn.setAttribute('aria-label', settings.nav.headingUp ? 'המפה מסתובבת לכיוון ההליכה. לחץ להצפנה' : Math.abs(mapBearing) > 2 ? 'הצפן את המפה' : 'סובב את המפה לכיוון ההליכה');
    recBtn.classList.toggle('on', !!rec);
    recBtn.replaceChildren(icon(rec ? 'stop' : 'record', 26));
    recBtn.setAttribute('aria-label', rec ? 'עצור הקלטה' : 'הקלט מסלול');
    photoBtn.classList.toggle('hidden', !rec);
    finishBox.classList.toggle('hidden', !(finishOffer && rec));
    if (finishOffer && rec && !finishBox.childElementCount) {
      set(finishBox, h('b', {}, 'הגעת לסוף המסלול.'), ' לסיים את ההקלטה ולראות את סיכום הטיול?',
        h('div', { class: 'row', style: 'margin-top:8px' },
          h('button', { class: 'primary', onclick: () => { const id = rec?.id; onRecord(); if (id && savedTrack) location.hash = `#/track/${id}`; } }, 'סיים הקלטה'),
          h('button', { onclick: () => { finishOffer = false; render(); } }, 'המשך להקליט')));
    }
    if (!(finishOffer && rec)) finishBox.replaceChildren();
  }
  function renderSummary() {
    const now = Date.now();
    const cells: Node[] = [];
    if (!fix) {
      set(summary, h('div', { class: 'nav-hint' }, gpsError ? h('span', { class: 'bad' }, gpsError) : watchId != null ? 'מחפש מיקום…' : 'לחץ על כפתור המיקום כדי להתחיל.'));
      return;
    }
    if (trip && d && near) {
      const left = remaining(d.dist, d.ele, d.hasEle, near.alongM);
      const started = now >= trip.plan.departUtc;
      const end = started ? updatedEnd(now, near.alongM, d.arriveAt, d.timeline.endUtc) : d.timeline.endUtc;
      cells.push(cell(dist(left.distM), 'נותרו'), cell(fmtTime(end, tz), started ? 'סיום משוער' : 'סיום לפי התוכנית'), cell(dist(near.offM), 'מהמסלול', monitor.off ? 'bad' : ''));
    } else {
      const sp = recentSpeedKmh(fixes);
      const st = rec ? trackStats(rec) : null;
      cells.push(st ? cell(dist(st.distanceM), 'הוקלטו') : cell(sp == null ? '—' : `${sp.toFixed(1)}`, 'קמ"ש'),
        cell(fix.ele == null ? '—' : `${Math.round(fix.ele)} מ׳`, 'גובה GPS'),
        st ? cell(fmtDuration(st.elapsedMs), 'זמן') : cell(`±${Math.round(fix.accuracyM)} מ׳`, 'דיוק'));
    }
    // כמה אור נשאר: מול זמן ההליכה שנותר במסלול, או לבד
    const l = lightLeft(fix.lat, fix.lon, now);
    let light: Node | null = null;
    if (l.minToDark != null) {
      const started = !!trip && now >= trip.plan.departUtc;
      const walkMin = trip && d && near && started ? Math.max(0, (updatedEnd(now, near.alongM, d.arriveAt, d.timeline.endUtc) - now) / 60000) : null;
      const lvl = lightLevel(l, walkMin);
      const base = l.state === 'night' ? 'חשוך עכשיו. נדרש פנס.'
        : l.state === 'dusk' ? `אחרי השקיעה · חושך בעוד ${hm(l.minToDark)}`
        : `שקיעה ${fmtTime(l.sunset!, tz)} · חושך בעוד ${hm(l.minToDark)}`;
      const walk = walkMin != null && walkMin > 1 && l.state !== 'night'
        ? ` · נותרו ללכת כ-${hm(walkMin)}${lvl === 2 ? ': לא תספיק לפני החושך' : lvl === 1 ? ': מרווח קטן' : ''}` : '';
      light = h('div', { class: `nav-light lvl${lvl}` }, icon(l.state === 'day' ? 'wx-sun' : 'wx-moon', 18), num(base + walk));
    }
    set(summary, ...cells, light);
  }
  function renderAlerts() {
    const now = Date.now();
    const stale = fix && watchId != null && now - fix.at > 60000;
    if (monitor.off && near) {
      alertBox.classList.remove('hidden');
      set(alertBox, `ירדת מהמסלול: ${dist(near.offM)} ממנו`, h('div', { class: 'sub' }, 'הקו המקווקו במפה מוביל לנקודה הקרובה במסלול.'));
    } else alertBox.classList.add('hidden');
    const jumpText = lastJump && (suspect || now - lastJump.at < 600000)
      ? `${suspect ? 'המיקום קפץ' : `ב-${fmtTime(lastJump.at, trip?.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone)} המיקום קפץ`} ${dist(lastJump.distM)} בתוך ${Math.round(lastJump.dtS)} שניות. ייתכן שיבוש GPS: השווה לשטח ולמפה.${suspect ? ' הנקודה הכחולה נשארה במקום האחרון שנחשב אמין, וההקלטה והתראת הירידה מהמסלול מושהות. אפשר לסמן מיקום ידנית בלוח.' : ''}`
      : '';
    const wakeFail = !wakeNoteDone && settings.nav.keepAwake && watchId != null && wakeState !== 'on' && !wakeBusy && document.visibilityState === 'visible';
    // ההודעה על מסך שלא נשאר דלוק מוצגת פעם אחת, נסגרת בנגיעה, ונעלמת לבד אחרי 12 שניות
    if (wakeFail && wakeNoteTimer == null) wakeNoteTimer = window.setTimeout(() => { wakeNoteDone = true; try { sessionStorage.setItem('tw-wake-note', '1'); } catch { /* אין אחסון */ } render(); }, 12000);
    const text0 = jumpText ? jumpText : stale ? `המיקום לא התעדכן כבר ${fmtDuration(now - fix!.at)}. ייתכן שאין קליטת GPS.` : fix && fix.accuracyM > 60 ? `דיוק המיקום נמוך (±${Math.round(fix.accuracyM)} מ׳). התראת ירידה מהמסלול מושהית.` : notice;
    const milText = milNow != null ? `אתה בשטח שמסומן ב-OpenStreetMap כשטח צבאי${milNow ? ` (${milNow})` : ''}. ייתכן שזה שטח אש שדורש תיאום. זו אינה השכבה הרשמית.` : '';
    const text = picking ? 'גע במפה במקום שבו אתה נמצא.'
      : manual ? 'מיקום ידני: הנקודה הכחולה היא המקום שסימנת, וה-GPS אינו מוצג. אין התראת ירידה מהמסלול ואין הקלטה. לחזרה: "חזור למיקום מה-GPS" בלוח.'
      : text0 || milText || (wakeFail ? 'המסך לא יישאר דלוק לבד: כשהוא ייכבה, המעקב וההקלטה ייעצרו. אפשר לבטל נעילה אוטומטית בהגדרות הטלפון. (גע לסגירה)' : '');
    noteBox.classList.toggle('hidden', !text);
    noteBox.textContent = text;
    noteBox.onclick = wakeFail && text.startsWith('המסך לא יישאר') ? () => { wakeNoteDone = true; try { sessionStorage.setItem('tw-wake-note', '1'); } catch { /* אין אחסון */ } render(); } : null;
  }
  function renderDetails() {
    details.classList.toggle('hidden', !expanded);
    handle.setAttribute('aria-expanded', String(expanded));
    if (!expanded) return;
    const now = Date.now();
    const parts: (Node | null)[] = [];
    if (trip && d) {
      parts.push(canvas);
      if (d?.hasEle) parts.push(effortLegend());
      if (fix && near) {
        const left = remaining(d.dist, d.ele, d.hasEle, near.alongM);
        const sp = recentSpeedKmh(fixes);
        const delayMin = Math.round((now - d.arriveAt(near.alongM)) / 60000);
        const hd = heading();
        parts.push(h('div', { class: 'nav-grid' },
          cell(`${km(near.alongM)} / ${km(d.totalM)}`, 'ק"מ שעברת'),
          cell(left.ascentM == null ? '—' : `↑${fmt(left.ascentM)} מ׳`, 'עלייה שנותרה'),
          cell(sp == null ? '—' : sp.toFixed(1), 'קמ"ש (דקה אחרונה)'),
          cell(fix.ele == null ? '—' : `${Math.round(fix.ele)} מ׳`, 'גובה GPS'),
          cell(`±${Math.round(fix.accuracyM)} מ׳`, 'דיוק'),
          cell(hd == null ? '—' : `${Math.round(hd)}° ${compassName(hd)}`, 'כיוון')),
          now >= trip.plan.departUtc && Math.abs(delayMin) >= 5 ? h('p', {}, delayMin > 0 ? `מאחר בכ-${fmtDuration(delayMin * 60000)} לעומת התוכנית.` : `מקדים בכ-${fmtDuration(-delayMin * 60000)} לעומת התוכנית.`) : null,
          monitor.off ? h('p', { class: 'muted small' }, 'שעת הסיום מחושבת מהנקודה הקרובה במסלול ואינה כוללת את הדרך אליה.') : null);
      }
      if (a && trip.forecast) {
        const age = now - trip.forecast.fetchedAt;
        const next = a.points.find((p) => p.distM >= (near?.alongM ?? 0) && !p.missing);
        const v = (x: number | null, digits = 0) => (x == null ? '—' : fmt(x, digits));
        parts.push(h('div', { class: `nav-wx lv${a.points.every((p) => p.missing) ? 'x' : a.level}` },
          h('b', {}, a.summary),
          next ? h('div', {}, `בהמשך, ק"מ ${km(next.distM)} (${fmtTime(next.arriveUtc, tz)}): `, num(`${v(next.temp.median)}°`), ' · רוח ', num(v(next.wind.median)), ' משבים ', num(v(next.gust.median)), ' קמ"ש · גשם ', num(`${v(next.precip.median, 1)} מ"מ`)) : null,
          h('div', { class: 'sub' }, `תחזית Open-Meteo, נמשכה ${fmtAge(age)}.`, age > 6 * 3600000 ? ' הנתונים ישנים. עדכון במסך פרטי הטיול.' : '', ' שעות ההגעה לפי התוכנית, לא לפי המיקום.')));
      } else {
        parts.push(h('p', { class: 'muted' }, 'אין תחזית שמורה למסלול הזה. אפשר למשוך אותה במסך פרטי הטיול.'));
      }
      const fl = floodLevel(trip.flood);
      if (fl != null && fl >= 1) {
        parts.push(h('div', { class: `nav-wx lv${fl}` }, h('b', {}, 'גשם במעלה האגן: '),
          trip.flood!.reaches.filter((r) => (r.rain.level ?? 0) >= 1).map((r) => `ק"מ \u2066${km(r.fromM)}–${km(r.toM)}\u2069`).join(', '),
          h('div', { class: 'sub' }, `נבדק ${fmtAge(now - trip.flood!.checkedAt)}. הפרטים במסך פרטי הטיול.`)));
      }
    } else if (fix) {
      const hd = heading();
      const sp = recentSpeedKmh(fixes);
      parts.push(h('div', { class: 'nav-grid' },
        cell(sp == null ? '—' : sp.toFixed(1), 'קמ"ש (דקה אחרונה)'),
        cell(hd == null ? '—' : `${Math.round(hd)}° ${compassName(hd)}`, 'כיוון'),
        cell(`±${Math.round(fix.accuracyM)} מ׳`, 'דיוק'),
        cell(`${fix.lat.toFixed(5)}, ${fix.lon.toFixed(5)}`, 'קואורדינטות', 'wide')));
    }
    if (rec) {
      const st = trackStats(rec);
      parts.push(h('div', { class: 'nav-rec' }, h('b', { class: 'withic' }, icon('record', 16), 'מקליט'), ` ${dist(st.distanceM)} · ${fmtDuration(st.elapsedMs)}`, st.ascentM != null ? ` · ↑${fmt(st.ascentM)} מ׳ (GPS)` : '',
        h('div', { class: 'muted small' }, 'ההקלטה נעצרת כשהמסך כבוי או כשהאפליקציה ברקע, ואז נוצר בה קו ישר על פני הפער.'),
        h('button', { class: 'block', style: 'margin-top:8px', disabled: rec.lat.length < 2, onclick: () => void onBacktrack() }, icon('undo', 20), 'חזור על עקבותיי'),
        rec.lat.length < 2 ? h('div', { class: 'muted small' }, 'הכפתור ייפתח אחרי שיוקלטו כמה עשרות מטרים של הליכה.') : null,
        h('button', { class: 'danger', style: 'margin-top:8px', onclick: () => onRecord() }, 'עצור ושמור הקלטה')));
    } else if (savedTrack) {
      const t = savedTrack;
      const st = trackStats(t);
      parts.push(h('div', { class: 'nav-rec' }, h('b', {}, 'ההקלטה נשמרה בטלפון'), ` ${dist(st.distanceM)} · ${fmtDuration(st.elapsedMs)}`,
        h('div', { class: 'row', style: 'margin-top:8px' },
          h('a', { class: 'btn primary', href: `#/track/${t.id}` }, 'סיכום הטיול'),
          h('button', { onclick: () => exportTrack(t) }, 'ייצא GPX'),
          h('button', { onclick: async () => { location.hash = `#/trip/${await trackToTrip(t, settings)}`; } }, 'שמור כמסלול'))));
    }
    if (!rec) parts.push(h('button', { class: 'block', style: 'margin-bottom:10px', onclick: () => onRecord() }, icon('record', 18), 'הקלט את המסלול שאני הולך'));
    if (!rec) parts.push(h('p', { class: 'muted small', style: 'margin-top:-4px' }, '"חזור על עקבותיי" מופיע כאן בזמן הקלטה: הוא מוביל אותך חזרה לאורך הדרך שהוקלטה.'));
    const toggle = (label: string, checked: boolean, on: (v: boolean) => void) => {
      const input = h('input', { type: 'checkbox' });
      input.checked = checked;
      input.addEventListener('change', () => on(input.checked));
      return h('label', {}, input, ' ', label);
    };
    const thr = h('select', { 'aria-label': 'סף התראת ירידה מהמסלול' }, ...[30, 50, 100, 200].map((m) => h('option', { value: String(m) }, `${m} מ׳`)));
    thr.value = String(settings.nav.offRouteM);
    thr.addEventListener('change', () => { settings.nav.offRouteM = +thr.value; (monitor as any).opts.thresholdM = +thr.value; save(); });
    const layer = (key: 'hillshade' | 'contours' | 'trails' | 'slope' | 'snow', label: string) => toggle(label, !!settings.layers[key], (v) => { settings.layers[key] = v; map?.setLayers(settings.layers); save(); renderDetails(); });
    parts.push(
      h('div', { class: 'toggles' }, layer('hillshade', 'תבליט'), layer('contours', 'קווי גובה'), layer('trails', 'שבילים מסומנים'), layer('slope', 'שיפועים תלולים'), layer('snow', 'כיסוי שלג (לוויין)')),
      settings.layers.slope ? slopeLegend() : null,
      settings.layers.trails ? h('details', { class: 'muted small' }, h('summary', {}, 'מקרא שבילים ודרכים'), waysLegend()) : null,
      settings.layers.snow ? snowLegend() : null,
      h('div', { class: 'toggles' },
        trip ? h('label', {}, 'התראת ירידה מהמסלול מעל ', thr) : null,
        trip ? widthCtl : null,
        toggle('מפה כהה (פחות סנוור, חוסך סוללה במסך OLED)', !!settings.nav.dark, (v) => { settings.nav.dark = v; map?.setDark(v); save(); }),
        toggle('צליל התראה', settings.nav.sound, (v) => { settings.nav.sound = v; if (v) unlockAudio(); save(); }),
        wakeState === 'unsupported' ? null : toggle('השאר מסך דלוק', settings.nav.keepAwake, (v) => { settings.nav.keepAwake = v; save(); if (v) void acquireWake(); else releaseWake(); })),
      aerialButton(() => { if (!map) return null; const c = map.center(); return { lat: c[0], lon: c[1], zoom: map.zoom() }; }),
      h('div', { class: 'nav-rec' }, h('b', {}, 'נקודת חזרה'),
        home ? ` ${home.name}, סומנה ${fmtDayTime(home.at, tz)}` : trip ? ' לא סומנה. ברירת המחדל היא תחילת המסלול.' : ' לא סומנה.',
        h('div', { class: 'row', style: 'margin-top:8px' },
          h('button', { class: 'primary', disabled: !homeTarget(), onclick: () => { homeOn = true; expanded = false; follow = false; if (watchId == null) startGps(); render(); } }, icon('undo', 18), 'חזור לנקודת ההתחלה'),
          h('button', { disabled: !fix || manual, onclick: () => { if (!fix) return; setHome({ lat: fix.lat, lon: fix.lon, name: 'נקודה שסימנת', at: Date.now() }); say('נקודת החזרה סומנה כאן.'); } }, 'סמן כאן (רכב)')),
        !fix ? h('div', { class: 'muted small' }, 'לסימון נקודה צריך מיקום מה-GPS.') : null),
      manual
        ? h('button', { class: 'block', style: 'margin-bottom:8px', onclick: () => { manual = false; fix = null; near = null; map?.setPosition(null); notice = ''; render(); } }, 'חזור למיקום מה-GPS')
        : h('button', { class: 'block', style: 'margin-bottom:8px', onclick: () => { picking = true; expanded = false; render(); } }, 'סמן ידנית איפה אני (כשה-GPS לא אמין)'),
      milRoute ? h('p', { class: 'warn small' }, milRoute) : null,
      watchId != null ? h('button', { class: 'block', onclick: () => { stopGps(); fix = null; near = null; map?.setPosition(null); map?.setHeading(null); render(); } }, 'הפסק מיקום (חוסך סוללה)') : null,
      h('p', { class: 'muted small' },
        wakeState === 'on' ? 'המסך נשאר דלוק כל עוד המסך הזה פתוח. ' : wakeState === 'unsupported' ? 'הדפדפן הזה לא מאפשר להשאיר את המסך דלוק; בטל נעילה אוטומטית בהגדרות הטלפון. ' : settings.nav.keepAwake && watchId != null ? 'לא הצלחתי להשאיר את המסך דלוק. בטל נעילה אוטומטית בהגדרות הטלפון (תצוגה ובהירות ← נעילה אוטומטית ← אף פעם). ' : '',
        'הניווט, ההתראות וההקלטה פועלים רק כשהאפליקציה פתוחה והמסך דלוק. כשהמסך כבוי אין מעקב ואין התראות. המיקום אינו נשלח לשום מקום. שבילים ונקודות מ-OpenStreetMap אינם מאומתים.'),
      h('a', { class: 'btn block', href: '#/sos', style: 'margin-bottom:8px' }, 'כרטיס חירום'),
      trip ? h('button', { class: 'block', style: 'margin-bottom:8px', onclick: () => openEdit() }, icon('route', 20), 'ערוך את המשך המסלול') : null,
      trip && editBackup ? h('button', { class: 'block', style: 'margin-bottom:8px', onclick: () => void restoreEdit() }, icon('undo', 20), 'שחזר את המסלול שלפני העריכה') : null,
      trip ? h('button', { class: 'block', style: 'margin-bottom:8px', onclick: async () => {
        if (!confirm('להפוך את כיוון המסלול? נקודת הסיום תהפוך להתחלה. התחזית השמורה תימחק, וצריך יהיה לעדכן אותה מחדש במסך פרטי הטיול.')) return;
        if (rec && recDirty) flushRec();
        await putTrip(reverseTrip(trip));
        if (ctx.reload) ctx.reload(); else location.reload();
      } }, icon('swap', 20), 'הפוך כיוון המסלול') : null,
      trip ? h('a', { class: 'btn block', href: `#/trip/${trip.id}` }, 'פרטי הטיול, תחזית מלאה ואופליין') : h('div', {}, h('a', { class: 'btn block', href: '#/plan', style: 'margin-bottom:8px' }, 'תכנן מסלול חדש על המפה'), h('a', { class: 'btn block', href: '#/trips' }, 'המסלולים שלי ומפות שמורות')),
    );
    set(details, ...parts);
    if (trip && d) {
      const bands = a ? riskSegments(d, a.points).map((s) => ({ fromM: s.fromM, toM: s.toM, color: s.level < 0 ? MISSING_COLOR : LEVEL_COLORS[s.level] })) : [];
      drawProfile(canvas, d, bands, null, near ? near.alongM : null);
    }
  }
  function renderHome() {
    const t = homeOn ? homeTarget() : null;
    homeBox.classList.toggle('hidden', !t);
    if (!t) { homeBox.replaceChildren(); if (!measure) map?.setDraft([], []); return; }
    if (!fix) { set(homeBox, h('div', {}, 'מחכה למיקום…'), closeHome()); return; }
    const g = homeGuide(fix.lat, fix.lon, t, heading());
    // החץ: ביחס לכיוון שלך כשהוא ידוע, אחרת ביחס למפה
    const rot = g.turn ?? g.bearing - mapBearing;
    const arrow = h('span', { class: 'nav-home-arrow', style: `transform: rotate(${(rot - 90).toFixed(0)}deg)`, 'aria-hidden': 'true' }, icon('back', 34));
    set(homeBox,
      g.arrived ? h('span', { class: 'nav-home-arrow' }, icon('locate', 30)) : arrow,
      h('div', { class: 'nav-home-text' },
        h('b', {}, g.arrived ? `הגעת: ${t.name}` : num(dist(g.distM))), g.arrived ? null : ` אל ${t.name}`,
        g.arrived ? null : h('div', {}, num(`${g.compass} ${Math.round(g.bearing)}°`), g.turn == null ? ' · החץ לפי המפה' : ` · ${turnText(g.turn)}`),
        g.arrived ? null : h('div', { class: 'muted small' }, 'קו אווירי. לא בהכרח דרך עבירה: בדוק במפה.')),
      closeHome());
    if (!measure) map?.setDraft([[fix.lon, fix.lat], [t.lon, t.lat]], [[t.lon, t.lat]]);
  }
  const closeHome = () => h('button', { class: 'btn icon small', 'aria-label': 'סגור הכוונה לנקודת החזרה', onclick: () => { homeOn = false; render(); } }, icon('close', 20));
  function render() {
    if (disposed) return;
    renderHome();
    renderFabs();
    renderSummary();
    renderAlerts();
    renderDetails();
  }

  // ---------- מפה ----------
  let center: [number, number] | undefined;
  try {
    const m = /^(-?\d+\.\d+),(-?\d+\.\d+)$/.exec(localStorage.getItem(LAST_POS) ?? '');
    if (m) center = [+m[2], +m[1]];
  } catch { /* אחסון חסום */ }
  render();
  map = await createMap(mapEl, trip, d, settings.layers,
    (text) => set(mapEl, h('div', { class: 'mapfail muted' }, text)),
    (text) => { notice = text; render(); setTimeout(() => { if (notice === text) { notice = ''; render(); } }, 10000); },
    { nav: true, center, zoom: center ? 13 : undefined });
  if (disposed) { map?.destroy(); return () => {}; }
  map?.onClick(onMapClick);
  map?.setDark(!!settings.nav.dark);
  map?.setRouteWidth(clampRouteWidth(settings.nav.routeWidth));
  // נקודות עניין: נגיעה פותחת כרטיס נקודה; לחיצה ארוכה על המפה פותחת כרטיס למקום שנלחץ. לא בזמן מדידה, תחזית לנקודה או סימון ידני.
  let myPts: MyPoint[] = await listMyPoints();
  map?.setMyPoints(myPts);
  const toolBusy = () => !!measure || wxOpen || picking;
  const poiOpts = { onChanged: (list: MyPoint[]) => { myPts = list; map?.setMyPoints(list); }, onWeather: (lat: number, lon: number) => { if (!wxOpen) openWx(); void loadWx(lat, lon, 'נקודה שנבחרה במפה'); } };
  map?.onPoi((p) => {
    if (toolBusy()) return false;
    openPoiCard({ name: p.name, kind: p.kind, lat: p.lat, lon: p.lon, mine: p.mineId ? myPts.find((x) => x.id === p.mineId) : undefined }, poiOpts);
    return true;
  });
  map?.onLongPress((lat, lon) => { if (!toolBusy()) openPoiCard({ name: '', lat, lon }, poiOpts); });
  map?.whenIdle(() => {
    if (disposed || !map || !trip || !d) return;
    // בדיקה חד-פעמית של המסלול מול השטחים הצבאיים שבאריחים שנטענו (רק מה שבתצוגה)
    const areas = map.militaryAreas();
    if (!areas.length) return;
    const step = Math.max(1, Math.floor(trip.lat.length / 400));
    for (let i = 0; i < trip.lat.length; i += step) {
      const hit = areaAt(trip.lat[i], trip.lon[i], areas);
      if (hit != null) { milRoute = `המסלול עובר בשטח שמסומן ב-OpenStreetMap כשטח צבאי${hit ? ` (${hit})` : ''}, החל מק"מ ${km(d.dist[i])} בערך. בדוק אם נדרש תיאום. זו אינה השכבה הרשמית של שטחי האש.`; break; }
    }
    if (milRoute) { if (!notice) notice = milRoute; render(); }
  });
  map?.onUserMove(() => { if (follow) { follow = false; renderFabs(); } });
  map?.onRotate((b) => { mapBearing = b; renderFabs(); });
  map?.setRisk(a?.points ?? null);
  if (rec) map?.setTrack(rec.lat, rec.lon);
  if (settings.nav.autoGps) startGps();
  const timer = setInterval(() => {
    // מיקום שלא התעדכן 45 שניות כשהמסך גלוי: פותחים את המעקב מחדש (לכל היותר פעם ב-45 שניות)
    const now = Date.now();
    if (watchId != null && document.visibilityState === 'visible' && now - watchStartedAt > 45000 && now - (fix?.at ?? 0) > 45000) restartWatch();
    render();
  }, 15000);
  const onResize = () => map?.resize();
  window.addEventListener('resize', onResize);

  return () => {
    disposed = true;
    radarCtl.dispose();
    if (officialTimer != null) clearInterval(officialTimer);
    closePoiCard();
    clearInterval(timer);
    if (wakeNoteTimer != null) clearTimeout(wakeNoteTimer);
    stopGps();
    if (rec) flushRec();
    window.removeEventListener('resize', onResize);
    window.removeEventListener('deviceorientationabsolute', onOrient as EventListener);
    window.removeEventListener('deviceorientation', onOrient as EventListener);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('pagehide', onPageHide);
    document.documentElement.classList.remove('navmode');
    void audio?.close().catch(() => {});
    map?.destroy();
  };
}
