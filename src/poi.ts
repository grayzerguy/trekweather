/** מים, מחסה ונקודות מילוט לאורך המסלול, מ-OpenStreetMap דרך Overpass. המידע אינו מאומת. */
import { nearestOnRoute } from './locate';
import { overpassBusy, overpassPost } from './trails';

export type PoiKind = 'water' | 'spring' | 'shelter' | 'hut' | 'camp' | 'phone' | 'road' | 'hard';

export interface Poi {
  kind: PoiKind;
  name: string;
  lat: number;
  lon: number;
  /** מיקום לאורך המסלול ומרחק ממנו, במטרים */
  alongM: number;
  offM: number;
  note: string;
}

export interface RoutePois {
  fetchedAt: number;
  radiusM: number;
  items: Poi[];
  truncated: boolean;
}

export const POI_NAMES: Record<PoiKind, string> = { water: 'מי שתייה', spring: 'מעיין', shelter: 'מחסה', hut: 'בקתה', camp: 'חניון לילה', phone: 'טלפון חירום', hard: 'קטע קשה', road: 'כביש (נקודת מילוט)' };
export const POI_RADIUS_M = 500;

/** קטע שביל שמסומן ב-OSM כקשה נחשב "על המסלול" עד המרחק הזה ממנו */
export const HARD_RADIUS_M = 40;
/** דירוג SAC של השביל (T1–T6). מ-T3 ומעלה מוצג כקטע קשה. */
export const SAC: Record<string, { t: number; he: string }> = {
  hiking: { t: 1, he: 'הליכה' }, mountain_hiking: { t: 2, he: 'הליכה הררית' }, demanding_mountain_hiking: { t: 3, he: 'הליכה הררית תובענית, ייתכנו קטעים חשופים' },
  alpine_hiking: { t: 4, he: 'הליכה אלפינית, נדרש שימוש בידיים' }, demanding_alpine_hiking: { t: 5, he: 'הליכה אלפינית תובענית, טיפוס קל' }, difficult_alpine_hiking: { t: 6, he: 'הליכה אלפינית קשה, טיפוס' },
};
const VIS: Record<string, string> = { bad: 'השביל לא ברור בשטח', horrible: 'השביל כמעט לא נראה בשטח', no: 'אין שביל נראה בשטח' };
/** תיאור הקושי של דרך לפי התגים שלה, או null כשאין בה סימון של קושי */
export function hardNote(t: Record<string, string>): string | null {
  const n: string[] = [];
  if (t.highway === 'via_ferrata') n.push('ויה פראטה (מסלול מאובטח בכבלים, נדרש ציוד)');
  const sac = SAC[t.sac_scale ?? ''];
  if (sac && sac.t >= 3) n.push(`דירוג T${sac.t}: ${sac.he}`);
  if (VIS[t.trail_visibility ?? '']) n.push(VIS[t.trail_visibility]);
  return n.length ? n.join('. ') : null;
}

export class PoiError extends Error {}

/** מדלל את המסלול לקו של עד maxPts נקודות עבור around של Overpass */
export function routeLine(lat: number[], lon: number[], dist: number[], maxPts = 80): string {
  const total = dist[dist.length - 1] ?? 0;
  const step = Math.max(300, total / (maxPts - 1));
  const out: string[] = [];
  let next = 0;
  for (let i = 0; i < lat.length; i++) {
    if (dist[i] >= next || i === lat.length - 1) { out.push(`${lat[i].toFixed(5)},${lon[i].toFixed(5)}`); next = dist[i] + step; }
  }
  return out.join(',');
}

export function poiQuery(line: string, r = POI_RADIUS_M): string {
  const a = `(around:${r},${line})`;
  return `[out:json][timeout:25];
(node${a}[amenity~"^(drinking_water|water_point|shelter)$"];
 node${a}[natural=spring];
 nwr${a}[tourism~"^(alpine_hut|wilderness_hut|camp_site)$"];
 node${a}[emergency=phone];
)->.p;
way${a}[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified)$"]->.r;
(way(around:${HARD_RADIUS_M + 30},${line})[highway~"^(path|footway|track)$"][sac_scale~"^(demanding_mountain_hiking|alpine_hiking|demanding_alpine_hiking|difficult_alpine_hiking)$"];
 way(around:${HARD_RADIUS_M + 30},${line})[highway~"^(path|footway|track)$"][trail_visibility~"^(bad|horrible|no)$"];
 way(around:${HARD_RADIUS_M + 30},${line})[highway=via_ferrata];
)->.h;
.p out center tags 300;
.r out geom tags 120;
.h out geom tags 150;`;
}

function kindOf(tags: Record<string, string>): PoiKind | null {
  if (tags.highway && hardNote(tags)) return 'hard';
  if (tags.highway) return 'road';
  if (tags.amenity === 'drinking_water' || tags.amenity === 'water_point') return 'water';
  if (tags.natural === 'spring') return 'spring';
  if (tags.amenity === 'shelter') return 'shelter';
  if (tags.tourism === 'alpine_hut' || tags.tourism === 'wilderness_hut') return 'hut';
  if (tags.tourism === 'camp_site') return 'camp';
  if (tags.emergency === 'phone') return 'phone';
  return null;
}

function noteOf(kind: PoiKind, t: Record<string, string>): string {
  const n: string[] = [];
  if (kind === 'spring') n.push(t.drinking_water === 'yes' ? 'מסומן כראוי לשתייה' : t.drinking_water === 'no' ? 'מסומן כלא ראוי לשתייה' : 'לא ידוע אם ראוי לשתייה');
  if (t.seasonal === 'yes' || t.intermittent === 'yes') n.push('עונתי');
  if (kind === 'hut' && t.tourism === 'wilderness_hut') n.push('בלי צוות');
  if (kind === 'road' && t.ref) n.push('כביש ' + t.ref);
  if (t.access === 'private' || t.access === 'no') n.push('הגישה מוגבלת');
  return n.join(', ');
}

export function parsePois(json: any, lat: number[], lon: number[], dist: number[], now: number, radiusM = POI_RADIUS_M): RoutePois {
  if (!json || !Array.isArray(json.elements)) throw new PoiError('התקבלה מ-Overpass תשובה במבנה לא מוכר.');
  const items: Poi[] = [];
  for (const el of json.elements) {
    const tags: Record<string, string> = el.tags ?? {};
    const kind = kindOf(tags);
    if (!kind) continue;
    const name = String(tags['name:he'] ?? tags.name ?? '').slice(0, 60);
    if (kind === 'hard') {
      // תחילת הקטע הקשה לאורך המסלול: הנקודה המוקדמת ביותר של הדרך שנמצאת על המסלול
      let first: Poi | null = null;
      for (const g of Array.isArray(el.geometry) ? el.geometry : []) {
        const f = nearestOnRoute(lat, lon, dist, g.lat, g.lon);
        if (f && f.offM <= HARD_RADIUS_M && (!first || f.alongM < first.alongM)) first = { kind, name, lat: g.lat, lon: g.lon, alongM: f.alongM, offM: f.offM, note: hardNote(tags) ?? '' };
      }
      if (first) items.push(first);
      continue;
    }
    if (kind === 'road') {
      // הנקודה בכביש שקרובה ביותר למסלול
      let best: Poi | null = null;
      for (const g of Array.isArray(el.geometry) ? el.geometry : []) {
        const f = nearestOnRoute(lat, lon, dist, g.lat, g.lon);
        if (f && (!best || f.offM < best.offM)) best = { kind, name, lat: g.lat, lon: g.lon, alongM: f.alongM, offM: f.offM, note: noteOf(kind, tags) };
      }
      if (best && best.offM <= radiusM) items.push(best);
      continue;
    }
    const pLat = el.lat ?? el.center?.lat, pLon = el.lon ?? el.center?.lon;
    if (typeof pLat !== 'number' || typeof pLon !== 'number') continue;
    const f = nearestOnRoute(lat, lon, dist, pLat, pLon);
    if (!f || f.offM > radiusM * 1.2) continue;
    items.push({ kind, name, lat: pLat, lon: pLon, alongM: f.alongM, offM: f.offM, note: noteOf(kind, tags) });
  }
  items.sort((a, b) => a.alongM - b.alongM);
  // כביש שמלווה את המסלול מופיע כמקטעים רבים: משאירים נקודת מילוט אחת לכל ק"מ, הקרובה ביותר
  const out: Poi[] = [];
  let lastRoad = -1;
  for (const p of items) {
    if (p.kind === 'road' && lastRoad >= 0 && p.alongM - out[lastRoad].alongM < 1000) {
      if (p.offM < out[lastRoad].offM) out[lastRoad] = p;
      continue;
    }
    if (p.kind === 'road') lastRoad = out.length;
    // דרך קשה אחת ממופה לעיתים כמה מקטעים רצופים עם אותו סימון: מציגים אותה פעם אחת
    const prev = out[out.length - 1];
    if (p.kind === 'hard' && prev?.kind === 'hard' && prev.note === p.note && p.alongM - prev.alongM < 1500) continue;
    out.push(p);
  }
  return { fetchedAt: now, radiusM, items: out.slice(0, 80), truncated: out.length > 80 || json.elements.length >= 420 };
}

export async function fetchPois(lat: number[], lon: number[], dist: number[], fetchFn: typeof fetch = fetch, now = Date.now()): Promise<RoutePois> {
  if ((dist[dist.length - 1] ?? 0) > 150000) throw new PoiError('המסלול ארוך מדי לחיפוש נקודות בבקשה אחת (מעל 150 ק"מ).');
  let res: Response;
  try {
    res = await overpassPost(poiQuery(routeLine(lat, lon, dist)), fetchFn);
  } catch {
    throw new PoiError('אין חיבור לשרת Overpass. נסה שוב מאוחר יותר.');
  }
  if (overpassBusy(res.status)) throw new PoiError('שרת Overpass עמוס כרגע. נסה שוב בעוד כמה דקות.');
  if (!res.ok) throw new PoiError(`שרת Overpass החזיר שגיאה (HTTP ${res.status}).`);
  let json: any;
  try { json = await res.json(); } catch { throw new PoiError('התקבלה מ-Overpass תשובה שאינה ניתנת לקריאה.'); }
  if (typeof json?.remark === 'string' && /error|timed out/i.test(json.remark)) throw new PoiError('שרת Overpass לא סיים את השאילתה בזמן. נסה שוב מאוחר יותר.');
  return parsePois(json, lat, lon, dist, now);
}
