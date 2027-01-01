import { aerialButton } from './aerial';
import { flightVideoControl } from './flyvideoui';
import { syncSettingsCard, takePairLink } from './syncui';
import { startAutoSync } from './syncauto';
import { icon } from './icons';
import './style.css';
import type { Trip } from './types';
import { h, set, num, fmt, km, readFile, download } from './dom';
import { GpxError, MAX_GPX_CHARS, parseGpx } from './gpx';
import { NAV_ACTIVE_KEY, navActiveValue, resumeNavId } from './routeedit';
import { derive, elevationRequestIndices, tripFromGpx, type Derived, reverseTrip } from './route';
import { cumulativeDistance, fillElevation, smoothElevation } from './geo';
import { calibrate } from './pace';
import { fetchElevations, fetchForecast, ForecastError, type FetchPoint } from './openmeteo';
import { assess, LEVEL_NAMES, type Assessment, type PointAssessment, type Stat } from './assess';
import { DEFAULT_SETTINGS, modelLabel, THRESHOLD_INFO, type Settings, type Thresholds } from './settings';
import { deleteTrack, listTracks, chunkStore, deleteRegion, getRegion, putRegion, deletePack, deleteTrails, deleteTrip, exportBackup, getPack, getTrails, getTrip, importBackup, listPacks, listTrips, loadSettings, putPack, putTrails, putTrip, saveSettings } from './store';
import { downloadPack, downloadStyleAssets, packBytes, packTotals, PackError, removePackFiles, type Pack } from './offline';
import { downloadRegion, fetchManifest, regionBytesDone, regionComplete, RegionError, routeInRegion, type RegionManifest, type RegionState } from './region';
import { cleanFolder, folderNames, groupByFolder } from './folders';
import { regionsBase } from './regions';
import { regionsSection } from './regionsui';
import { dismissMissingMaps, missingMaps } from './synclocal';
import { REGION, REGION_BOUNDS, regionBaseUrl } from './regionmap';
import { fetchTrails, TrailsError } from './trails';
import { nearestOnRoute, updatedEnd, type RouteFix } from './locate';
import { fmtBytes } from './tiles';
import { fmtAge, fmtDay, fmtDayTime, fmtDuration, fmtTime, fromInputs, inputValues } from './tz';
import { windDirName } from './meteo';
import { drawProfile, effortLegend, slopeLegend, snowLegend, waysLegend } from './profile';
import { LEVEL_COLORS, MISSING_COLOR, riskSegments } from './segments';
import type { RouteMap } from './map';
import { trackStats, type Track } from './nav';
import { checkFlood, floodLevel, hasFlowGrid, loadFlowGrid } from './flood';
import { HydroError } from './hydro';
import { alertsCard, alertsSettingsCard, firingZoneCard } from './alertsui';
import { newPlanState, renderPlanning } from './planui';
import { radarControl } from './radarui';
import { renderShare } from './shareui';
import { windyUrl } from './share';
import { indexAtDistance } from './geo';
import { snapshot } from './planning';
import { fetchAir } from './airq';

const VERSION = '1.19.1';
const app = document.getElementById('app')!;
let settings: Settings = DEFAULT_SETTINGS;
let cleanup: (() => void) | null = null;

function applyTheme() {
  const dark = settings.theme === 'dark' || (settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

function credits() {
  return h('footer', {},
    h('p', {}, 'תחזית: ', h('a', { href: 'https://open-meteo.com/', target: '_blank', rel: 'noopener' }, 'Weather data by Open-Meteo.com'),
      ' (CC BY 4.0). מודלים: ECMWF IFS, NOAA GFS, DWD ICON. גבהים משלימים: Copernicus DEM GLO-90.'),
    h('p', {}, 'מפה: ', h('a', { href: 'https://openfreemap.org', target: '_blank', rel: 'noopener' }, 'OpenFreeMap'), ' © ',
      h('a', { href: 'https://www.openmaptiles.org/', target: '_blank', rel: 'noopener' }, 'OpenMapTiles'), ', נתונים מ-',
      h('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, 'OpenStreetMap'), ' (ODbL). תבליט וקווי גובה: ',
      h('a', { href: 'https://mapterhorn.com/attribution', target: '_blank', rel: 'noopener' }, '© Mapterhorn'), '. סימון שבילים: OpenStreetMap דרך Overpass API. תמונות ותיאור לנקודות: ויקישיתוף וויקיפדיה (היוצר והרישיון מוצגים ליד כל תמונה). כיסוי שלג: We acknowledge the use of imagery provided by services from NASA\'s Global Imagery Browse Services (GIBS), part of NASA\'s Earth Science Data and Information System (ESDIS).'),
    h('p', {}, 'התחזית היא הערכה ואינה תחליף לשיקול דעת, לאזהרות רשמיות ולבדיקה בשטח. לשימוש אישי, לא מסחרי.'),
    h('p', {}, `TrekWeather ${VERSION}`),
  );
}

function topBar(title: string, back: boolean, backHref = '#/trips') {
  return h('div', { class: 'top' },
    back ? h('a', { class: 'btn icon', href: backHref, 'aria-label': backHref === '#/' ? 'חזרה למפה' : 'חזרה לרשימת המסלולים' }, icon('back')) : null,
    h('h1', {}, title),
    h('a', { class: 'btn icon', href: '#/settings', 'aria-label': 'הגדרות' }, icon('settings')),
  );
}

const isStandalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;

function installGuide() {
  if (isStandalone()) return null;
  return h('details', { class: 'card' }, h('summary', {}, 'התקנה באייפון (מסך הבית)'),
    h('ol', { class: 'steps' },
      h('li', {}, 'פתח את הכתובת הזו ב-Safari.'),
      h('li', {}, 'לחץ על כפתור השיתוף (ריבוע עם חץ למעלה) ובחר "הוסף למסך הבית".'),
      h('li', {}, 'פתח את TrekWeather מהסמל שנוסף למסך הבית.'),
      h('li', {}, 'טען את המסלולים ולחץ "הכן לאופליין" מתוך האפליקציה שבמסך הבית.')),
    h('p', { class: 'muted small' }, 'באייפון האחסון של האפליקציה המותקנת נפרד מזה של Safari. להעברת מסלולים: ייצוא וייבוא גיבוי בהגדרות.'));
}

async function appShellInfo(): Promise<{ ok: boolean; bytes: number; why: string }> {
  if (!('serviceWorker' in navigator) || typeof caches === 'undefined') return { ok: false, bytes: 0, why: 'הדפדפן הזה אינו תומך בעבודה בלי רשת.' };
  if (!import.meta.env.PROD) return { ok: false, bytes: 0, why: 'גרסת פיתוח: אין שמירה לאופליין.' };
  try {
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 8000))]);
    const names = (await caches.keys()).filter((n) => n.startsWith('tw-app-')).sort().reverse();
    if (!reg || !names.length) return { ok: false, bytes: 0, why: 'קובצי האפליקציה עוד לא נשמרו. רענן את הדף כשיש רשת ונסה שוב.' };
    const c = await caches.open(names[0]);
    let bytes = 0;
    for (const req of await c.keys()) bytes += (await (await c.match(req))!.blob()).size;
    return { ok: true, bytes, why: '' };
  } catch {
    return { ok: false, bytes: 0, why: 'בדיקת קובצי האפליקציה נכשלה.' };
  }
}

async function removeTripData(tripId: string) {
  const packs = await listPacks().catch(() => [] as Pack[]);
  const pack = packs.find((p) => p.tripId === tripId);
  if (pack) {
    await removePackFiles(pack, packs);
    await deletePack(tripId);
  }
  await deleteTrails(tripId).catch(() => {});
}

// ---------- מסך הבית ----------

async function viewHome() {
  const trips = (await listTrips()).sort((a, b) => b.createdAt - a.createdAt);
  const packs = await listPacks().catch(() => [] as Pack[]);
  const packIds = new Set(packs.map((p) => p.tripId));
  const msg = h('div', {});
  const fileInput = h('input', { type: 'file', accept: '.gpx,application/gpx+xml,application/xml,text/xml', class: 'hidden' });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    set(msg);
    try {
      if (file.size > MAX_GPX_CHARS) throw new GpxError('הקובץ גדול מדי (מעל 60MB).');
      const gpx = parseGpx(await readFile(file), file.name.replace(/\.gpx$/i, ''));
      const trip = tripFromGpx(gpx, settings);
      await putTrip(trip);
      location.hash = `#/trip/${trip.id}`;
    } catch (e) {
      set(msg, h('div', { class: 'err', role: 'alert' }, e instanceof GpxError ? e.message : 'טעינת הקובץ נכשלה: ' + (e as Error).message));
    }
  });
  const tracks = (await listTracks().catch(() => [] as Track[])).filter((t) => t.endedAt != null).sort((x, y) => y.startedAt - x.startedAt);
  const trackCard = (t: Track) => {
    const st = trackStats(t);
    return h('div', { class: 'card' },
      h('b', {}, t.name),
      h('div', { class: 'muted' }, num(`${km(st.distanceM)} ק"מ`), ` · ${fmtDuration(st.elapsedMs)}`, st.ascentM != null ? [' · ', num(`↑${fmt(st.ascentM)} מ׳ (GPS)`)] : null),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('a', { class: 'btn primary', href: `#/track/${t.id}` }, 'סיכום ותמונות'),
        h('button', { onclick: async () => (await import('./navview')).exportTrack(t) }, 'ייצא GPX'),
        h('button', { onclick: async () => { location.hash = `#/trip/${await (await import('./navview')).trackToTrip(t, settings)}`; } }, 'שמור כמסלול'),
        h('button', { class: 'danger', onclick: async () => { if (confirm(`למחוק את "${t.name}" ואת התמונות שלה?`)) { await (await import('./trackphotos')).deleteTrackPhotos(t.id); await deleteTrack(t.id); await route(); } } }, 'מחק')));
  };
  const lostMaps = await missingMaps().catch(() => []);
  const lostBox: HTMLElement | null = lostMaps.length ? h('div', { class: 'note' },
    `מפות אופליין שהורדת במכשיר אחר אינן במכשיר הזה: ${lostMaps.map((m) => m.name).join(', ')}. `,
    h('div', { class: 'row', style: 'margin-top:8px' },
      h('a', { class: 'btn primary grow', href: '#/maps' }, 'למסך המפות'),
      h('button', { onclick: async () => { await dismissMissingMaps(lostMaps.map((m) => m.id)); lostBox?.remove(); } }, 'אל תציע כאן'))) : null;
  set(app, 
    topBar('המסלולים שלי', true, '#/'),
    msg,
    lostBox,
    h('div', { class: 'tiles' },
      h('a', { class: 'btn tile primary', href: '#/' }, icon('compass', 30), 'מפה וניווט חופשי'),
      h('button', { class: 'tile', onclick: () => fileInput.click() }, icon('upload', 30), 'טען מסלול GPX'),
      h('a', { class: 'btn tile', href: '#/plan' }, icon('route', 30), 'תכנן מסלול חדש על המפה'),
      h('a', { class: 'btn tile', href: '#/maps' }, icon('map', 30), 'מפות להורדה'),
      h('a', { class: 'btn tile wide sos', href: '#/sos' }, icon('sos', 26), 'כרטיס חירום')),
    fileInput,
    h('h2', { class: 'section' }, 'הטיולים שלי'),
    trips.length === 0 ? h('p', { class: 'muted' }, 'עדיין לא נטען מסלול.') : null,
    ...(() => {
      const card = (t: Trip) => {
        const d = derive(t, settings);
        return h('a', { class: 'card trip-link', href: `#/trip/${t.id}` },
          h('b', {}, t.name),
          h('div', { class: 'meta' },
            h('span', { class: 'pill strong' }, num(`${km(d.totalM)} ק"מ`)),
            d.hasEle ? h('span', { class: 'pill strong' }, num(`↑${fmt(d.ascent)} מ׳`)) : null,
            h('span', { class: 'pill' }, 'יציאה ', fmtDayTime(t.plan.departUtc, t.tz)),
            h('span', { class: 'pill' }, t.forecast ? `תחזית ${fmtAge(Date.now() - t.forecast.fetchedAt)}` : 'אין תחזית'),
            packIds.has(t.id) ? h('span', { class: 'pill' }, 'שמור לאופליין') : null));
      };
      const groups = groupByFolder(trips);
      // בלי תיקיות בכלל: רשימה רגילה, כמו קודם
      if (!groups.some((g) => g.folder)) return trips.map(card);
      const closed = new Set<string>(JSON.parse(localStorage.getItem('tw-folders-closed') || '[]'));
      return groups.map((g) => {
        const det = h('details', { class: 'folder' },
          h('summary', {}, h('span', { class: 'withic' }, g.folder ? [icon('folder', 20), g.folder] : 'בלי תיקייה'), h('span', { class: 'muted' }, ` (${g.items.length})`)),
          ...g.items.map(card),
          g.folder ? h('div', { class: 'row', style: 'margin-bottom:10px' },
            h('button', { class: 'grow', onclick: async () => {
              const name = cleanFolder(prompt('שם חדש לתיקייה:', g.folder));
              if (!name || name === g.folder) return;
              for (const t of g.items) await putTrip({ ...t, folder: name });
              route();
            } }, 'שנה שם תיקייה'),
            h('button', { class: 'grow', onclick: async () => {
              if (!confirm(`לבטל את התיקייה "${g.folder}"? הטיולים שבה לא יימחקו, רק יעברו ל"בלי תיקייה".`)) return;
              for (const t of g.items) await putTrip({ ...t, folder: undefined });
              route();
            } }, 'בטל תיקייה')) : null);
        det.open = !closed.has(g.folder);
        det.addEventListener('toggle', () => {
          if (det.open) closed.delete(g.folder); else closed.add(g.folder);
          localStorage.setItem('tw-folders-closed', JSON.stringify([...closed]));
        });
        return det;
      });
    })(),
    tracks.length ? h('h2', { class: 'section' }, 'הקלטות') : null,
    ...tracks.map(trackCard),
    h('p', { class: 'muted small', style: 'margin-top:12px' }, 'המסלולים נשמרים במכשיר הזה (ובסנכרון מוצפן, אם הפעלת אותו). לצורך התחזית והמפה נשלחות נקודות לאורך המסלול ל-Open-Meteo ולשרת המפות.'),
    installGuide(),
    credits(),
  );
}

// ---------- מסך טיול ----------

const statText = (s: Stat, unit: string, digits = 0) => {
  if (s.n === 0) return '—';
  const range = s.n > 1 && fmt(s.min, digits) !== fmt(s.max, digits) ? ` (${fmt(s.min, digits)}–${fmt(s.max, digits)})` : '';
  return `${fmt(s.median, digits)}${unit}${range}`;
};

function pointCard(p: PointAssessment, trip: Trip, models: string[]) {
  const cls = p.missing ? 'pt card' : `pt card b${p.level}`;
  const badge = p.missing
    ? h('span', { class: 'badge lvx' }, 'אין נתונים')
    : h('span', { class: `badge lv${p.level}` }, LEVEL_NAMES[p.level]);
  const head = h('div', { class: 'head' },
    h('span', {}, p.isPeak ? '▲ פסגה · ' : '', num(`ק"מ ${km(p.distM)}`), ' · ', num(`${fmt(p.ele)} מ׳`), ' · ', fmtDayTime(p.arriveUtc, trip.tz)),
    badge,
  );
  if (p.missing) {
    return h('div', { class: cls }, head, h('p', { class: 'muted' }, 'שעת ההגעה מחוץ לטווח התחזית שנשמרה, או שהמודלים לא החזירו נתונים. עדכן את התחזית.'));
  }
  const v = (label: string, value: string) => h('span', {}, label + ' ', num(value));
  const vals = h('div', { class: 'vals' },
    v('טמפ׳', statText(p.temp, '°')),
    p.windChill.min != null && p.temp.min != null && p.windChill.min < p.temp.min - 1 ? v('מורגש', `${fmt(p.windChill.min)}°`) : null,
    v('רוח', statText(p.wind, '')), v('משבים', statText(p.gust, ' קמ"ש')),
    p.windDir != null ? h('span', {}, 'מ' + windDirName(p.windDir)) : null,
    v('גשם', statText(p.precip, ' מ"מ', 1)),
    p.precipProb.n ? v('סיכוי', `${fmt(p.precipProb.max)}%`) : null,
    (p.snow.max ?? 0) > 0 ? v('שלג', statText(p.snow, ' ס"מ', 1)) : null,
    p.uv.n ? v('UV', fmt(p.uv.max)) : null,
    p.heat.max != null && p.heat.max >= 22 ? v('עומס חום', fmt(p.heat.max)) : null,
  );
  const extra: Node[] = [];
  if (p.hazards.length) extra.push(h('div', {}, ...p.hazards.map((z) => h('span', { class: `chip lv${z.level}` }, z.text))));
  if (p.lowConf) extra.push(h('div', {}, h('span', { class: 'chip' }, 'ודאות נמוכה: ' + p.lowConfReasons.join(', '))));
  if (p.summit) {
    extra.push(h('p', { style: 'margin-top:8px' }, h('b', {}, 'בגובה הפסגה (אטמוספירה חופשית): '),
      p.summitWind && p.summitWind.n ? ['רוח ', num(statText(p.summitWind, ' קמ"ש')), ', טמפ׳ ', num(statText(p.summitTemp!, '°'))] : 'אין נתוני שכבות לחץ בגובה הזה.',
      p.freezing.n ? [' · קו האפס ', num(statText(p.freezing, " מ׳"))] : null));
  } else if (p.isPeak && p.freezing.n) {
    extra.push(h('p', { class: 'muted', style: 'margin-top:6px' }, 'קו האפס ', num(statText(p.freezing, " מ׳"))));
  }

  const row = (label: string, s: Stat | null, digits = 0) =>
    s ? h('tr', {}, h('td', {}, label), ...models.map((m) => h('td', {}, num(fmt(s.byModel[m], digits))))) : null;
  const table = h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, ''), ...models.map((m) => h('th', {}, modelLabel(m))))),
    h('tbody', {},
      row('טמפרטורה °C', p.temp, 1), row('קור מורגש °C', p.windChill), (p.heat.max ?? 0) >= 15 ? row('מדד עומס חום', p.heat, 1) : null,
      row('רוח קמ"ש', p.wind), row('משבים קמ"ש', p.gust), row('גשם מ"מ/שעה', p.precip, 1), row('סיכוי למשקעים %', p.precipProb),
      row('שלג ס"מ/שעה', p.snow, 1), row('UV', p.uv, 1), row('CAPE J/kg', p.cape), row("קו האפס מ׳", p.freezing),
      row('רוח בגובה הפסגה קמ"ש', p.summitWind), row('טמפ׳ בגובה הפסגה °C', p.summitTemp, 1),
      h('tr', {}, h('td', {}, 'סופת רעמים'), ...models.map((m) => h('td', {}, p.thunderModels.includes(m) ? 'כן' : 'לא'))),
    ),
  );
  const notes: string[] = ['"—" פירושו שהמודל אינו מספק את המשתנה או את השעה הזו.'];
  if (p.summit) {
    const used = Object.entries(p.summit).filter(([, s]) => s).map(([m, s]) => `${modelLabel(m)}: ${s!.between[0]}–${s!.between[1]} hPa${s!.clamped ? ' (הרמה הקרובה)' : ''}`);
    if (used.length) notes.push('רוח וטמפרטורה בפסגה מאינטרפולציה לפי geopotential height בין רמות הלחץ: ' + used.join('; ') + '.');
  }
  return h('div', { class: cls }, head, vals, ...extra,
    h('details', {}, h('summary', {}, 'השוואת מודלים'), table, h('p', { class: 'muted small' }, notes.join(' '))));
}

async function viewTrip(id: string) {
  const loadedTrip = await getTrip(id);
  if (!loadedTrip) {
    set(app, topBar('TrekWeather', true), h('div', { class: 'err' }, 'הטיול לא נמצא בטלפון הזה.'));
    return;
  }
  const trip: Trip = loadedTrip;
  let d: Derived = derive(trip, settings);
  let a = null as Assessment | null;
  let map = null as RouteMap | null;
  let cursorM: number | null = null;
  let busy = false;
  let pack = (await getPack(id).catch(() => undefined)) ?? null;
  let trails = (await getTrails(id).catch(() => undefined)) ?? null;
  let trailsError = '';
  // מסלול שכולו בתחום המפה האזורית מקבל את השבילים המסומנים ממנה, ואין צורך בבקשה נפרדת ל-Overpass
  const region = (await getRegion(REGION).catch(() => undefined)) ?? null;
  const inRegion = routeInRegion(region?.bounds ?? REGION_BOUNDS, trip.lat, trip.lon) && import.meta.env.PROD;
  const regionReady = inRegion && regionComplete(region);
  /** המסלול בתחום ישראל: מוצגות אזהרות רשמיות ותזכורת שטחי אש */
  const israel = routeInRegion(REGION_BOUNDS, trip.lat, trip.lon);
  if (inRegion) trails = null;

  const bannerBox = h('div', {});
  const floodBox = h('div', {});
  let floodError = '';
  let flowSaved = false;
  const msgBox = h('div', {});
  const mapNote = h('div', {});
  const togglesBox = h('div', { class: 'toggles' });
  const radarCtl = radarControl(() => map, trip.tz, { get: () => settings.radarSource ?? 'auto', set: (v) => { settings.radarSource = v; void saveSettings(settings); } });
  const offBox = h('div', { class: 'card' });
  const gpsBox = h('div', { class: 'card' });
  const mapEl = h('div', { id: 'map', dir: 'ltr' });
  // כפתור מזג האוויר על המפה פותח מתחתיה את חלונית הרדאר והלוויין, כמו במסך הניווט. החלונית מתחת למפה ולא מעליה, כי המפה כאן קטנה.
  const wxPanel = h('div', { class: 'card map-wx hidden' });
  const wxMapBtn = h('button', { class: 'fab map-wx-btn', 'aria-label': 'רדאר ולוויין במפה', 'aria-expanded': 'false', onclick: () => showWxPanel(wxPanel.classList.contains('hidden')) }, icon('weather', 26));
  function showWxPanel(open: boolean) {
    wxPanel.classList.toggle('hidden', !open);
    wxMapBtn.classList.toggle('on', open);
    wxMapBtn.setAttribute('aria-expanded', String(open));
  }
  wxPanel.append(
    h('div', { class: 'panel-head' }, h('b', {}, 'מזג אוויר במפה'), h('button', { class: 'x', 'aria-label': 'סגור', onclick: () => showWxPanel(false) }, icon('close', 20))),
    radarCtl.el);
  const mapWrap = h('div', { class: 'map-wrap' }, mapEl, wxMapBtn);
  const statsBox = h('div', { class: 'card' });
  const canvas = h('canvas', { class: 'profile', role: 'img', 'aria-label': 'פרופיל גובה של המסלול' });
  const readout = h('div', { class: 'readout' }, 'גע בפרופיל כדי לראות גובה ושעת הגעה בנקודה.');
  const planBox = h('div', { class: 'card' });
  const planningBox = h('div', { class: 'card' });
  const shareBox = h('div', { class: 'card tw-share-box' });
  const planState = newPlanState();
  const forecastBox = h('div', {});
  const sourceBox = h('div', { class: 'card small' });
  const progress = h('div', { class: 'progress hidden' }, h('div', {}));
  const refreshBtn = h('button', { class: 'primary block', onclick: () => refresh() }, 'עדכן תחזית');
  let toDist: (x: number) => number = () => 0;

  const error = (text: string) => set(msgBox, h('div', { class: 'err', role: 'alert' }, text));

  function recompute() {
    d = derive(trip, settings);
    a = trip.forecast ? assess(trip.forecast, d.arriveAt, settings.thresholds, trip.tz) : null;
  }

  function renderBanner() {
    if (!trip.forecast || !a) {
      set(bannerBox, h('div', { class: 'banner lvx' }, 'עדיין אין תחזית למסלול.', h('div', { class: 'sub' }, 'בחר תאריך ושעת יציאה ולחץ "עדכן תחזית".')));
      return;
    }
    const age = Date.now() - trip.forecast.fetchedAt;
    const stale = age > 6 * 3600000;
    const allMissing = a.points.every((p) => p.missing);
    // הנקודה עם רמת הסיכון הגבוהה ביותר, אם יש חריגה
    const lvl = a.level;
    const wp = lvl >= 1 ? a.points.find((p) => !p.missing && p.level === lvl) : undefined;
    const worst = wp ? indexAtDistance(d.dist, wp.distM) : null;
    set(bannerBox, 
      h('div', { class: `banner ${allMissing ? 'lvx' : 'lv' + a.level}`, role: 'status' }, a.summary,
        h('div', { class: 'sub' }, `התחזית נמשכה ${fmtAge(age)} (${fmtDayTime(trip.forecast.fetchedAt, trip.tz)}).`,
          stale ? ' הנתונים ישנים, מומלץ לעדכן.' : '', ' השעות בשעון המקומי של המסלול.'),
        worst != null ? h('div', { class: 'sub' }, h('a', { href: windyUrl(trip.lat[worst], trip.lon[worst]), target: '_blank', rel: 'noopener', style: 'color:inherit' }, `פתח את Windy.com בנקודה הבעייתית (ק"מ ${km(d.dist[worst])})`)) : null),
    );
  }

  function renderStats() {
    const stat = (value: string, label: string) => h('div', {}, h('b', {}, value), h('span', {}, label));
    set(statsBox, 
      h('div', { class: 'stats' },
        stat(`${km(d.totalM)} ק"מ`, 'אורך'),
        stat(d.hasEle ? `${fmt(d.ascent)} מ׳` : '—', 'עלייה מצטברת'),
        stat(d.hasEle ? `${fmt(d.descent)} מ׳` : '—', 'ירידה מצטברת'),
        stat(d.hasEle ? `${fmt(d.maxEle)} מ׳` : '—', 'נקודה גבוהה'),
        stat(fmtDuration(d.timeline.movingMs), 'זמן הליכה'),
        stat(fmtTime(d.timeline.endUtc, trip.tz), 'סיום ' + fmtDay(d.timeline.endUtc, trip.tz)),
      ),
      h('p', { class: 'muted small', style: 'margin:8px 0 0' },
        trip.eleSource === 'gpx' ? 'גבהים מקובץ ה-GPX, אחרי החלקת רעשים.'
          : trip.eleSource === 'gpx-partial' ? 'חלק מהגבהים חסרים בקובץ והושלמו באינטרפולציה.'
          : trip.eleSource === 'copernicus' ? 'אין גבהים בקובץ. הגבהים נלקחו ממודל Copernicus GLO-90 (רזולוציה 90 מ׳) ועשויים להחסיר עליות קצרות.'
          : 'אין נתוני גובה. זמן ההליכה מחושב בלי תוספת עלייה, והתחזית אינה מותאמת לגובה.',
        ` אזור זמן: ${trip.tz}.`),
    );
  }

  function bands() {
    return riskSegments(d, a?.points ?? null).map((s) => ({ fromM: s.fromM, toM: s.toM, color: s.level < 0 ? MISSING_COLOR : LEVEL_COLORS[s.level] }));
  }
  function renderProfile() {
    toDist = drawProfile(canvas, d, a ? bands() : [], cursorM, fix ? fix.alongM : null);
  }
  function onPointer(ev: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    cursorM = toDist(ev.clientX - r.left);
    const i = Math.max(0, d.dist.findIndex((x) => x >= cursorM!));
    set(readout, num(`ק"מ ${km(cursorM)}`), d.hasEle ? [' · ', num(`${fmt(d.ele[i])} מ׳`)] : null, ' · הגעה ', fmtDayTime(d.arriveAt(cursorM), trip.tz));
    renderProfile();
    map?.setCursor(cursorM);
  }
  canvas.addEventListener('pointerdown', onPointer);
  canvas.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'mouse') onPointer(e); });

  function renderForecast() {
    if (!trip.forecast || !a) {
      set(forecastBox);
      sourceBox.classList.add('hidden');
      return;
    }
    const f = trip.forecast;
    set(forecastBox, h('h2', {}, 'תחזית לאורך המסלול'),
      h('p', { class: 'muted' }, 'הערך הראשי הוא החציון בין המודלים, ובסוגריים הטווח ביניהם. רמת הסיכון נקבעת לפי המודל המחמיר.'),
      ...a.points.map((p) => pointCard(p, trip, f.models)));
    sourceBox.classList.remove('hidden');
    set(sourceBox, 
      h('b', {}, 'מקור וגיל הנתונים'),
      h('p', {}, 'מקור: Open-Meteo. נמשך ', fmtAge(Date.now() - f.fetchedAt), '.'),
      ...f.models.map((m) => {
        const run = f.modelRuns[m];
        return h('p', {}, `${modelLabel(m)} (${m}): `, run ? `ריצת המודל מ-${fmtDayTime(run * 1000, trip.tz)}, ${fmtAge(f.fetchedAt - run * 1000).replace('לפני ', '')} לפני המשיכה.` : 'זמן ריצת המודל לא התקבל.');
      }),
      h('p', { class: 'muted' }, 'הטמפרטורה מותאמת לגובה הנקודה. ברכסים ובפסגות הרוח בפועל חזקה מהתחזית.'),
    );
  }

  function renderPlan() {
    const p = trip.plan;
    const iv = inputValues(p.departUtc, trip.tz);
    const date = h('input', { type: 'date', value: iv.date });
    const time = h('input', { type: 'time', value: iv.time });
    const speed = h('input', { type: 'number', inputmode: 'decimal', min: '1', max: '12', step: '0.1', value: p.speedKmh });
    const ascent = h('input', { type: 'number', inputmode: 'numeric', min: '100', max: '2000', step: '10', value: p.ascentMPerH });
    const rest = h('input', { type: 'number', inputmode: 'numeric', min: '0', max: '30', step: '1', value: p.restMinPerHour });
    const breaksBox = h('div', {});
    const nightsBox = h('div', {});
    const calMsg = h('p', { class: 'muted small' });
    const addBreak = (kmV: number | '', minV: number | '') => breaksBox.append(h('div', { class: 'list-item' },
      h('input', { type: 'number', inputmode: 'decimal', min: '0', step: '0.1', placeholder: 'בק"מ', value: kmV, 'aria-label': 'הפסקה בק"מ' }),
      h('input', { type: 'number', inputmode: 'numeric', min: '1', step: '1', placeholder: 'דקות', value: minV, 'aria-label': 'משך ההפסקה בדקות' }),
      h('button', { class: 'icon', 'aria-label': 'הסר הפסקה', onclick: (e: Event) => (e.currentTarget as HTMLElement).parentElement!.remove() }, icon('close', 20))));
    const addNight = (kmV: number | '', resume: string) => nightsBox.append(h('div', { class: 'list-item' },
      h('input', { type: 'number', inputmode: 'decimal', min: '0', step: '0.1', placeholder: 'בק"מ', value: kmV, 'aria-label': 'לינה בק"מ' }),
      h('input', { type: 'time', value: resume, 'aria-label': 'שעת יציאה למחרת' }),
      h('button', { class: 'icon', 'aria-label': 'הסר לינה', onclick: (e: Event) => (e.currentTarget as HTMLElement).parentElement!.remove() }, icon('close', 20))));
    p.breaks.forEach((b) => addBreak(b.km, b.min));
    p.nights.forEach((n) => addNight(n.km, n.resume));

    const calInput = h('input', { type: 'file', accept: '.gpx,application/gpx+xml,application/xml,text/xml', class: 'hidden' });
    calInput.addEventListener('change', async () => {
      const file = calInput.files?.[0];
      calInput.value = '';
      if (!file) return;
      try {
        const g = parseGpx(await readFile(file));
        const lat = g.points.map((q) => q.lat);
        const lon = g.points.map((q) => q.lon);
        const dist = cumulativeDistance(lat, lon);
        const filled = fillElevation(dist, g.points.map((q) => q.ele ?? NaN));
        const c = g.hasTime && filled ? calibrate(dist, smoothElevation(dist, filled.ele), g.points.map((q) => q.time)) : null;
        if (!c) {
          calMsg.textContent = 'לא ניתן לכייל מהקובץ הזה: דרושה הקלטה עם חותמות זמן וגבהים, באורך 3 ק"מ לפחות.';
          return;
        }
        speed.value = c.speedKmh.toFixed(1);
        ascent.value = String(Math.round(c.ascentMPerH / 10) * 10);
        calMsg.textContent = `כויל מ-${c.km.toFixed(1)} ק"מ של הקלטה: ${c.speedKmh.toFixed(1)} קמ"ש, ${Math.round(c.ascentMPerH)} מ׳ עלייה לשעה. ${c.note} הקובץ לא נשמר. לחץ "שמור" כדי להחיל.`;
      } catch (e) {
        calMsg.textContent = e instanceof GpxError ? e.message : 'קריאת הקובץ נכשלה.';
      }
    });

    const save = async (thenRefresh: boolean) => {
      const sp = Number(speed.value), as = Number(ascent.value), rs = Number(rest.value);
      if (!date.value || !time.value) return error('חסרים תאריך או שעת יציאה.');
      if (!(sp >= 1 && sp <= 12)) return error('קצב ההליכה צריך להיות בין 1 ל-12 קמ"ש.');
      if (!(as >= 100 && as <= 2000)) return error('קצב הטיפוס צריך להיות בין 100 ל-2000 מ׳ לשעה.');
      if (!(rs >= 0 && rs <= 30)) return error('המנוחה צריכה להיות בין 0 ל-30 דקות לשעה.');
      const rows = (box: HTMLElement) => Array.from(box.children).map((r) => Array.from(r.querySelectorAll('input')).map((i) => i.value));
      const totalKm = d.totalM / 1000;
      trip.plan = {
        departUtc: fromInputs(date.value, time.value, trip.tz),
        speedKmh: sp, ascentMPerH: as, restMinPerHour: rs,
        breaks: rows(breaksBox).map(([k, m]) => ({ km: Number(k), min: Number(m) })).filter((b) => b.km >= 0 && b.km <= totalKm && b.min > 0),
        nights: rows(nightsBox).map(([k, r]) => ({ km: Number(k), resume: r })).filter((n) => n.km > 0 && n.km < totalKm && /^\d\d:\d\d$/.test(n.resume)),
      };
      set(msgBox);
      await putTrip(trip);
      renderAll();
      if (thenRefresh) await refresh();
    };

    set(planBox, 
      h('h2', {}, 'תכנון'),
      h('div', { class: 'grid2' },
        h('label', {}, h('span', {}, 'תאריך יציאה'), date),
        h('label', {}, h('span', {}, 'שעת יציאה (מקומית)'), time)),
      h('details', {}, h('summary', {}, 'קצב, הפסקות ולינה'),
        h('div', { class: 'grid3' },
          h('label', {}, h('span', {}, 'קצב, קמ"ש'), speed),
          h('label', {}, h('span', {}, 'טיפוס, מ׳ לשעה'), ascent),
          h('label', {}, h('span', {}, 'מנוחה, דק׳ לשעה'), rest)),
        h('p', { class: 'muted small', style: 'margin-top:6px' }, 'ברירת המחדל: 4 קמ"ש ועוד שעה לכל 600 מ׳ עלייה. ירידה אינה מוסיפה זמן.'),
        h('div', { class: 'row' }, h('button', { onclick: () => calInput.click() }, 'כייל מטיול קודם (GPX עם זמנים)'), calInput),
        calMsg,
        h('b', {}, 'הפסקות'), breaksBox,
        h('button', { onclick: () => addBreak('', '') }, '+ הפסקה'),
        h('div', { style: 'margin-top:12px' }, h('b', {}, 'נקודות לינה'), h('span', { class: 'muted small' }, ' (ק"מ ושעת יציאה למחרת)')), nightsBox,
        h('button', { onclick: () => addNight('', '06:00') }, '+ לינה'),
      ),
      h('div', { class: 'row', style: 'margin-top:12px' },
        h('button', { class: 'grow', onclick: () => save(false) }, 'שמור'),
        h('button', { class: 'primary grow', onclick: () => save(true) }, 'שמור ועדכן תחזית')),
      d.timeline.events.length ? h('p', { class: 'muted small', style: 'margin-top:8px' },
        d.timeline.events.map((e) => `${e.type === 'night' ? 'לינה' : 'הפסקה'} בק"מ ${e.km}: ${fmtDayTime(e.startUtc, trip.tz)} עד ${fmtDayTime(e.endUtc, trip.tz)}`).join(' · ')) : null,
    );
  }

  function renderFlood() {
    const f = trip.flood ?? null;
    const kmRange = (r: { fromM: number; toM: number }) => (r.toM - r.fromM < 200 ? `ק"מ ${km(r.fromM)} (חציית נחל)` : `ק"מ \u2066${km(r.fromM)}–${km(r.toM)}\u2069`);
    const links = h('p', { class: 'muted small' }, 'האגנים מחושבים ואינם מיפוי רשמי, והתחזית עלולה לפספס גשם מקומי. שיטפון יכול להגיע גם כשבמסלול יבש. לפני הליכה בנחל בדוק את ',
      h('a', { href: 'https://ims.gov.il/he/warnings', target: '_blank', rel: 'noopener' }, 'אזהרות השירות המטאורולוגי'), ' ואת מוקד רשות הטבע והגנים ', h('a', { href: 'tel:*3639' }, '*3639'), '.');
    if (floodError) {
      set(floodBox, h('div', { class: 'card' }, h('h2', {}, 'גשם במעלה האגן'),
        h('div', { class: 'err', role: 'alert' }, floodError, f ? ` מוצגת הבדיקה הקודמת, מ-${fmtDayTime(f.checkedAt, trip.tz)}.` : ' אין תוצאה להציג, וזה אינו אומר שאין סכנה.'), f ? null : links));
      if (!f) return;
    }
    if (!f) {
      if (!floodError) set(floodBox, trip.forecast ? h('div', { class: 'card' }, h('h2', {}, 'גשם במעלה האגן'), h('p', {}, 'עדיין לא נבדק למסלול הזה. לחץ "עדכן תחזית".'), links) : null);
      return;
    }
    const head = [h('h2', {}, 'גשם במעלה האגן'), floodError ? h('div', { class: 'err', role: 'alert' }, floodError + ` מוצגת הבדיקה הקודמת, מ-${fmtDayTime(f.checkedAt, trip.tz)}.`) : null];
    if (f.status === 'outside') {
      set(floodBox, h('div', { class: 'card' }, ...head, h('p', {}, 'המסלול מחוץ לאזור שיש לו נתוני אגנים באפליקציה (ישראל וסביבתה), ולכן הגשם במעלה האגן לא נבדק. זה אינו אומר שאין סכנת שיטפון.')));
      return;
    }
    const age = Date.now() - f.checkedAt;
    const asOf = `נכון לתחזית שנמשכה ב-${fmtDayTime(f.checkedAt, trip.tz)} (${fmtAge(age)})`;
    const items = f.reaches.map((r) => {
      const rain = r.rain;
      const area = `אגן של כ-${fmt(r.areaKm2 < 10 ? Math.round(r.areaKm2) : Math.round(r.areaKm2 / 5) * 5)} קמ"ר${r.truncated ? ' ומעלה (נבדק החלק הקרוב)' : ''}`;
      let cls = 'lvx', text: (Node | string)[];
      if (rain.level == null) {
        text = ['אין מספיק נתוני תחזית לחלון הזה. לא ידוע אם צפוי גשם באגן.'];
      } else if (rain.level === 0) {
        cls = 'lv0';
        text = [`לא נחזה גשם באגן ב-24 השעות שלפני ההגעה, ${asOf}. זה אינו אישור שאין סכנת שיטפון.`];
      } else {
        cls = 'lv' + rain.level;
        text = [h('b', {}, 'נחזה גשם במעלה האגן: '), `עד ${fmt(rain.maxSumMm, 1)} מ"מ ב-24 השעות שלפני ההגעה`,
          rain.peakAt ? `, שיא של ${fmt(rain.maxRateMm, 1)} מ"מ לשעה ב${fmtDayTime(rain.peakAt, trip.tz)}` : '',
          rain.wettestModel ? ` (${modelLabel(rain.wettestModel)}; ${rain.modelsWithRain} מתוך ${rain.models} מודלים חוזים גשם)` : '', '.',
          rain.coverage < 0.75 ? ' הנתונים מכסים רק חלק מהחלון.' : ''];
      }
      return h('div', { class: `nav-wx ${cls}` }, h('b', {}, kmRange(r)), `: ${area}, ${r.points} נקודות דגימה.`, h('div', {}, ...text));
    });
    const level = floodLevel(f);
    set(floodBox,
      level != null && level >= 1 ? h('div', { class: `banner lv${level}`, role: 'alert' }, 'גשם במעלה האגן: ', f.reaches.filter((r) => (r.rain.level ?? 0) >= 1).map(kmRange).join(', '), '.',
        h('div', { class: 'sub' }, 'המסלול עובר בנחל שבאגן שלו נחזה גשם. הפרטים למטה.')) : null,
      h('div', { class: 'card' }, ...head,
        f.reaches.length === 0 ? h('p', {}, `לא זוהה במסלול קטע בנחל עם אגן של ${fmt(f.minKm2)} קמ"ר ומעלה, ${asOf.replace('נכון לתחזית שנמשכה', 'בבדיקה')}. הזיהוי מחושב ממודל גבהים ועלול לפספס ערוצים קטנים.`) : null,
        ...items,
        f.dropped ? h('p', { class: 'muted small' }, `${f.dropped} קטעי נחל קטנים נוספים לא נבדקו.`) : null,
        f.partlyOutside ? h('p', { class: 'muted small' }, 'חלק מהמסלול מחוץ לאזור נתוני האגנים ולא נבדק.') : null,
        age > 6 * 3600000 ? h('div', { class: 'note' }, 'הבדיקה ישנה. עדכן תחזית לפני היציאה.') : null,
        links));
  }

  function renderAll() {
    recompute();
    renderBanner();
    renderFlood();
    renderShare(shareBox, trip, d, a, () => document.querySelector<HTMLCanvasElement>('canvas.profile'));
    renderPlanning(planningBox, { trip, d, a, settings, save: () => putTrip(trip), setDeparture: (utc) => { trip.plan.departUtc = utc; void putTrip(trip).then(() => refresh()); renderAll(); } }, planState);
    renderStats();
    renderProfile();
    renderPlan();
    renderForecast();
    map?.setRisk(a?.points ?? null);
  }

  async function ensureElevation(): Promise<void> {
    if (trip.eleSource !== 'none') return;
    const idx = elevationRequestIndices(trip.lat.length);
    const ele = await fetchElevations(idx.map((i) => trip.lat[i]), idx.map((i) => trip.lon[i]));
    if (ele.filter(Number.isFinite).length < 2) return;
    idx.forEach((i, k) => (trip.ele[i] = ele[k]));
    trip.eleSource = 'copernicus';
    await putTrip(trip);
    recompute();
  }

  async function refresh(): Promise<boolean> {
    if (busy) return false;
    busy = true;
    let ok = false;
    refreshBtn.disabled = true;
    refreshBtn.textContent = 'מעדכן…';
    progress.classList.remove('hidden');
    const bar = progress.firstElementChild as HTMLElement;
    bar.style.width = '3%';
    set(msgBox);
    try {
      if (!navigator.onLine) throw new ForecastError('אין חיבור לרשת. מוצגת התחזית האחרונה שנשמרה, אם יש.', 'network');
      try {
        await ensureElevation();
      } catch {
        msgBox.append(h('div', { class: 'note' }, 'השלמת הגבהים נכשלה. התחזית תימשך בלי התאמה לגובה.'));
      }
      const pts: FetchPoint[] = d.samples.map((s) => ({ distM: s.distM, lat: trip.lat[s.index], lon: trip.lon[s.index], ele: d.hasEle ? d.ele[s.index] : NaN, isPeak: s.isPeak }));
      const forecast = await fetchForecast(pts, {
        models: settings.models,
        startMs: d.timeline.arrive[0] - 3600000,
        endMs: d.timeline.endUtc + 3600000,
        peakLevelsMinEle: settings.peakLevelsMinEle,
        onProgress: (done, total) => (bar.style.width = `${Math.round((done / total) * 100)}%`),
      });
      trip.forecast = forecast;
      // שומרים את שתי הבדיקות האחרונות, כדי להראות מה השתנה
      const snap = snapshot(assess(forecast, d.arriveAt, settings.thresholds, trip.tz), forecast.fetchedAt, trip.plan.departUtc);
      if (trip.lastCheck) trip.prevCheck = trip.lastCheck;
      trip.lastCheck = snap;
      await putTrip(trip);
      ok = true;
      // אבק ואיכות אוויר: שלוש נקודות, בקשה אחת
      trip.airError = '';
      try {
        const mid = Math.floor(trip.lat.length / 2), last = trip.lat.length - 1;
        trip.air = await fetchAir([0, mid, last].map((i) => ({ lat: trip.lat[i], lon: trip.lon[i] })), trip.plan.departUtc, d.timeline.endUtc);
      } catch (e) {
        trip.airError = e instanceof ForecastError ? e.message.replace(/Open-Meteo/g, 'Open-Meteo Air Quality') : 'בדיקת איכות האוויר נכשלה.';
      }
      await putTrip(trip);
      // גשם במעלה האגן: בדיקה נפרדת. כישלון שלה אינו מבטל את התחזית, אבל מוצג כתקלה ולא כ"אין גשם".
      floodError = '';
      try {
        const grid = await loadFlowGrid(regionBaseUrl());
        flowSaved = true;
        trip.flood = await checkFlood(grid, { lat: trip.lat, lon: trip.lon, dist: d.dist, arriveAt: d.arriveAt, minKm2: settings.thresholds.wadiMinKm2, thresholds: settings.thresholds.upstreamRain, models: settings.models });
        await putTrip(trip);
      } catch (e) {
        floodError = e instanceof HydroError ? e.message : 'בדיקת הגשם במעלה האגן נכשלה. ' + (e as Error).message;
      }
    } catch (e) {
      const text = e instanceof ForecastError ? e.message : 'עדכון התחזית נכשל: ' + (e as Error).message;
      error(trip.forecast ? `${text} מוצגת התחזית הקודמת, שנמשכה ${fmtAge(Date.now() - trip.forecast.fetchedAt)}.` : `${text} אין תחזית להציג.`);
    } finally {
      busy = false;
      refreshBtn.disabled = false;
      refreshBtn.textContent = 'עדכן תחזית';
      progress.classList.add('hidden');
      renderAll();
    }
    return ok;
  }

  // ---------- שכבות המפה וסימון שבילים ----------

  async function loadTrails(): Promise<boolean> {
    trailsError = '';
    if (inRegion) return true;
    try {
      trails = await fetchTrails(trip.lat, trip.lon);
      await putTrails(trip.id, trails);
      map?.setTrails(trails);
      return true;
    } catch (e) {
      trailsError = e instanceof TrailsError ? e.message : 'טעינת סימון השבילים נכשלה.';
      return false;
    }
  }

  let view3d = false;
  let stopFly: (() => void) | null = null;
  // טיסה בתלת־ממד לאורך המסלול המתוכנן: 20 שניות לק"מ הראשון, ועד דקה וחצי למסלול ארוך
  function toggleFly() {
    if (videoBusy) return;
    if (stopFly) { stopFly(); stopFly = null; return renderToggles(); }
    if (!map) return;
    if (!view3d) { if (!map.set3d(true)) return; view3d = true; }
    stopFly = map.flyAlong(trip.lat, trip.lon, flightMs(), (m) => { cursorM = m; renderProfile(); }, () => { stopFly = null; cursorM = null; renderProfile(); renderToggles(); });
    renderToggles();
  }
  const flightMs = () => Math.max(15000, Math.min(90000, (d.totalM / 1000) * 6000 + 14000));
  let videoBusy = false;
  const video = flightVideoControl({
    map: () => map, lat: trip.lat, lon: trip.lon, totalM: d.totalM, flightMs: flightMs(),
    title: trip.name, fileBase: trip.name.replace(/[^\w\u0590-\u05ff -]+/g, '_') || 'route',
    subtitle: `${km(d.totalM)} ק"מ${d.hasEle ? ` · עלייה ${fmt(d.ascent)} מ'` : ''} · מסלול מתוכנן`,
    prepare: () => {
      if (stopFly) { stopFly(); stopFly = null; }
      if (!map) return false;
      if (!view3d) { if (!map.set3d(true)) return false; view3d = true; }
      return true;
    },
    onBusy: (b) => { videoBusy = b; renderToggles(); },
    onProgress: (m) => { cursorM = m; renderProfile(); },
  });
  function renderToggles() {
    const cb3d = h('input', { type: 'checkbox' });
    cb3d.checked = view3d;
    cb3d.disabled = videoBusy;
    cb3d.addEventListener('change', () => {
      if (!map) { cb3d.checked = false; return; }
      if (cb3d.checked && !map.set3d(true)) { cb3d.checked = false; return; }
      if (!cb3d.checked) { stopFly?.(); stopFly = null; map.set3d(false); setTimeout(() => map?.fitRoute(), 550); }
      view3d = cb3d.checked;
      renderToggles();
    });
    const box = (label: string, key: 'hillshade' | 'contours' | 'trails' | 'slope' | 'snow') => {
      const input = h('input', { type: 'checkbox' });
      input.checked = !!settings.layers[key];
      input.addEventListener('change', async () => {
        settings.layers = { ...settings.layers, [key]: input.checked };
        await saveSettings(settings);
        map?.setLayers(settings.layers);
        if (key === 'trails' && input.checked && !trails) {
          if (navigator.onLine === false) trailsError = 'אין רשת. סימון השבילים של המסלול הזה לא נשמר.';
          else await loadTrails();
        }
        renderToggles();
      });
      return h('label', {}, input, label);
    };
    set(togglesBox, h('label', {}, cb3d, 'תלת־ממד'), h('button', { onclick: () => toggleFly() }, icon(stopFly ? 'pause' : 'play', 18), stopFly ? 'עצור טיסה' : 'טיסה לאורך המסלול'), video.button, box('תבליט', 'hillshade'), box('קווי גובה', 'contours'), box('שבילים מסומנים', 'trails'), box('שיפועים תלולים', 'slope'), box('כיסוי שלג (לוויין)', 'snow'),
      video.box, video.note,
      view3d ? h('span', { class: 'muted small' }, 'תלת־ממד: שתי אצבעות למעלה ולמטה משנות את זווית המבט. הגבהים מודגשים פי 1.5.') : null,
      settings.layers.slope ? slopeLegend() : null,
      settings.layers.trails ? h('details', { class: 'muted small' }, h('summary', {}, 'מקרא שבילים ודרכים'), waysLegend()) : null,
      settings.layers.snow ? snowLegend() : null,
      settings.layers.trails && inRegion ? h('span', { class: 'muted small' },
        regionReady ? 'שבילים מסומנים ונקודות עניין ממפת ישראל שבטלפון (OpenStreetMap). לא מאומת.' : 'שבילים מסומנים ונקודות עניין מ-OpenStreetMap, נטענים מהרשת. להורדה לטלפון: "מפות שמורות". לא מאומת.') : null,
      settings.layers.trails && trails ? h('span', { class: 'muted small' },
        `${trails.features.length} שבילים מ-OpenStreetMap, נכון ל-${fmtDayTime(trails.fetchedAt, trip.tz)}. לא מאומת.${trails.truncated ? ' הרשימה נחתכה בגלל גודלה.' : ''}`) : null,
      settings.layers.trails && trailsError ? h('span', { class: 'small', style: 'color:var(--l3)' }, trailsError) : null);
  }

  // ---------- הכנה לאופליין ----------

  let offBusy = false;
  let offAbort: AbortController | null = null;
  let offMsg = '';
  let persisted: boolean | null = null;
  let shell = { ok: false, bytes: 0, why: 'בבדיקה…' };
  const offProgress = h('div', { class: 'progress hidden' }, h('div', {}));
  const offStatus = h('p', { class: 'muted small' });

  function renderOffline() {
    const row = (state: 'ok' | 'part' | 'fail' | 'none', title: string, detail: string) =>
      h('li', { class: state }, h('span', { class: 'mark', 'aria-hidden': 'true' }, state === 'ok' ? '✓' : state === 'part' ? '!' : state === 'fail' ? '✕' : '–'),
        h('div', {}, h('b', {}, title), h('span', { class: 'muted small' }, detail)));
    const t = pack ? packTotals(pack) : null;
    const f = trip.forecast;
    const incomplete = pack ? pack.remaining + pack.failed : 0;
    const tripBytes = (trip.lat.length * 3 * 8) + (f ? JSON.stringify(f).length : 0);
    const total = shell.bytes + tripBytes + (pack ? packBytes(pack) : 0) + (trails ? JSON.stringify(trails).length : 0);
    set(offBox,
      h('h2', {}, 'אופליין'),
      h('p', { class: 'muted' }, 'שומר בטלפון את מה שצריך כדי לפתוח את המסלול בלי רשת. השאר את המסך פתוח עד סוף ההורדה.'),
      h('ul', { class: 'check' },
        row(shell.ok ? 'ok' : 'fail', 'האפליקציה', shell.ok ? fmtBytes(shell.bytes) : shell.why),
        row('ok', 'המסלול', `${fmt(trip.lat.length)} נקודות, נשמר בטלפון בלבד`),
        f ? row(Date.now() - f.fetchedAt > 6 * 3600000 ? 'part' : 'ok', 'תחזית לכל ימי הטיול',
              `${f.points.length} נקודות, נמשכה ${fmtAge(Date.now() - f.fetchedAt)} (${fmtDayTime(f.fetchedAt, trip.tz)})`)
          : row('fail', 'תחזית', 'אין תחזית שמורה'),
        regionReady && (!pack || !packTotals(pack).vector.n) ? row('ok', 'מפת האזור', 'כלולה במפת ישראל שבטלפון')
          : !pack ? row('none', 'מפת האזור', 'לא נשמרה')
          : row(incomplete ? 'part' : 'ok', 'מפת האזור', `${t!.vector.n + t!.style.n} קבצים, ${fmtBytes(t!.vector.bytes + t!.style.bytes)}, זום 6 עד 14`
              + (pack.remaining ? `. נותרו ${pack.remaining} להורדה` : '') + (pack.failed ? `. ${pack.failed} נכשלו` : '')),
        !pack ? row('none', 'תבליט וקווי גובה', 'לא נשמרו')
          : row(t!.terrain.n ? 'ok' : 'fail', 'תבליט וקווי גובה', t!.terrain.n ? `${t!.terrain.n} אריחים, ${fmtBytes(t!.terrain.bytes)}` : 'לא ירדו'),
        inRegion ? row(regionReady ? 'ok' : 'none', 'מפת ישראל: שבילים מסומנים', regionReady ? `בטלפון, נבנתה ב-${fmtDay(Date.parse(region!.builtAt), trip.tz)}. כוללת את מפת האזור כולו` : 'לא ירדה. בלי רשת לא יוצגו שבילים מסומנים. להורדה: "מפות שמורות"')
        : trails ? row(trailsError ? 'part' : 'ok', 'סימון שבילים', (trails.features.length ? `${trails.features.length} שבילים` : 'לא נמצאו שבילים מסומנים באזור') + `, נכון ל-${fmtDayTime(trails.fetchedAt, trip.tz)}` + (trailsError ? `. העדכון האחרון נכשל: ${trailsError}` : ''))
          : row(trailsError ? 'fail' : 'none', 'סימון שבילים', trailsError || 'לא נשמר'),
        !trip.flood ? row('none', 'גשם במעלה האגן', 'לא נבדק')
          : trip.flood.status === 'outside' ? row('none', 'גשם במעלה האגן', 'אין נתוני אגנים לאזור הזה')
          : row(flowSaved ? 'ok' : 'part', 'גשם במעלה האגן', `נבדק ${fmtAge(Date.now() - trip.flood.checkedAt)}, ${trip.flood.reaches.length} קטעי נחל. בלי רשת מוצגת הבדיקה השמורה`),
        row('part', 'אזהרות רשמיות', 'נשמר המצב האחרון שנקרא, עם השעה שלו. בלי רשת אין אזהרות חדשות'),
        persisted == null ? null : row(persisted ? 'ok' : 'part', 'אחסון קבוע',
          persisted ? 'הדפדפן אישר שלא ימחק את הנתונים מעצמו' : 'הדפדפן לא אישר. הנתונים עלולים להימחק אם המקום בטלפון אוזל או אם האפליקציה לא נפתחת זמן רב. התקנה למסך הבית משפרת את הסיכוי לאישור.'),
      ),
      h('p', { class: 'small' }, `סך הכול בטלפון למסלול הזה: כ-${fmtBytes(total)}.`, pack ? ` המפה עודכנה ${fmtAge(Date.now() - pack.updatedAt)}.` : ''),
      offMsg ? h('div', { class: incomplete || !pack ? 'note' : 'small' }, offMsg) : null,
      h('div', { class: 'row' },
        h('button', { class: 'primary grow', disabled: offBusy, onclick: () => prepareOffline() },
          offBusy ? 'מוריד…' : pack && pack.remaining ? 'המשך הורדה' : pack ? 'עדכן אופליין' : 'הכן לאופליין'),
        offBusy ? h('button', { onclick: () => offAbort?.abort() }, 'בטל') : null),
      offProgress, offStatus,
    );
  }

  async function prepareOffline() {
    if (offBusy) return;
    if (navigator.onLine === false) {
      offMsg = 'אין רשת כרגע. ההכנה לאופליין דורשת חיבור.';
      return renderOffline();
    }
    offBusy = true;
    offMsg = '';
    offAbort = new AbortController();
    renderOffline();
    offProgress.classList.remove('hidden');
    const bar = offProgress.firstElementChild as HTMLElement;
    bar.style.width = '2%';
    const problems: string[] = [];
    try {
      try {
        persisted = (await navigator.storage?.persist?.()) ?? false;
      } catch {
        persisted = false;
      }
      offStatus.textContent = 'מעדכן תחזית…';
      if (!(await refresh())) problems.push('התחזית לא עודכנה');
      offStatus.textContent = 'טוען סימון שבילים…';
      if (!(await loadTrails())) problems.push('סימון השבילים לא עודכן (' + trailsError.replace(/\.$/, '') + ')');
      renderToggles();
      offStatus.textContent = 'מוריד מפה…';
      const result = await downloadPack(trip, {
        previous: pack,
        skipVector: regionReady,
        signal: offAbort.signal,
        onProgress: (p) => {
          bar.style.width = `${Math.max(2, Math.round((p.done / Math.max(1, p.total)) * 100))}%`;
          offStatus.textContent = `מוריד מפה: ${p.done} מתוך ${p.total} קבצים, ${fmtBytes(p.bytes)}`;
        },
      });
      pack = result;
      await putPack(result);
      const stopReason = (result as Pack & { stopReason?: string }).stopReason;
      if (stopReason) problems.push(stopReason);
      else if (offAbort.signal.aborted) problems.push('ההורדה בוטלה');
      else if (result.remaining) problems.push(`נותרו ${result.remaining} קבצי מפה. מגבלת ההורדה של שרת המפות היא 3,000 אריחים ו-50MB להורדה אחת, לכן מסלול ארוך יורד בכמה חלקים. לחץ "המשך הורדה"`);
      if (result.failed) problems.push(`${result.failed} קבצי מפה לא ירדו. לחץ שוב כדי להשלים`);
      shell = await appShellInfo();
      if (!shell.ok) problems.push('האפליקציה עצמה עוד לא שמורה לאופליין');
    } catch (e) {
      problems.push(e instanceof PackError ? e.message : 'הורדת המפה נכשלה: ' + (e as Error).message);
    } finally {
      offBusy = false;
      offAbort = null;
      offProgress.classList.add('hidden');
      offStatus.textContent = '';
      offMsg = problems.length ? 'ההכנה לא הושלמה: ' + problems.join('. ') + '.' : 'המסלול מוכן לאופליין. מומלץ לבדוק פעם אחת במצב טיסה לפני היציאה.';
      renderOffline();
    }
  }

  // ---------- מיקום GPS ----------

  let watchId: number | null = null;
  let fix: (RouteFix & { accuracyM: number; at: number; lat0: number; lon0: number }) | null = null;
  let gpsError = '';
  let follow = true;
  let gpsTimer: ReturnType<typeof setInterval> | null = null;

  function stopGps() {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    if (gpsTimer) clearInterval(gpsTimer);
    watchId = null;
    gpsTimer = null;
    fix = null;
    map?.setPosition(null);
    if (canvas.isConnected) renderProfile();
  }
  function startGps() {
    gpsError = '';
    if (!('geolocation' in navigator)) {
      gpsError = 'הדפדפן הזה אינו תומך במיקום.';
      return renderGps();
    }
    follow = true;
    watchId = navigator.geolocation.watchPosition((pos) => {
      const { latitude, longitude, accuracy } = pos.coords;
      const near = nearestOnRoute(trip.lat, trip.lon, d.dist, latitude, longitude, fix?.alongM);
      if (!near) return;
      fix = { ...near, accuracyM: accuracy, at: pos.timestamp || Date.now(), lat0: latitude, lon0: longitude };
      gpsError = '';
      map?.setPosition({ lat: latitude, lon: longitude, accuracyM: accuracy, onRoute: near.offM > 15 ? { lat: near.lat, lon: near.lon } : null }, follow);
      follow = false;
      renderGps();
      renderProfile();
    }, (err) => {
      gpsError = err.code === 1 ? 'אין הרשאת מיקום. אשר לאתר גישה למיקום בהגדרות הטלפון ונסה שוב.'
        : err.code === 3 ? 'לא התקבל מיקום בזמן. נסה במקום פתוח לשמיים.' : 'המיקום אינו זמין כרגע.';
      renderGps();
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
    gpsTimer = setInterval(renderGps, 20000);
    renderGps();
  }
  function renderGps() {
    const on = watchId != null;
    const cell = (value: string, label: string) => h('div', {}, h('b', { class: 'gps-big' }, num(value)), h('span', {}, label));
    let body: (Node | null)[] = [];
    if (on && fix) {
      const now = Date.now();
      const far = fix.offM > Math.max(75, 2 * fix.accuracyM);
      const started = now >= trip.plan.departUtc;
      const end = started ? updatedEnd(now, fix.alongM, d.arriveAt, d.timeline.endUtc) : d.timeline.endUtc;
      const delayMin = Math.round((now - d.arriveAt(fix.alongM)) / 60000);
      const ageS = Math.round((now - fix.at) / 1000);
      body = [
        h('div', { class: 'gps-grid' },
          cell(fix.offM < 1000 ? `${Math.round(fix.offM)} מ׳` : `${(fix.offM / 1000).toFixed(1)} ק"מ`, far ? 'מרחק מהמסלול: מחוץ למסלול' : 'מרחק מהמסלול'),
          cell(`${km(fix.alongM)} / ${km(d.totalM)} ק"מ`, 'מיקום לאורך המסלול'),
          cell(fmtTime(end, trip.tz), started ? 'שעת סיום מעודכנת' : 'שעת סיום לפי התוכנית'),
          cell(`±${Math.round(fix.accuracyM)} מ׳`, 'דיוק המיקום')),
        started && Math.abs(delayMin) >= 5 ? h('p', {}, delayMin > 0 ? `מאחר בכ-${fmtDuration(delayMin * 60000)} לעומת התוכנית.` : `מקדים בכ-${fmtDuration(-delayMin * 60000)} לעומת התוכנית.`) : null,
        far ? h('div', { class: 'note' }, 'אתה רחוק מהמסלול. שעת הסיום מחושבת מהנקודה הקרובה במסלול ואינה כוללת את הדרך אליה.') : null,
        ageS > 60 ? h('div', { class: 'note' }, `המיקום לא התעדכן כבר ${fmtDuration(ageS * 1000)}.`) : null,
        h('p', { class: 'muted small' }, num(`${fix.lat0.toFixed(5)}, ${fix.lon0.toFixed(5)}`), ` · נמדד ב-${fmtTime(fix.at, trip.tz)}. שעת הסיום מניחה את הקצב שבתוכנית מכאן והלאה.`),
      ];
    } else if (on) {
      body = [h('p', {}, 'מחפש מיקום…')];
    }
    set(gpsBox,
      h('h2', {}, 'המיקום שלי'),
      gpsError ? h('div', { class: 'err', role: 'alert' }, gpsError) : null,
      ...body,
      h('div', { class: 'row' },
        on ? h('button', { class: 'grow', onclick: () => { stopGps(); renderGps(); } }, 'הפסק מיקום')
          : h('button', { class: 'primary grow', onclick: startGps }, 'הצג את המיקום שלי'),
        on && fix ? h('button', { onclick: () => map?.setPosition({ lat: fix!.lat0, lon: fix!.lon0, accuracyM: fix!.accuracyM, onRoute: fix!.offM > 15 ? { lat: fix!.lat, lon: fix!.lon } : null }, true) }, 'מרכז במפה') : null),
      h('p', { class: 'muted small', style: 'margin-top:8px' }, 'המיקום מתעדכן רק כשהאפליקציה פתוחה והמסך דלוק, ואינו נשלח לשום מקום.'),
    );
  }

  // הודעת דילול זניח שנשמרה בטיולים שיובאו בגרסה מוקדמת אינה מוצגת
  const shownWarnings = trip.warnings.filter((w) => {
    const m = w.match(/^המסלול דולל מ-([\d,]+) ל-([\d,]+) /);
    return !m || Number(m[2].replace(/,/g, '')) < Number(m[1].replace(/,/g, '')) * 0.9;
  });
  const legend = h('div', { class: 'legend' },
    ...LEVEL_NAMES.map((n, i) => h('span', {}, h('i', { style: `background:${LEVEL_COLORS[i]}` }), i === 0 ? 'בלי חריגה' : n)),
    h('span', {}, h('i', { style: `background:${MISSING_COLOR}` }), 'אין נתונים'));

  // לשוניות: המסך מחולק לארבעה חלקים במקום גלילה ארוכה אחת. הסיכום ואזהרת הגשם באגן נשארים מעל, גלויים תמיד.
  const manageRow = h('div', { class: 'row', style: 'margin-bottom:12px' },
      h('button', { class: 'grow', onclick: async () => {
        const name = prompt('שם הטיול:', trip.name)?.trim();
        if (!name) return;
        trip.name = name.slice(0, 80);
        await putTrip(trip);
        route();
      } }, 'שנה שם'),
      h('button', { class: 'grow', onclick: async () => {
        const names = folderNames(await listTrips());
        const list = names.length ? `תיקיות קיימות: ${names.join(', ')}.\n` : '';
        const ans = prompt(`${list}שם התיקייה לטיול הזה (שם חדש יוצר תיקייה; ריק = בלי תיקייה):`, trip.folder ?? '');
        if (ans === null) return;
        trip.folder = cleanFolder(ans) || undefined;
        await putTrip(trip);
        route();
      } }, trip.folder ? [icon('folder', 20), trip.folder] : 'העבר לתיקייה'),
      h('button', { class: 'grow', onclick: async () => {
        if (!confirm('להפוך את כיוון המסלול? נקודת הסיום תהפוך להתחלה. התחזית השמורה תימחק, וצריך יהיה ללחוץ "עדכן תחזית" מחדש.')) return;
        await putTrip(reverseTrip(trip));
        route();
      } }, 'הפוך כיוון'),
      h('button', { class: 'danger grow', onclick: async () => {
        if (!confirm(`למחוק את "${trip.name}" מהטלפון, כולל המפה השמורה שלו?`)) return;
        await removeTripData(trip.id);
        await deleteTrip(trip.id);
        location.hash = '#/trips';
      } }, 'מחק טיול'));
  const panes: { id: string; label: string; el: HTMLElement }[] = [
    { id: 'route', label: 'מסלול', el: h('div', { class: 'tabpane' },
      mapNote, mapWrap, wxPanel, legend, togglesBox,
      aerialButton(() => { if (!map) return null; const c = map.center(); return { lat: c[0], lon: c[1], zoom: map.zoom() }; }),
      statsBox,
      h('div', { class: 'card' }, h('h2', {}, 'פרופיל גובה'), canvas, d.hasEle ? effortLegend() : null, readout),
      gpsBox, manageRow) },
    { id: 'wx', label: 'תחזית', el: h('div', { class: 'tabpane' },
      israel ? alertsCard() : null, israel ? firingZoneCard() : null,
      shownWarnings.length ? h('div', { class: 'note' }, ...shownWarnings.map((w) => h('div', {}, w))) : null,
      planBox, refreshBtn, progress, h('div', { style: 'height:12px' }), forecastBox, sourceBox) },
    { id: 'plan', label: 'תכנון', el: h('div', { class: 'tabpane' }, planningBox) },
    { id: 'share', label: 'שיתוף ואופליין', el: h('div', { class: 'tabpane' }, shareBox, h('div', { style: 'height:12px' }), offBox) },
  ];
  const tabBtns = panes.map((pn) => h('button', { class: 'tab', role: 'tab', id: `tab-${pn.id}`, 'aria-controls': `pane-${pn.id}`, onclick: () => showTab(pn.id) }, pn.label));
  panes.forEach((pn) => { pn.el.id = `pane-${pn.id}`; pn.el.setAttribute('role', 'tabpanel'); pn.el.setAttribute('aria-labelledby', `tab-${pn.id}`); });
  function showTab(id: string) {
    if (!panes.some((pn) => pn.id === id)) id = 'route';
    sessionStorage.setItem('tw-trip-tab', id);
    panes.forEach((pn, n) => {
      const on = pn.id === id;
      pn.el.classList.toggle('hidden', !on);
      tabBtns[n].classList.toggle('on', on);
      tabBtns[n].setAttribute('aria-selected', String(on));
    });
    // המפה ופרופיל הגובה מודדים את עצמם רק כשהם גלויים
    requestAnimationFrame(() => dispatchEvent(new Event('resize')));
  }
  // נקודה על לשונית התחזית כשיש בה אזהרה או תקלה, כדי שלא תוסתר מאחורי לשונית סגורה
  const wxPane = panes[1].el, wxTab = tabBtns[1];
  const markWx = () => wxTab.classList.toggle('alert', !!wxPane.querySelector('.err, .lv2, .lv3, [role=alert]'));
  new MutationObserver(markWx).observe(wxPane, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });

  set(app,
    topBar(trip.name, true),
    h('a', { class: 'btn primary block', href: `#/nav/${trip.id}`, style: 'margin-bottom:12px' }, 'התחל ניווט'),
    bannerBox, floodBox, msgBox,
    h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'חלקי מסך הטיול' }, ...tabBtns),
    ...panes.map((pn) => pn.el),
    credits(),
  );
  renderAll();
  renderToggles();
  renderOffline();
  renderGps();
  showTab(sessionStorage.getItem('tw-trip-tab') ?? 'route');
  markWx();
  hasFlowGrid(regionBaseUrl()).then((v) => { flowSaved = v; if (alive) renderOffline(); }).catch(() => {});
  appShellInfo().then((info) => { shell = info; if (alive) renderOffline(); });
  navigator.storage?.persisted?.().then((v) => { persisted = v; if (alive) renderOffline(); }).catch(() => {});

  const onResize = () => renderProfile();
  window.addEventListener('resize', onResize);
  let alive = true;
  cleanup = () => {
    alive = false;
    window.removeEventListener('resize', onResize);
    offAbort?.abort();
    stopGps();
    video.cancel();
    stopFly?.();
    radarCtl.dispose();
    map?.destroy();
  };
  const mapFail = (text: string) => set(mapEl, h('div', { class: 'mapfail muted' }, text));
  try {
    const { createMap } = await import('./map');
    if (!alive) return;
    const created = await createMap(mapEl, trip, d, settings.layers, mapFail, (text) => set(mapNote, h('div', { class: 'note' }, text)));
    // מתג שכבה שסומן בזמן שהמפה נטענה: מחילים את ההגדרות העדכניות
    created?.setLayers(settings.layers);
    if (!alive) return void created?.destroy();
    map = created;
    map?.setRisk(a?.points ?? null);
    map?.setTrails(trails);
  } catch {
    mapFail('המפה לא נטענה במכשיר הזה. המסלול והתחזית מוצגים בלי מפה.');
  }
}

// ---------- מפות שמורות ----------

async function viewMaps() {
  const packs = (await listPacks().catch(() => [] as Pack[])).sort((a, b) => b.updatedAt - a.updatedAt);
  const trips = new Map((await listTrips()).map((t) => [t.id, t]));
  let usage = '';
  try {
    const est = await navigator.storage?.estimate?.();
    const persisted = await navigator.storage?.persisted?.();
    if (est?.usage != null) usage = `האפליקציה תופסת כ-${fmtBytes(est.usage)} בטלפון` + (est.quota ? ` מתוך ${fmtBytes(est.quota)} שהדפדפן מקצה לה` : '') + `. אחסון קבוע: ${persisted ? 'אושר' : 'לא אושר'}.`;
  } catch {
    /* אין נתוני אחסון בדפדפן הזה */
  }
  const regionBox = h('div', { class: 'card' });
  let regionState = (await getRegion(REGION).catch(() => undefined)) ?? null;
  let manifest: RegionManifest | null = null;
  let regionMsg = '';
  let regionBusy = false;
  let regionAbort: AbortController | null = null;
  const bar = h('div', { class: 'progress hidden' }, h('div', {}));
  const barText = h('p', { class: 'muted small' });
  const renderRegion = () => {
    const done = regionComplete(regionState);
    const partial = !done && regionBytesDone(regionState) > 0;
    const total = manifest ? manifest.files.base.bytes + manifest.files.trails.bytes : Object.values(regionState?.files ?? {}).reduce((a, f) => a + f!.bytes, 0);
    const newer = !!(manifest && regionState && done && manifest.builtAt !== regionState.builtAt);
    const date = (iso: string) => new Date(iso).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: 'numeric' });
    set(regionBox,
      h('h2', {}, 'מפת ישראל'),
      h('p', { class: 'muted' }, 'כל הארץ בקובץ אחד: שבילים, דרכי עפר, סימון שבילים, מעיינות, חניונים ופסגות. זמינה בלי רשת.'),
      h('p', {},
        done ? `בטלפון · ${fmtBytes(total)} · נבנתה ב-${date(regionState!.builtAt)}` + (newer ? ` · יש גרסה חדשה מ-${date(manifest!.builtAt)}` : '')
          : partial ? `ירדו ${fmtBytes(regionBytesDone(regionState))} מתוך ${fmtBytes(total)}`
          : manifest ? `לא ירדה · ${fmtBytes(total)} · נבנתה ב-${date(manifest.builtAt)}` : 'לא ירדה'),
      regionMsg ? h('div', { class: 'note' }, regionMsg) : null,
      h('div', { class: 'row' },
        !done || newer ? h('button', { class: 'primary grow', disabled: regionBusy, onclick: () => runRegion() }, regionBusy ? 'מוריד…' : newer ? 'עדכן מפה' : partial ? 'המשך הורדה' : 'הורד לטלפון') : null,
        regionBusy ? h('button', { onclick: () => regionAbort?.abort() }, 'עצור') : null,
        regionState && !regionBusy ? h('button', { class: 'danger', onclick: async () => {
          if (!confirm('למחוק את מפת ישראל מהטלפון?')) return;
          await chunkStore.deletePrefix(REGION + '/');
          await deleteRegion(REGION);
          regionState = null;
          regionMsg = '';
          renderRegion();
        } }, 'מחק') : null),
      bar, barText,
      h('p', { class: 'muted small', style: 'margin-top:8px' }, 'הנתונים מ-OpenStreetMap (ODbL) ואינם מאומתים. הקובץ מתעדכן פעם בחודש. תבליט וקווי גובה נשמרים לכל מסלול ב"הכן לאופליין". עדיף להוריד ב-Wi-Fi.'),
    );
  };
  const runRegion = async () => {
    if (regionBusy) return;
    if (navigator.onLine === false) { regionMsg = 'אין רשת כרגע.'; return renderRegion(); }
    regionBusy = true;
    regionMsg = '';
    regionAbort = new AbortController();
    renderRegion();
    bar.classList.remove('hidden');
    const fill = bar.firstElementChild as HTMLElement;
    try {
      await navigator.storage?.persist?.().catch(() => false);
      manifest = await fetchManifest(regionBaseUrl());
      regionState = await downloadRegion(regionBaseUrl(), manifest, regionState, {
        store: chunkStore, signal: regionAbort.signal,
        save: async (st: RegionState) => { regionState = st; await putRegion(st); },
        onProgress: (p) => {
          fill.style.width = `${Math.round((p.doneBytes / p.totalBytes) * 100)}%`;
          barText.textContent = `${fmtBytes(p.doneBytes)} מתוך ${fmtBytes(p.totalBytes)}`;
        },
      });
      barText.textContent = 'שומר גופנים וסמלים…';
      const assets = await downloadStyleAssets({ signal: regionAbort.signal });
      regionMsg = assets.failed ? `המפה ירדה, אבל ${assets.failed} קובצי גופנים וסמלים לא נשמרו. לחץ שוב כדי להשלים.` : 'מפת ישראל בטלפון ומוכנה לשימוש בלי רשת.';
      if (assets.failed && regionState) { regionState = { ...regionState, builtAt: regionState.builtAt }; }
    } catch (e) {
      regionState = (await getRegion(REGION).catch(() => undefined)) ?? regionState;
      regionMsg = e instanceof RegionError || e instanceof PackError ? e.message : 'ההורדה נכשלה: ' + (e as Error).message;
    } finally {
      regionBusy = false;
      regionAbort = null;
      bar.classList.add('hidden');
      barText.textContent = '';
      renderRegion();
    }
  };
  renderRegion();
  if (import.meta.env.PROD && navigator.onLine !== false) {
    fetchManifest(regionBaseUrl()).then((m) => { manifest = m; renderRegion(); }).catch((e) => { if (!regionState) { regionMsg = (e as Error).message; renderRegion(); } });
  }
  // מפות נוספות (חו"ל): רדום עד שתוגדר כתובת קטלוג
  const extraBase = regionsBase();
  const extra = extraBase ? regionsSection(extraBase) : null;
  cleanup = () => { regionAbort?.abort(); extra?.dispose(); };

  set(app,
    topBar('מפות שמורות', true),
    regionBox,
    extra?.el ?? null,
    h('h2', {}, 'מפות לפי מסלול'),
    h('p', { class: 'muted' }, 'מפות שנשמרו לכל מסלול ב"הכן לאופליין", כולל תבליט וקווי גובה. כאן אפשר לפתוח, לשנות שם ולמחוק.'),
    packs.length === 0 ? h('p', {}, 'עדיין לא נשמרה מפה למסלול.') : null,
    ...packs.map((p) => {
      const t = packTotals(p);
      const trip = trips.get(p.tripId);
      return h('div', { class: 'card' },
        h('b', {}, p.name),
        h('div', { class: 'muted' }, `${t.vector.n + t.style.n + t.terrain.n} קבצים · ${fmtBytes(packBytes(p))} · עודכנה ${fmtAge(Date.now() - p.updatedAt)}`,
          p.remaining + p.failed ? ` · חסרים ${p.remaining + p.failed} קבצים` : ''),
        trip ? null : h('div', { class: 'small', style: 'color:var(--l3)' }, 'המסלול של המפה הזו נמחק.'),
        h('div', { class: 'row', style: 'margin-top:8px' },
          trip ? h('a', { class: 'btn primary grow', href: `#/trip/${p.tripId}` }, 'פתח') : null,
          h('button', { class: 'grow', onclick: async () => {
            const name = prompt('שם המפה:', p.name)?.trim();
            if (!name) return;
            await putPack({ ...p, name: name.slice(0, 80) });
            viewMaps();
          } }, 'שנה שם'),
          h('button', { class: 'danger grow', onclick: async () => {
            if (!confirm(`למחוק את המפה השמורה "${p.name}"? המסלול והתחזית יישארו.`)) return;
            await removePackFiles(p, packs);
            await deletePack(p.tripId);
            viewMaps();
          } }, 'מחק')));
    }),
    usage ? h('p', { class: 'muted small' }, usage) : null,
    credits(),
  );
}

// ---------- הגדרות ----------

async function viewSettings() {
  const msg = h('div', {});
  const s = structuredClone(settings);
  const theme = h('select', {},
    ...([['auto', 'לפי המכשיר'], ['light', 'בהיר (לשמש)'], ['dark', 'לילה']] as const).map(([v, t]) => h('option', { value: v, selected: s.theme === v }, t)));
  const speed = h('input', { type: 'number', inputmode: 'decimal', min: '1', max: '12', step: '0.1', value: s.speedKmh });
  const ascent = h('input', { type: 'number', inputmode: 'numeric', min: '100', max: '2000', step: '10', value: s.ascentMPerH });
  const step = h('input', { type: 'number', inputmode: 'decimal', min: '1', max: '10', step: '0.5', value: s.stepKm });
  const thInputs: Partial<Record<keyof Thresholds, HTMLInputElement[]>> = {};
  const thCards = THRESHOLD_INFO.map((info) => {
    const values = s.thresholds[info.key] as number[];
    const inputs = values.map((v, i) => h('input', { type: 'number', inputmode: 'decimal', step: 'any', value: v, 'aria-label': `${info.label}: ${LEVEL_NAMES[i + 1]}` }));
    thInputs[info.key] = inputs;
    return h('div', { class: 'card' },
      h('b', {}, info.label + (info.unit ? ` (${info.unit})` : '')),
      h('div', { class: 'grid3', style: 'margin:6px 0' }, ...inputs.map((inp, i) => h('label', {}, h('span', {}, LEVEL_NAMES[i + 1]), inp))),
      h('p', { class: 'muted small' }, 'מקור: ' + info.source));
  });
  const conf = {
    lowConfDays: h('input', { type: 'number', step: '1', min: '1', value: s.thresholds.lowConfDays }),
    spreadTemp: h('input', { type: 'number', step: '1', min: '1', value: s.thresholds.spreadTemp }),
    spreadGust: h('input', { type: 'number', step: '1', min: '1', value: s.thresholds.spreadGust }),
  };
  const save = async () => {
    s.theme = theme.value as Settings['theme'];
    s.speedKmh = Math.min(12, Math.max(1, Number(speed.value) || 4));
    s.ascentMPerH = Math.min(2000, Math.max(100, Number(ascent.value) || 600));
    s.stepKm = Math.min(10, Math.max(1, Number(step.value) || 2));
    for (const info of THRESHOLD_INFO) {
      const vals = thInputs[info.key]!.map((i) => Number(i.value));
      if (vals.some((v) => !Number.isFinite(v))) return set(msg, h('div', { class: 'err' }, `ערך לא תקין בסף "${info.label}".`));
      const desc = info.key === 'windChill';
      if (vals.some((v, i) => i > 0 && (desc ? v >= vals[i - 1] : v <= vals[i - 1]))) {
        return set(msg, h('div', { class: 'err' }, `הספים של "${info.label}" צריכים להיות ${desc ? 'בסדר יורד' : 'בסדר עולה'}.`));
      }
      (s.thresholds[info.key] as number[]) = vals;
    }
    s.thresholds.lowConfDays = Number(conf.lowConfDays.value) || 5;
    s.thresholds.spreadTemp = Number(conf.spreadTemp.value) || 5;
    s.thresholds.spreadGust = Number(conf.spreadGust.value) || 25;
    settings = s;
    await saveSettings(settings);
    applyTheme();
    set(msg, h('div', { class: 'note' }, 'ההגדרות נשמרו.'));
    scrollTo(0, 0);
  };
  const importInput = h('input', { type: 'file', accept: '.json,application/json', class: 'hidden' });
  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    try {
      const r = await importBackup(await readFile(file));
      if (r.settings) { settings = r.settings; await saveSettings(settings); applyTheme(); }
      set(msg, h('div', { class: 'note' }, `יובאו ${r.trips} טיולים.`));
    } catch (e) {
      set(msg, h('div', { class: 'err' }, (e as Error).message));
    }
    scrollTo(0, 0);
  });
  set(app, 
    topBar('הגדרות', true), msg,
    h('div', { class: 'card' }, h('h2', {}, 'תצוגה'), h('label', {}, h('span', {}, 'ערכת צבעים'), theme)),
    h('div', { class: 'card' }, h('h2', {}, 'ברירות מחדל למסלול חדש'),
      h('div', { class: 'grid3' },
        h('label', {}, h('span', {}, 'קצב, קמ"ש'), speed),
        h('label', {}, h('span', {}, 'טיפוס, מ׳ לשעה'), ascent),
        h('label', {}, h('span', {}, 'נקודת תחזית כל ק"מ'), step)),
      h('p', { class: 'muted small', style: 'margin-top:6px' }, 'מרווח קטן יותר בין נקודות התחזית צורך יותר נתונים ויותר ממכסת הקריאות היומית של Open-Meteo.')),
    h('h2', {}, 'ספי סיכון'),
    h('p', { class: 'muted' }, 'הספים קובעים את צבע המסלול ואת משפט הסיכום. אפשר לשנות אותם; לצד כל סף מצוין מאיפה נלקח.'),
    ...thCards,
    h('div', { class: 'card' }, h('b', {}, 'ודאות נמוכה'),
      h('div', { class: 'grid3', style: 'margin:6px 0' },
        h('label', {}, h('span', {}, 'טווח, ימים'), conf.lowConfDays),
        h('label', {}, h('span', {}, 'פער טמפ׳, °C'), conf.spreadTemp),
        h('label', {}, h('span', {}, 'פער משבים, קמ"ש'), conf.spreadGust)),
      h('p', { class: 'muted small' }, 'ספים של האפליקציה, לא תקן. מעל 5 ימים הדיוק יורד, ופער גדול בין המודלים מעיד שהתחזית אינה יציבה.')),
    h('div', { class: 'row' },
      h('button', { class: 'primary grow', onclick: save }, 'שמור הגדרות'),
      h('button', { onclick: async () => { settings = structuredClone(DEFAULT_SETTINGS); await saveSettings(settings); applyTheme(); viewSettings(); } }, 'אפס')),
    alertsSettingsCard(),
    syncSettingsCard(),
    h('div', { class: 'card', style: 'margin-top:12px' }, h('h2', {}, 'גיבוי'),
      h('p', { class: 'muted' }, 'הטיולים נשמרים במכשיר הזה, ו-iOS עלול למחוק אותם אם האפליקציה לא נפתחת זמן רב. כדאי לייצא גיבוי.'),
      h('div', { class: 'row' },
        h('button', { class: 'grow', onclick: async () => download(`trekweather-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await exportBackup(settings))) }, 'ייצוא גיבוי'),
        h('button', { class: 'grow', onclick: () => importInput.click() }, 'ייבוא גיבוי'), importInput)),
    h('div', { class: 'card' }, h('h2', {}, 'פרטיות'),
      h('p', { class: 'muted' }, 'אין חשבון משתמש. המסלולים נשמרים במכשיר. אם הפעלת סנכרון בין מכשירים, הם נשמרים גם בשירות שבחשבון ה-Cloudflare שלך, מוצפנים במפתח שנמצא רק במכשירים שלך. כדי לקבל תחזית נשלחות קואורדינטות של נקודות לאורך המסלול ל-Open-Meteo, והמפה מבקשת אריחים של אזור המסלול מ-OpenFreeMap ומ-Mapterhorn (תבליט). סימון השבילים מבקש מ-Overpass API את השבילים במלבן שסביב המסלול. לשרתי המפות נשלחת גם כתובת האפליקציה, כדי לזהות אותה כנדרש בתנאי השימוש שלהם. המיקום שלך מ-GPS נשאר בטלפון. אין דרך לקבל תחזית או מפה בלי הבקשות האלה.')),
    credits(),
  );
}

// ---------- ניתוב ----------

let navSeq = 0;
let routedOnce = false;
async function route() {
  navSeq++;
  cleanup?.();
  cleanup = null;
  const hash = location.hash || '#/';
  scrollTo(0, 0);
  try {
    const m = hash.match(/^#\/trip\/([\w-]+)$/);
    const n = hash.match(/^#\/nav\/([\w-]+)$/);
    const tk = hash.match(/^#\/track\/([\w-]+)$/);
    // זוכרים איזה ניווט פתוח; מעבר יזום למפה החופשית מבטל את הזיכרון
    try {
      if (n) localStorage.setItem(NAV_ACTIVE_KEY, navActiveValue(n[1], Date.now()));
      else if (hash === '#/' && routedOnce) localStorage.removeItem(NAV_ACTIVE_KEY);
    } catch { /* אחסון חסום */ }
    routedOnce = true;
    if (m) await viewTrip(m[1]);
    else if (tk) {
      const seq = ++navSeq;
      const dispose = await (await import('./trackview')).viewTrack(app, tk[1], settings, (title) => topBar(title, true));
      if (seq === navSeq && location.hash === hash) cleanup = dispose; else dispose();
    }
    else if (hash === '#/settings') await viewSettings();
    else if (hash === '#/maps') await viewMaps();
    else if (hash === '#/trips') await viewHome();
    else if (hash === '#/sos') cleanup = (await import('./sosview')).viewSos(app);
    else if (hash === '#/plan') {
      const { viewPlan } = await import('./planview');
      const seq = ++navSeq;
      const dispose = await viewPlan({ app, settings });
      if (seq === navSeq && location.hash === hash) cleanup = dispose;
      else dispose();
    }
    else {
      // המסך הראשי הוא המפה: ניווט לאורך מסלול, או מפה חופשית
      const { viewNav } = await import('./navview');
      const seq = ++navSeq;
      const dispose = await viewNav({ app, settings, saveSettings, tripId: n ? n[1] : null, reload: () => void route() });
      // אם המשתמש עבר מסך בזמן הטעינה, סוגרים מיד את הניווט שנטען
      if (seq === navSeq && (location.hash || '#/') === hash) cleanup = dispose;
      else dispose();
    }
  } catch (e) {
    // אחרי עדכון גרסה, דף ישן מבקש קובצי קוד שכבר אינם קיימים. טעינה מחדש אחת מביאה את הגרסה החדשה.
    const stale = /module script|dynamically imported module|Failed to fetch|error loading/i.test((e as Error).message ?? '');
    let tried = true;
    try { tried = sessionStorage.getItem('tw-reloaded') === VERSION; if (stale && !tried) sessionStorage.setItem('tw-reloaded', VERSION); } catch { /* אחסון חסום: לא טוענים מחדש, כדי לא להיכנס ללולאה */ }
    if (stale && !tried && navigator.onLine) { location.reload(); return; }
    set(app, topBar('TrekWeather', true), h('div', { class: 'err', role: 'alert' }, stale ? 'קובצי האפליקציה לא נטענו, כנראה אחרי עדכון גרסה או בלי רשת. ' : 'אירעה תקלה בטעינת המסך: ' + (e as Error).message),
      stale ? h('button', { class: 'primary block', onclick: () => location.reload() }, 'טען מחדש') : null);
  }
}

const netBar = h('div', { class: 'netbar hidden', role: 'status' }, 'אין רשת. מוצגים נתונים שמורים.');
document.body.prepend(netBar);
const updateNet = () => netBar.classList.toggle('hidden', navigator.onLine !== false);
window.addEventListener('online', updateNet);
window.addEventListener('offline', updateNet);
updateNet();

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  const hadController = !!navigator.serviceWorker.controller;
  let shown = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || shown) return;
    shown = true;
    document.body.append(h('div', { class: 'updatebar', role: 'status' }, 'הותקנה גרסה חדשה של האפליקציה.',
      h('button', { onclick: () => location.reload() }, 'טען מחדש')));
  });
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

(async () => {
  settings = await loadSettings();
  applyTheme();
  takePairLink();
  startAutoSync({
    removeTripData,
    onSettings: async () => { settings = await loadSettings(); applyTheme(); },
    // רשימת הטיולים מתרעננת כשהגיע משהו ממכשיר אחר; מסכים אחרים אינם מופרעים באמצע
    onChanged: () => { if (location.hash === '#/trips') void route(); },
  });
  // אם הטלפון סגר את הדף בזמן ניווט (מסך כבוי, כיס), חוזרים לאותו ניווט במקום למפה ריקה
  try {
    const id = resumeNavId(localStorage.getItem(NAV_ACTIVE_KEY), Date.now());
    if (id && (location.hash === '' || location.hash === '#/') && (await getTrip(id))) history.replaceState(null, '', `#/nav/${id}`);
  } catch { /* אחסון חסום: נפתח כרגיל */ }
  document.addEventListener('visibilitychange', () => {
    const n = /^#\/nav\/([\w-]+)$/.exec(location.hash);
    if (n && document.visibilityState === 'visible') try { localStorage.setItem(NAV_ACTIVE_KEY, navActiveValue(n[1], Date.now())); } catch { /* אחסון חסום */ }
  });
  window.addEventListener('hashchange', route);
  await route();
})();
