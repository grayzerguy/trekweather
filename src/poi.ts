/** מים, מחסה ונקודות מילוט לאורך המסלול, מ-OpenStreetMap דרך Overpass. המידע אינו מאומת. */
import { nearestOnRoute } from './locate';
import { OVERPASS_URL } from './trails';

export type PoiKind = 'water' | 'spring' | 'shelter' | 'hut' | 'camp' | 'phone' | 'road';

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

export const POI_NAMES: Record<PoiKind, string> = { water: 'מי שתייה', spring: 'מעיין', shelter: 'מחסה', hut: 'בקתה', camp: 'חניון לילה', phone: 'טלפון חירום', road: 'כביש (נקודת מילוט)' };
export const POI_RADIUS_M = 500;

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
.p out center tags 300;
.r out geom tags 120;`;
}

function kindOf(tags: Record<string, string>): PoiKind | null {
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
    out.push(p);
  }
  return { fetchedAt: now, radiusM, items: out.slice(0, 80), truncated: out.length > 80 || json.elements.length >= 420 };
}

export async function fetchPois(lat: number[], lon: number[], dist: number[], fetchFn: typeof fetch = fetch, now = Date.now()): Promise<RoutePois> {
  if ((dist[dist.length - 1] ?? 0) > 150000) throw new PoiError('המסלול ארוך מדי לחיפוש נקודות בבקשה אחת (מעל 150 ק"מ).');
  let res: Response;
  try {
    res = await fetchFn(OVERPASS_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(poiQuery(routeLine(lat, lon, dist))) });
  } catch {
    throw new PoiError('אין חיבור לשרת Overpass. נסה שוב מאוחר יותר.');
  }
  if (res.status === 429 || res.status === 504) throw new PoiError('שרת Overpass עמוס כרגע. נסה שוב בעוד כמה דקות.');
  if (!res.ok) throw new PoiError(`שרת Overpass החזיר שגיאה (HTTP ${res.status}).`);
  let json: any;
  try { json = await res.json(); } catch { throw new PoiError('התקבלה מ-Overpass תשובה שאינה ניתנת לקריאה.'); }
  if (typeof json?.remark === 'string' && /error|timed out/i.test(json.remark)) throw new PoiError('שרת Overpass לא סיים את השאילתה בזמן. נסה שוב מאוחר יותר.');
  return parsePois(json, lat, lon, dist, now);
}
