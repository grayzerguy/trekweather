/** כרטיס "שיתוף ותוכנית טיול" במסך הטיול. שום דבר לא נשלח בלי לחיצה של המשתמש. */
import { download, h, km, set } from './dom';
import { fmtDayTime, fmtTime } from './tz';
import { contactPlan, emergencyFor, shareText, smsHref, whatsappHref, type ShareInput, type ShareParts, driveLinks, startPointText, routeGpx, gpxFileName, GPX_WPT_MAX, type GpxWpt } from './share';
import { POI_NAMES, type PoiKind } from './poi';
import { floodLevel } from './flood';
import type { Assessment } from './assess';
import type { Derived } from './route';
import type { Trip } from './types';

async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

/** תמונת סיכום: שם, נתונים, משפט הסיכום ופרופיל הגובה כפי שהוא מוצג במסך */
function summaryImage(s: ShareInput, a: Assessment | null, profile: HTMLCanvasElement | null): Promise<Blob | null> {
  const W = 1080, P = 56;
  const c = document.createElement('canvas');
  const profH = profile && profile.width > 0 ? Math.round(((W - 2 * P) * profile.height) / profile.width) : 0;
  const ctx0 = c.getContext('2d');
  if (!ctx0) return Promise.resolve(null);
  // עטיפת שורות למשפט הסיכום
  ctx0.font = '500 40px system-ui, sans-serif';
  const words = (s.forecast?.summary ?? 'אין תחזית.').split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (ctx0.measureText(t).width > W - 2 * P - 48 && cur) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  const bannerH = lines.length * 54 + 48;
  c.width = W; c.height = 330 + bannerH + (profH ? profH + 40 : 0) + 110;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.direction = 'rtl'; ctx.textAlign = 'right'; ctx.textBaseline = 'top';
  const X = W - P;
  ctx.fillStyle = '#111418'; ctx.font = '800 60px system-ui, sans-serif';
  ctx.fillText(s.name.slice(0, 32), X, 48, W - 2 * P);
  ctx.font = '500 38px system-ui, sans-serif'; ctx.fillStyle = '#333a44';
  ctx.fillText(`יציאה ${s.fmtDayTime(s.departUtc)} · סיום צפוי ${s.fmtTime(s.endUtc)}`, X, 138, W - 2 * P);
  ctx.fillText(`${km(s.lengthM)} ק"מ${s.ascentM != null ? ` · עלייה ${Math.round(s.ascentM)} מ'` : ''}`, X, 196, W - 2 * P);
  const colors = ['#1b7f3b', '#b26a00', '#c2410c', '#b00020'];
  let y = 280;
  ctx.fillStyle = s.forecast && a ? colors[a.level] : '#5b6470';
  ctx.fillRect(P, y, W - 2 * P, bannerH);
  ctx.fillStyle = '#ffffff'; ctx.font = '500 40px system-ui, sans-serif';
  lines.forEach((l, i) => ctx.fillText(l, X - 24, y + 24 + i * 54));
  y += bannerH + 40;
  if (profH && profile) { ctx.drawImage(profile, P, y, W - 2 * P, profH); y += profH + 40; }
  ctx.fillStyle = '#5b6470'; ctx.font = '400 30px system-ui, sans-serif';
  ctx.fillText(s.forecast ? `TrekWeather · תחזית: Open-Meteo, נמשכה ${s.fmtDayTime(s.forecast.fetchedAt)}` : 'TrekWeather', X, y, W - 2 * P);
  ctx.fillText('תחזית ולא הבטחה. השעות בשעון המקומי של המסלול.', X, y + 42, W - 2 * P);
  return new Promise((res) => c.toBlob((b) => res(b), 'image/png'));
}

export function renderShare(box: HTMLElement, trip: Trip, d: Derived, a: Assessment | null, getProfile: () => HTMLCanvasElement | null): void {
  const tz = trip.tz;
  const n = trip.lat.length - 1;
  const fl = trip.flood && (floodLevel(trip.flood) ?? 0) >= 1 ? 'נחזה גשם במעלה אגן הניקוז של קטעי נחל במסלול.' : null;
  const s: ShareInput = {
    name: trip.name, tz, departUtc: trip.plan.departUtc, endUtc: d.timeline.endUtc, lengthM: d.totalM, ascentM: d.hasEle ? d.ascent : null,
    forecast: trip.forecast && a ? { summary: a.summary, fetchedAt: trip.forecast.fetchedAt } : null, flood: fl,
    start: [trip.lat[0], trip.lon[0]], end: [trip.lat[n], trip.lon[n]], fmtDayTime: (t) => fmtDayTime(t, tz), fmtTime: (t) => fmtTime(t, tz),
  };
  const em = emergencyFor(tz);
  const parts: ShareParts = { forecast: true, flood: true, coords: false };
  let planCoords = true, margin = 2, status = '';
  // רינדור מחדש לא סוגר חלק שהמשתמש פתח
  const open = [false, false, false, false];
  let startTime = true;
  const fold = (i: number, title: string, ...body: (Node | null)[]) => {
    const el = h('details', { open: open[i] }, h('summary', {}, title), ...body);
    el.addEventListener('toggle', () => { open[i] = el.open; });
    return el;
  };
  const check = (label: string, get: () => boolean, put: (v: boolean) => void) => {
    const i = h('input', { type: 'checkbox' }) as HTMLInputElement;
    i.checked = get();
    i.addEventListener('change', () => { put(i.checked); render(); });
    return h('label', {}, i, label);
  };
  const canShare = typeof navigator.share === 'function';
  const actions = (text: () => string, sms: boolean) => h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px' },
    canShare ? h('button', { class: 'primary', onclick: async () => { try { await navigator.share({ text: text() }); } catch { /* המשתמש ביטל */ } } }, 'שתף…') : null,
    h('a', { class: 'btn', href: whatsappHref(text()), target: '_blank', rel: 'noopener' }, 'וואטסאפ'),
    sms ? h('a', { class: 'btn', href: smsHref(text()) }, 'SMS') : null,
    h('button', { onclick: async () => { status = (await copy(text())) ? 'הועתק.' : 'ההעתקה נחסמה. סמן את הטקסט והעתק ידנית.'; render(); } }, 'העתק'));

  async function shareImage() {
    const blob = await summaryImage(s, a, getProfile());
    if (!blob) { status = 'יצירת התמונה נכשלה.'; return render(); }
    const file = new File([blob], 'trekweather.png', { type: 'image/png' });
    if (canShare && (navigator as any).canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); } catch { /* המשתמש ביטל */ }
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = h('a', { href: url, download: 'trekweather.png' });
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    status = 'התמונה ירדה כקובץ.'; render();
  }

  // נקודות ציון לקובץ השעון, לפי מה שסומן
  const wp = { ends: true, own: true, peaks: true, pois: true };
  const SYM: Record<PoiKind, string> = { water: 'Drinking Water', spring: 'Drinking Water', shelter: 'Shelter', hut: 'Lodge', camp: 'Campground', phone: 'Telephone', road: 'Car', hard: 'Danger Area' };
  const counts = () => ({ own: trip.waypoints.length, peaks: d.peaks.length, pois: trip.pois?.items.length ?? 0 });
  function watchWpts(): GpxWpt[] {
    const out: GpxWpt[] = [];
    const eleAt = (i: number) => (d.hasEle ? d.ele[i] : null);
    if (wp.ends) out.push({ lat: s.start[0], lon: s.start[1], ele: eleAt(0), name: 'התחלה', sym: 'Flag, Green' });
    if (wp.own) for (const w of trip.waypoints) out.push({ lat: w.lat, lon: w.lon, ele: w.ele, name: w.name || 'נקודה', sym: 'Flag, Blue' });
    if (wp.peaks) for (const pk of d.peaks) out.push({ lat: trip.lat[pk.index], lon: trip.lon[pk.index], ele: pk.ele, name: `פסגה ${Math.round(pk.ele)} מ'`, desc: `ק"מ ${(d.dist[pk.index] / 1000).toFixed(1)} במסלול`, sym: 'Summit' });
    if (wp.pois) for (const q of trip.pois?.items ?? []) out.push({ lat: q.lat, lon: q.lon, name: q.name ? `${POI_NAMES[q.kind]}: ${q.name}` : POI_NAMES[q.kind], desc: [q.note, 'מ-OpenStreetMap, לא מאומת'].filter(Boolean).join('. '), sym: SYM[q.kind] });
    if (wp.ends) out.push({ lat: s.end[0], lon: s.end[1], ele: eleAt(n), name: 'סיום', sym: 'Flag, Red' });
    return out;
  }

  /** שולח את קובץ המסלול דרך תפריט השיתוף של הטלפון (שם בוחרים את אפליקציית השעון), ואם אין שיתוף קבצים, מוריד אותו */
  async function shareGpx(forceDownload: boolean) {
    const fname = gpxFileName(trip.name);
    const text = routeGpx(trip.name, trip.lat, trip.lon, d.hasEle ? trip.ele : null, watchWpts());
    const file = new File([text], fname, { type: 'application/gpx+xml' });
    if (!forceDownload && canShare && (navigator as any).canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); } catch { /* המשתמש ביטל */ }
      return;
    }
    download(fname, text, 'application/gpx+xml');
    status = `הקובץ ${fname} ירד. פתח אותו מאפליקציית "קבצים" ושתף אותו לאפליקציית השעון.`; render();
  }

  // חיפוש נקודות בכרטיס התכנון מעדכן את הטיול: מרעננים את הכרטיס הזה כדי שהנקודות החדשות יופיעו ברשימת הסימונים
  (box as any).twRefresh = () => render();

  function render() {
    const wpCount = counts();
    const sum = shareText(s, parts);
    const planArea = h('textarea', { rows: '9', 'aria-label': 'תוכנית טיול לאיש קשר' }) as HTMLTextAreaElement;
    planArea.value = contactPlan(s, margin, planCoords, em);
    const sel = h('select', { 'aria-label': 'מרווח אחרי שעת הסיום' }, ...[1, 2, 3, 4].map((x) => h('option', { value: String(x) }, `${x} שעות`))) as HTMLSelectElement;
    sel.value = String(margin);
    sel.addEventListener('change', () => { margin = +sel.value; render(); });
    set(box, h('h2', {}, 'שיתוף ותוכנית טיול'),
      h('p', { class: 'muted small' }, 'שום דבר לא נשלח מעצמו. הטקסט נשלח רק כשאתה לוחץ, ורק עם מה שסימנת.'),
      fold(0, 'סיכום קצר',
        h('div', { class: 'toggles' }, check('תחזית', () => parts.forecast, (v) => { parts.forecast = v; }), fl ? check('גשם במעלה האגן', () => parts.flood, (v) => { parts.flood = v; }) : null, check('מיקום התחלה וסיום', () => parts.coords, (v) => { parts.coords = v; })),
        h('pre', { class: 'share-pre' }, sum),
        actions(() => sum, false),
        h('button', { style: 'margin-top:8px', onclick: () => void shareImage() }, 'שתף תמונת סיכום')),
      fold(1, 'תוכנית טיול לאיש קשר',
        h('div', { class: 'toggles' }, h('label', {}, 'להזעיק עזרה אם לא יצרתי קשר ', sel, ' אחרי הסיום'), check('מיקום התחלה וסיום', () => planCoords, (v) => { planCoords = v; })),
        planArea,
        h('p', { class: 'muted small' }, `אפשר לערוך את הטקסט לפני השליחה. מספר החירום (${em.numbers[0].n}) נלקח מהטבלה שבכרטיס החירום${em.known ? '' : '; המדינה לא זוהתה, ולכן מוצג 112'}. האפליקציה לא תזעיק עזרה בעצמה ולא תזכיר לאיש הקשר.`),
        actions(() => planArea.value, true)),
      (() => {
        const l = driveLinks(s.start[0], s.start[1]);
        const go = (href: string, label: string) => h('a', { class: 'btn', href, target: '_blank', rel: 'noopener' }, label);
        const txt = startPointText(s, startTime);
        return fold(2, 'הגעה לנקודת ההתחלה ושליחה למשתתפים',
          h('p', {}, 'ניווט ברכב לתחילת המסלול:'),
          h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px' }, go(l.waze, 'Waze'), go(l.google, 'Google Maps'), go(l.apple, 'מפות של Apple')),
          h('p', { class: 'muted small' }, 'לחיצה פותחת את אפליקציית הניווט ושולחת אליה את נקודת ההתחלה בלבד. הנקודה היא תחילת המסלול עצמו: ייתכן שהחניה או סוף הכביש במרחק ממנה, אז בדוק במפה לפני שיוצאים.'),
          h('p', { style: 'margin-top:10px' }, 'הודעה למשתתפים:'),
          h('div', { class: 'toggles' }, check('שעת היציאה למסלול', () => startTime, (v) => { startTime = v; })),
          h('pre', { class: 'share-pre' }, txt),
          actions(() => txt, false));
      })(),
      fold(3, 'שליחת המסלול לשעון (Garmin, COROS)',
        h('p', {}, 'המסלול נשלח כקובץ GPX. בתפריט השיתוף בוחרים את אפליקציית השעון, ומשם מסנכרנים לשעון.'),
        h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px' },
          h('button', { class: 'primary', onclick: () => void shareGpx(false) }, 'שלח קובץ מסלול…'),
          h('button', { onclick: () => void shareGpx(true) }, 'הורד כקובץ')),
        h('p', { style: 'margin-top:10px' }, 'נקודות ציון בקובץ:'),
        h('div', { class: 'toggles' },
          check('התחלה וסיום', () => wp.ends, (v) => { wp.ends = v; }),
          wpCount.own ? check(`נקודות הציון של המסלול (${wpCount.own})`, () => wp.own, (v) => { wp.own = v; }) : null,
          wpCount.peaks ? check(`פסגות (${wpCount.peaks})`, () => wp.peaks, (v) => { wp.peaks = v; }) : null,
          wpCount.pois ? check(`מים, מחסה, מילוט וקטעים קשים (${wpCount.pois})`, () => wp.pois, (v) => { wp.pois = v; }) : null),
        (() => {
          const c = watchWpts().length;
          return h('p', { class: 'muted small' }, `${Math.min(c, GPX_WPT_MAX)} נקודות ציון ייכנסו לקובץ.`
            + (c > GPX_WPT_MAX ? ` סומנו ${c}, והקובץ מוגבל ל-${GPX_WPT_MAX} הראשונות; בטל סימון של קבוצה כדי לבחור מה נכנס.` : '')
            + (wpCount.pois ? '' : ' נקודות מים, מחסה ומילוט יתווספו אחרי "חפש לאורך המסלול" בכרטיס התכנון.')
            + ' השמות בעברית, וייתכן ששעון בלי גופן עברי יציג אותם כריבועים.');
        })(),
        h('ul', { class: 'muted small' },
          h('li', {}, 'COROS: בתפריט השיתוף בוחרים COROS ולוחצים Save. המסלול נשמר בספריית המסלולים (Explore), ומשם מסנכרנים לשעון.'),
          h('li', {}, 'Garmin: בתפריט השיתוף בוחרים Connect, בוחרים סוג מסלול ושומרים, ואז שולחים לשעון מתוך Connect. אם Connect אינו מופיע בתפריט, אפשר לייבא את הקובץ באתר Garmin Connect: Training ← Courses ← Import.'),
          h('li', {}, 'אם אפליקציית השעון לא מופיעה: לחץ "הורד כקובץ", ופתח את הקובץ מאפליקציית "קבצים" עם כפתור השיתוף.')),
        h('p', { class: 'muted small' }, `הקובץ כולל את קו המסלול${d.hasEle ? ', הגבהים' : ' (בלי גבהים)'} ונקודות הציון שסומנו, בלי תחזית. שם הקובץ באנגלית, כי חלק מהאפליקציות נכשלות בשמות בעברית. הקובץ נשלח רק לאפליקציה שתבחר.`)),
      status ? h('div', { class: 'note', role: 'status' }, status) : null,
      h('a', { class: 'btn block', href: '#/sos', style: 'margin-top:10px' }, 'כרטיס חירום'));
  }
  render();
}
