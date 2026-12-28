/** מסך תכנון מסלול על המפה: לחיצות מוסיפות נקודות, עם הצמדה לשבילים או ציור חופשי */
import { icon } from './icons';
import { searchButton } from './searchui';
import { h, km, set } from './dom';
import { createMap, type RouteMap } from './map';
import { fetchGraph, routingBbox, RouterError, type Graph } from './router';
import { addPoint, draftCoords, draftLength, draftToGpx, emptyDraft, undo, type Anchor, type Draft } from './planner';
import { tripFromGpx } from './route';
import { putTrip } from './store';
import type { Settings } from './settings';

const LAST_POS = 'tw-lastpos';
const SNAP_M = 150;

export async function viewPlan(ctx: { app: HTMLElement; settings: Settings }): Promise<() => void> {
  const { app, settings } = ctx;
  let draft: Draft = emptyDraft();
  let snapMode = true;
  let graph: Graph | null = null;
  let busy = false;
  let msg = '';
  let msgBad = false;
  let map: RouteMap | null = null;
  let disposed = false;

  const mapEl = h('div', { id: 'map' });
  const sheet = h('div', { class: 'nav-sheet plan-sheet' });
  const nameInput = h('input', { type: 'text', maxlength: '60', value: `מסלול מתוכנן ${new Date().toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })}`, 'aria-label': 'שם המסלול' }) as HTMLInputElement;
  const root = h('div', { class: 'nav' }, mapEl,
    h('div', { class: 'nav-top' }, h('a', { class: 'btn icon', href: '#/trips', 'aria-label': 'חזרה לרשימת המסלולים' }, icon('back')), h('div', { class: 'nav-title' }, 'תכנון מסלול'),
      searchButton(() => map?.center() ?? null, (t) => map?.showPlace(t))),
    sheet);
  document.documentElement.classList.add('navmode');
  set(app, root);

  const say = (text: string, bad = false) => { msg = text; msgBad = bad; render(); };
  const redraw = () => map?.setDraft(draftCoords(draft), draft.anchors.map((a) => [a.lon, a.lat] as [number, number]));

  /** גרף שבילים שמכסה את כל הנקודות; מוריד חדש רק כשצריך */
  async function graphFor(points: { lat: number; lon: number }[]): Promise<Graph> {
    if (graph && points.every((p) => graph!.contains(p.lat, p.lon, 0.004))) return graph;
    const box = routingBbox(points);
    if (!box) throw new RouterError('הנקודה רחוקה מדי מהקודמת להצמדה לשבילים. הוסף נקודת ביניים קרובה יותר.');
    if (!navigator.onLine) throw new RouterError('אין רשת, ולכן אי אפשר להצמיד לשבילים. אפשר לעבור לציור חופשי.');
    graph = await fetchGraph(box);
    return graph;
  }

  async function onClick(lat: number, lon: number) {
    if (busy || disposed) return;
    const prev = draft.anchors[draft.anchors.length - 1] as Anchor | undefined;
    if (!snapMode) {
      draft = addPoint(draft, { lat, lon, snapped: false }, null);
      msg = ''; redraw(); render();
      return;
    }
    busy = true; say('מחפש שבילים…');
    try {
      const g = await graphFor(prev ? [prev, { lat, lon }] : [{ lat, lon }]);
      if (disposed) return;
      const to = g.snap(lat, lon, SNAP_M);
      if (!to) { busy = false; return say(`אין שביל או דרך ב-OpenStreetMap עד ${SNAP_M} מ' מהנקודה. התקרב במפה ולחץ על השביל, או עבור לציור חופשי.`, true); }
      const anchor: Anchor = { lat: to.lat, lon: to.lon, snapped: true };
      if (!prev) draft = addPoint(draft, anchor, null);
      else {
        const from = g.snap(prev.lat, prev.lon, prev.snapped ? 30 : SNAP_M);
        const r = from ? g.route(from, to) : null;
        if (!r) { busy = false; return say('לא נמצא חיבור בשבילים בין הנקודה הקודמת לנקודה הזו. הנקודה לא נוספה. נסה נקודה קרובה יותר, או עבור לציור חופשי לקטע הזה.', true); }
        // אם הנקודה הקודמת צוירה חופשי, מחברים אותה בקו ישר לתחילת השביל
        const leg: [number, number][] = prev.snapped ? r.coords : [[prev.lon, prev.lat], ...r.coords];
        draft = addPoint(draft, anchor, leg);
      }
      msg = '';
    } catch (e) {
      msg = e instanceof RouterError ? e.message : 'ההצמדה נכשלה: ' + (e as Error).message;
      msgBad = true;
    }
    busy = false; redraw(); render();
  }

  async function save() {
    if (draft.anchors.length < 2 || busy) return;
    busy = true; say('שומר…');
    try {
      const trip = tripFromGpx(draftToGpx(draft, nameInput.value.trim() || 'מסלול מתוכנן'), settings);
      await putTrip(trip);
      location.hash = `#/trip/${trip.id}`;
    } catch (e) {
      busy = false; say('השמירה נכשלה: ' + (e as Error).message, true);
    }
  }

  function render() {
    const n = draft.anchors.length;
    const first = draft.anchors[0];
    set(sheet,
      h('div', { class: 'plan-modes', role: 'group', 'aria-label': 'אופן הציור' },
        h('button', { class: snapMode ? 'primary' : '', 'aria-pressed': String(snapMode), onclick: () => { snapMode = true; msg = ''; render(); } }, 'הצמד לשבילים'),
        h('button', { class: snapMode ? '' : 'primary', 'aria-pressed': String(!snapMode), onclick: () => { snapMode = false; msg = ''; render(); } }, 'ציור חופשי')),
      h('div', { class: 'nav-summary' },
        h('div', {}, h('b', {}, n < 2 ? '–' : km(draftLength(draft))), h('span', {}, 'ק"מ')),
        h('div', {}, h('b', {}, String(n)), h('span', {}, 'נקודות')),
        h('div', {}, h('b', {}, snapMode ? 'שבילים' : 'קו ישר'), h('span', {}, 'מצב'))),
      msg ? h('div', { class: msgBad ? 'err' : 'note', role: msgBad ? 'alert' : 'status' }, msg)
        : h('div', { class: 'nav-hint' }, n === 0 ? 'לחץ על המפה במקום שבו המסלול מתחיל.' : n === 1 ? 'לחץ על הנקודה הבאה. המסלול ימשיך אליה ' + (snapMode ? 'לאורך השבילים.' : 'בקו ישר.') : 'המשך ללחוץ כדי להאריך, או שמור. העלייה וזמן ההליכה יחושבו אחרי השמירה.'),
      h('div', { class: 'plan-actions' },
        h('button', { disabled: n === 0 || busy, onclick: () => { draft = undo(draft); msg = ''; redraw(); render(); } }, 'בטל נקודה'),
        h('button', { disabled: n < 2 || busy, onclick: () => void onClick(first.lat, first.lon) }, 'חזור להתחלה'),
        h('button', { disabled: n === 0 || busy, onclick: () => { if (n < 3 || confirm('למחוק את כל המסלול שציירת?')) { draft = emptyDraft(); msg = ''; redraw(); render(); } } }, 'נקה')),
      n >= 2 ? h('div', { class: 'plan-save' }, nameInput, h('button', { class: 'primary', disabled: busy, onclick: () => void save() }, 'שמור מסלול')) : null,
      snapMode ? h('p', { class: 'muted small' }, 'להצמדה נשלח ל-Overpass (OpenStreetMap) המלבן שסביב הנקודות. השבילים אינם מאומתים. © OpenStreetMap contributors.') : null);
  }

  let center: [number, number] | undefined;
  try {
    const m = /^(-?\d+\.\d+),(-?\d+\.\d+)$/.exec(localStorage.getItem(LAST_POS) ?? '');
    if (m) center = [+m[2], +m[1]];
  } catch { /* אחסון חסום */ }
  render();
  map = await createMap(mapEl, null, null, settings.layers,
    (text) => set(mapEl, h('div', { class: 'mapfail muted' }, text + ' בלי מפה אי אפשר לתכנן מסלול.')),
    (text) => say(text),
    { nav: true, center, zoom: center ? 13 : undefined });
  if (disposed) { map?.destroy(); return () => {}; }
  map?.onClick((lat, lon) => void onClick(lat, lon));

  return () => {
    disposed = true;
    document.documentElement.classList.remove('navmode');
    map?.destroy();
  };
}
