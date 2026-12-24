/** סימון שבילים מ-OpenStreetMap דרך Overpass API. הנתונים ברישיון ODbL ואינם מאומתים. */

export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

/** קודי תקלה זמניים של Overpass: עומס או שרת שלא ענה */
export const overpassBusy = (status: number) => status === 429 || status === 502 || status === 503 || status === 504;

/** שולח שאילתה ל-Overpass. על תקלה זמנית מנסה פעם אחת נוספת אחרי המתנה קצרה, ולא יותר, כדי לא להעמיס על השרת. */
export async function overpassPost(query: string, fetchFn: typeof fetch = fetch, waitMs = 2500): Promise<Response> {
  const send = () => fetchFn(OVERPASS_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(query) });
  const res = await send();
  if (!overpassBusy(res.status)) return res;
  await new Promise((r) => setTimeout(r, waitMs));
  return send();
}

export interface TrailFeature {
  type: 'Feature';
  properties: { name: string; ref: string; color: string; network: string };
  geometry: { type: 'MultiLineString'; coordinates: [number, number][][] };
}

export interface Trails {
  fetchedAt: number;
  bbox: [number, number, number, number];
  features: TrailFeature[];
  truncated: boolean;
}

/** bbox של המסלול עם שוליים, בסדר south,west,north,east */
export function routeBbox(lat: number[], lon: number[], marginM = 1500): [number, number, number, number] {
  let s = Infinity, n = -Infinity, w = Infinity, e = -Infinity;
  for (let i = 0; i < lat.length; i++) {
    s = Math.min(s, lat[i]); n = Math.max(n, lat[i]);
    w = Math.min(w, lon[i]); e = Math.max(e, lon[i]);
  }
  const dLat = marginM / 111195;
  const dLon = marginM / (111195 * Math.max(0.2, Math.cos(((s + n) / 2) * Math.PI / 180)));
  return [s - dLat, w - dLon, n + dLat, e + dLon];
}

/** "out geom" ולא "out tags geom": ברמת tags ה-API אינו מחזיר את חברי היחס, ובלעדיהם אין גיאומטריה */
export function overpassQuery(bbox: [number, number, number, number]): string {
  const b = bbox.map((v) => v.toFixed(5)).join(',');
  return `[out:json][timeout:25][maxsize:16777216];relation["route"~"^(hiking|foot)$"](${b});out geom(${b});`;
}

const NAMED: Record<string, string> = {
  red: '#d32f2f', blue: '#1e63d0', green: '#2e7d32', black: '#111111', yellow: '#f5c400', orange: '#ef6c00',
  purple: '#7b1fa2', violet: '#7b1fa2', brown: '#795548', white: '#ffffff', gray: '#757575', grey: '#757575', pink: '#e91e63',
};
export const DEFAULT_TRAIL_COLOR = '#8e24aa';

/**
 * צבע הסימון: קודם הצבע הראשון ב-osmc:symbol (צבע השביל), אחר כך התג colour.
 * בארץ השבילים מתויגים למשל "blue:white:blue_stripe". ערך לא מוכר מקבל צבע ברירת מחדל ולא ניחוש.
 */
export function trailColor(tags: Record<string, string>): string {
  const sym = tags['osmc:symbol'];
  const candidates = [sym ? sym.split(':')[0] : '', tags.colour ?? '', tags.color ?? ''];
  for (const c of candidates) {
    const v = c.trim().toLowerCase();
    if (!v) continue;
    if (NAMED[v]) return NAMED[v];
    if (/^#[0-9a-f]{6}$/.test(v) || /^#[0-9a-f]{3}$/.test(v)) return v;
  }
  return DEFAULT_TRAIL_COLOR;
}

const clean = (s: unknown, max: number) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f]/g, ' ').slice(0, max) : '');

/** ממיר תשובת Overpass (out geom) לרשימת שבילים. גיאומטריה חסרה או פגומה מדולגת. */
export function parseOverpass(json: any, bbox: [number, number, number, number], now = Date.now(), maxPoints = 150000): Trails {
  const features: TrailFeature[] = [];
  let points = 0;
  let truncated = false;
  const elements: any[] = Array.isArray(json?.elements) ? json.elements : [];
  for (const el of elements) {
    if (el?.type !== 'relation' || !Array.isArray(el.members)) continue;
    const tags: Record<string, string> = el.tags && typeof el.tags === 'object' ? el.tags : {};
    const lines: [number, number][][] = [];
    for (const m of el.members) {
      if (m?.type !== 'way' || !Array.isArray(m.geometry)) continue;
      const line: [number, number][] = [];
      for (const g of m.geometry) {
        if (g && Number.isFinite(g.lat) && Number.isFinite(g.lon)) line.push([Math.round(g.lon * 1e5) / 1e5, Math.round(g.lat * 1e5) / 1e5]);
      }
      if (line.length >= 2) {
        if (points + line.length > maxPoints) { truncated = true; break; }
        points += line.length;
        lines.push(line);
      }
    }
    if (lines.length) {
      features.push({
        type: 'Feature',
        properties: { name: clean(tags['name:he'] ?? tags.name, 80), ref: clean(tags.ref, 16), color: trailColor(tags), network: clean(tags.network, 8) },
        geometry: { type: 'MultiLineString', coordinates: lines },
      });
    }
    if (truncated) break;
  }
  return { fetchedAt: now, bbox, features, truncated };
}

export class TrailsError extends Error {}

export async function fetchTrails(lat: number[], lon: number[], fetchFn: typeof fetch = fetch): Promise<Trails> {
  const bbox = routeBbox(lat, lon);
  if ((bbox[2] - bbox[0]) * (bbox[3] - bbox[1]) > 1.5) {
    throw new TrailsError('אזור המסלול גדול מדי לטעינת סימון שבילים בבקשה אחת.');
  }
  let res: Response;
  try {
    res = await overpassPost(overpassQuery(bbox), fetchFn);
  } catch {
    throw new TrailsError('אין חיבור לשרת Overpass (סימון שבילים). נסה שוב מאוחר יותר.');
  }
  if (overpassBusy(res.status)) throw new TrailsError('שרת Overpass עמוס כרגע. נסה שוב בעוד כמה דקות.');
  if (!res.ok) throw new TrailsError(`שרת Overpass החזיר שגיאה (HTTP ${res.status}).`);
  let json: any;
  try {
    json = await res.json();
  } catch {
    throw new TrailsError('התקבלה מ-Overpass תשובה שאינה ניתנת לקריאה.');
  }
  if (typeof json?.remark === 'string' && /error|timed out/i.test(json.remark)) {
    throw new TrailsError('שרת Overpass לא סיים את השאילתה בזמן. נסה שוב מאוחר יותר.');
  }
  return parseOverpass(json, bbox);
}
