/** חיפוש מקומות: כפתור שפותח לוח חיפוש מעל המפה */
import { icon } from './icons';
import { h, set } from './dom';
import { listMyPoints } from './mypoints';
import { norm, KIND_NAMES, loadPlaces, loadSavedPlaces, mergeIndexes, parseCoords, PLACES_FILE, searchPlaces, type PlaceIndex } from './places';
import { extraRegionIds, regionBaseUrl } from './regionmap';
import { regionDir, regionsBase } from './regions';

export interface SearchTarget { lat: number; lon: number; name: string }

/** center מחזיר [lat, lon] כמו RouteMap.center() */
export function searchButton(center: () => [number, number] | null, onPick: (t: SearchTarget) => void): HTMLElement {
  let panel: HTMLElement | null = null;
  const close = () => { panel?.remove(); panel = null; removeEventListener('hashchange', close); };
  const open = () => {
    if (panel) return;
    let idx: PlaceIndex | null = null;
    const input = h('input', { type: 'search', class: 'search-input', placeholder: 'שם מקום, הר, נחל, שמורה…', 'aria-label': 'חיפוש מקום', autocomplete: 'off', enterkeyhint: 'search' });
    const status = h('p', { class: 'muted small' }, 'טוען את רשימת המקומות…');
    const list = h('div', { class: 'search-list' });
    const pick = (t: SearchTarget) => { close(); onPick(t); };
    const render = () => {
      const q = input.value;
      const c = parseCoords(q);
      const rows: HTMLElement[] = [];
      if (c) rows.push(h('button', { class: 'search-row', onclick: () => pick({ ...c, name: `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}` }) }, h('b', {}, 'עבור לקואורדינטות'), h('span', { class: 'muted small' }, `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}`)));
      if (idx) {
        const c0 = center();
        const hits = searchPlaces(idx, q, c0 ? { lat: c0[0], lon: c0[1] } : null);
        for (const { place, km } of hits) {
          rows.push(h('button', { class: 'search-row', onclick: () => pick({ lat: place.lat, lon: place.lon, name: place.name }) },
            h('b', {}, place.name),
            h('span', { class: 'muted small' }, [KIND_NAMES[place.kind] ?? '', km == null ? '' : km < 10 ? `${km.toFixed(1)} ק"מ ממרכז המפה` : `${Math.round(km)} ק"מ ממרכז המפה`].filter(Boolean).join(' · '))));
        }
        set(status, q.trim().length < 2 ? 'הקלד לפחות שתי אותיות. אפשר גם קואורדינטות, למשל ‎31.4612, 35.3921‎.'
          : rows.length ? 'מקור: OpenStreetMap, ישראל וסביבתה. המידע אינו מאומת.' : 'לא נמצא מקום בשם הזה ברשימה. הרשימה מכסה את ישראל וסביבתה בלבד.');
      }
      set(list, rows);
    };
    input.addEventListener('input', render);
    addEventListener('hashchange', close);
    panel = h('div', { class: 'search-panel', role: 'dialog', 'aria-label': 'חיפוש מקום' },
      h('div', { class: 'search-head' }, input, h('button', { class: 'btn', onclick: close }, 'סגור')),
      status, list);
    document.body.append(panel);
    input.focus();
    const loadAll = loadAllPlaces;
    loadAll().then((i) => { idx = i; if (panel) render(); }, (e) => { if (panel) set(status, h('span', { class: 'err' }, e instanceof Error ? e.message : 'רשימת המקומות לא נטענה.')); });
  };
  return h('button', { class: 'btn icon', 'aria-label': 'חיפוש מקום', onclick: open }, icon('search'));
}

/** רשימת המקומות של ישראל ושל כל אזור נוסף שנשמר בטלפון */
/** נקודות אישיות כרשימת חיפוש */
async function myPointsIndex(): Promise<PlaceIndex> {
  const pts = await listMyPoints().catch(() => []);
  return { items: pts.map((p) => ({ name: p.name, kind: 'mine', lat: p.lat, lon: p.lon, alt: '' })), keys: pts.map((p) => norm(p.name)) };
}

/** רשימת המקומות של ישראל, של כל אזור נוסף שנשמר בטלפון, והנקודות האישיות */
export async function loadAllPlaces(): Promise<PlaceIndex> {
  const mine = await myPointsIndex();
  const rest = await loadRegionPlaces().catch((e) => { if (!mine.items.length) throw e; return null; });
  return mergeIndexes([mine, ...(rest ? [rest] : [])]);
}

async function loadRegionPlaces(): Promise<PlaceIndex> {
  const base = regionsBase();
  if (!base) return loadPlaces(regionBaseUrl());
  const more = (await Promise.all(extraRegionIds().map((id) => loadSavedPlaces(regionDir(base, id) + PLACES_FILE)))).filter((m): m is PlaceIndex => !!m);
  // רשימת ישראל שלא נטענה (למשל בלי רשת) אינה מבטלת חיפוש באזורים שכבר בטלפון
  const main = await loadPlaces(regionBaseUrl()).catch((e) => { if (!more.length) throw e; return null; });
  return mergeIndexes([...(main ? [main] : []), ...more]);
}
