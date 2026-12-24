import './style.css';
import type { Trip } from './types';
import { h, set, num, fmt, km, readFile, download } from './dom';
import { GpxError, MAX_GPX_CHARS, parseGpx } from './gpx';
import { derive, elevationRequestIndices, tripFromGpx, type Derived } from './route';
import { cumulativeDistance, fillElevation, smoothElevation } from './geo';
import { calibrate } from './pace';
import { fetchElevations, fetchForecast, ForecastError, type FetchPoint } from './openmeteo';
import { assess, LEVEL_NAMES, type Assessment, type PointAssessment, type Stat } from './assess';
import { DEFAULT_SETTINGS, modelLabel, THRESHOLD_INFO, type Settings, type Thresholds } from './settings';
import { deleteTrip, exportBackup, getTrip, importBackup, listTrips, loadSettings, putTrip, saveSettings } from './store';
import { fmtAge, fmtDay, fmtDayTime, fmtDuration, fmtTime, fromInputs, inputValues } from './tz';
import { windDirName } from './meteo';
import { drawProfile } from './profile';
import { LEVEL_COLORS, MISSING_COLOR, riskSegments } from './segments';
import type { RouteMap } from './map';

const VERSION = '0.1.0 (שלב 1)';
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
      h('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, 'OpenStreetMap'), '.'),
    h('p', {}, 'התחזית היא הערכה ואינה תחליף לשיקול דעת, לאזהרות רשמיות ולבדיקה בשטח. לשימוש אישי, לא מסחרי.'),
    h('p', {}, `TrekWeather ${VERSION}`),
  );
}

function topBar(title: string, back: boolean) {
  return h('div', { class: 'top' },
    back ? h('a', { class: 'btn icon', href: '#/', 'aria-label': 'חזרה לרשימת הטיולים' }, '→') : null,
    h('h1', {}, title),
    h('a', { class: 'btn icon', href: '#/settings', 'aria-label': 'הגדרות' }, '⚙'),
  );
}

// ---------- מסך הבית ----------

async function viewHome() {
  const trips = (await listTrips()).sort((a, b) => b.createdAt - a.createdAt);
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
  set(app, 
    topBar('TrekWeather', false),
    msg,
    h('button', { class: 'primary block', onclick: () => fileInput.click() }, 'טען מסלול GPX'),
    fileInput,
    h('p', { class: 'muted', style: 'margin-top:8px' }, 'המסלול נשמר רק בטלפון הזה. לצורך התחזית והמפה נשלחות נקודות לאורך המסלול ל-Open-Meteo ולשרת המפות.'),
    h('h2', { style: 'margin-top:16px' }, 'הטיולים שלי'),
    trips.length === 0 ? h('p', { class: 'muted' }, 'עדיין לא נטען מסלול.') : null,
    ...trips.map((t) => {
      const d = derive(t, settings);
      return h('a', { class: 'card trip-link', href: `#/trip/${t.id}` },
        h('b', {}, t.name),
        h('div', { class: 'muted' }, num(`${km(d.totalM)} ק"מ`), d.hasEle ? [' · ', num(`↑${fmt(d.ascent)} מ׳`)] : null, ' · יציאה ', fmtDayTime(t.plan.departUtc, t.tz),
          t.forecast ? ` · תחזית ${fmtAge(Date.now() - t.forecast.fetchedAt)}` : ' · אין תחזית'));
    }),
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

  const bannerBox = h('div', {});
  const msgBox = h('div', {});
  const mapEl = h('div', { id: 'map', dir: 'ltr' });
  const statsBox = h('div', { class: 'card' });
  const canvas = h('canvas', { class: 'profile', role: 'img', 'aria-label': 'פרופיל גובה של המסלול' });
  const readout = h('div', { class: 'readout' }, 'גע בפרופיל כדי לראות גובה ושעת הגעה בנקודה.');
  const planBox = h('div', { class: 'card' });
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
    set(bannerBox, 
      h('div', { class: `banner ${allMissing ? 'lvx' : 'lv' + a.level}`, role: 'status' }, a.summary,
        h('div', { class: 'sub' }, `התחזית נמשכה ${fmtAge(age)} (${fmtDayTime(trip.forecast.fetchedAt, trip.tz)}).`,
          stale ? ' הנתונים ישנים, מומלץ לעדכן.' : '', ' השעות בשעון המקומי של המסלול.')),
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
    toDist = drawProfile(canvas, d, a ? bands() : [], cursorM);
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
      h('p', { class: 'muted' }, 'הטמפרטורה מותאמת לגובה הנקודה במסלול. הרוח בגובה 10 מ׳ מעל פני השטח של המודל, שבהרים חלק יותר מהשטח האמיתי; ברכסים ובפסגות הרוח בפועל חזקה יותר.'),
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
      h('button', { class: 'icon', 'aria-label': 'הסר הפסקה', onclick: (e: Event) => (e.currentTarget as HTMLElement).parentElement!.remove() }, '✕')));
    const addNight = (kmV: number | '', resume: string) => nightsBox.append(h('div', { class: 'list-item' },
      h('input', { type: 'number', inputmode: 'decimal', min: '0', step: '0.1', placeholder: 'בק"מ', value: kmV, 'aria-label': 'לינה בק"מ' }),
      h('input', { type: 'time', value: resume, 'aria-label': 'שעת יציאה למחרת' }),
      h('button', { class: 'icon', 'aria-label': 'הסר לינה', onclick: (e: Event) => (e.currentTarget as HTMLElement).parentElement!.remove() }, '✕')));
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

  function renderAll() {
    recompute();
    renderBanner();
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

  async function refresh() {
    if (busy) return;
    busy = true;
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
      await putTrip(trip);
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
  }

  // הודעת דילול זניח שנשמרה בטיולים שיובאו בגרסה מוקדמת אינה מוצגת
  const shownWarnings = trip.warnings.filter((w) => {
    const m = w.match(/^המסלול דולל מ-([\d,]+) ל-([\d,]+) /);
    return !m || Number(m[2].replace(/,/g, '')) < Number(m[1].replace(/,/g, '')) * 0.9;
  });
  const legend = h('div', { class: 'legend' },
    ...LEVEL_NAMES.map((n, i) => h('span', {}, h('i', { style: `background:${LEVEL_COLORS[i]}` }), i === 0 ? 'בלי חריגה' : n)),
    h('span', {}, h('i', { style: `background:${MISSING_COLOR}` }), 'אין נתונים'));

  set(app, 
    topBar(trip.name, true),
    bannerBox, msgBox,
    shownWarnings.length ? h('div', { class: 'note' }, ...shownWarnings.map((w) => h('div', {}, w))) : null,
    mapEl, legend,
    statsBox,
    h('div', { class: 'card' }, h('h2', {}, 'פרופיל גובה'), canvas, readout),
    planBox,
    refreshBtn, progress,
    h('div', { style: 'height:12px' }),
    forecastBox, sourceBox,
    h('button', { class: 'danger block', onclick: async () => {
      if (!confirm(`למחוק את "${trip.name}" מהטלפון?`)) return;
      await deleteTrip(trip.id);
      location.hash = '#/';
    } }, 'מחק טיול'),
    credits(),
  );
  renderAll();

  const onResize = () => renderProfile();
  window.addEventListener('resize', onResize);
  let alive = true;
  cleanup = () => {
    alive = false;
    window.removeEventListener('resize', onResize);
    map?.destroy();
  };
  const mapFail = (text: string) => set(mapEl, h('div', { class: 'mapfail muted' }, text));
  try {
    const { createMap } = await import('./map');
    if (!alive) return;
    map = createMap(mapEl, trip, d, mapFail);
    map.setRisk(a?.points ?? null);
  } catch {
    mapFail('המפה לא נטענה במכשיר הזה. המסלול והתחזית מוצגים בלי מפה.');
  }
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
      h('p', { class: 'muted small' }, 'ספים שנקבעו באפליקציה ואינם תקן. מעל 5 ימים הדיוק של מודלים גלובליים יורד באופן ניכר, ופער גדול בין המודלים מעיד שהתחזית אינה יציבה.')),
    h('div', { class: 'row' },
      h('button', { class: 'primary grow', onclick: save }, 'שמור הגדרות'),
      h('button', { onclick: async () => { settings = structuredClone(DEFAULT_SETTINGS); await saveSettings(settings); applyTheme(); viewSettings(); } }, 'אפס')),
    h('div', { class: 'card', style: 'margin-top:12px' }, h('h2', {}, 'גיבוי'),
      h('p', { class: 'muted' }, 'הטיולים נשמרים רק בדפדפן של הטלפון הזה. iOS עלול למחוק אותם אם האפליקציה לא נפתחת זמן רב, לכן כדאי לייצא גיבוי. קובץ הגיבוי מכיל את המסלולים שלך.'),
      h('div', { class: 'row' },
        h('button', { class: 'grow', onclick: async () => download(`trekweather-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await exportBackup(settings))) }, 'ייצוא גיבוי'),
        h('button', { class: 'grow', onclick: () => importInput.click() }, 'ייבוא גיבוי'), importInput)),
    h('div', { class: 'card' }, h('h2', {}, 'פרטיות'),
      h('p', {}, 'אין שרת ואין חשבון. המסלולים נשמרים בטלפון בלבד. כדי לקבל תחזית נשלחות קואורדינטות של נקודות לאורך המסלול ל-Open-Meteo, והמפה מבקשת אריחים של אזור המסלול מ-OpenFreeMap. אין דרך לקבל תחזית או מפה בלי זה.')),
    credits(),
  );
}

// ---------- ניתוב ----------

async function route() {
  cleanup?.();
  cleanup = null;
  const hash = location.hash || '#/';
  scrollTo(0, 0);
  try {
    const m = hash.match(/^#\/trip\/([\w-]+)$/);
    if (m) await viewTrip(m[1]);
    else if (hash === '#/settings') await viewSettings();
    else await viewHome();
  } catch (e) {
    set(app, topBar('TrekWeather', true), h('div', { class: 'err', role: 'alert' }, 'אירעה תקלה בטעינת המסך: ' + (e as Error).message));
  }
}

(async () => {
  settings = await loadSettings();
  applyTheme();
  window.addEventListener('hashchange', route);
  await route();
})();
