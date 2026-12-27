/** חיפוש מקומות לפי שם, מאינדקס שנבנה מנתוני OpenStreetMap (mapbuild/places.mjs). עובד בלי רשת אחרי הטעינה הראשונה. */
import { mapCache } from './mapcache';

export const PLACES_FILE = 'places.json.gz';

export interface Place { name: string; kind: string; lat: number; lon: number; alt: string }
export interface PlaceIndex { items: Place[]; keys: string[] }

export class PlacesError extends Error {}

export const KIND_NAMES: Record<string, string> = {
  city: 'עיר', town: 'עיר', village: 'יישוב', locality: 'מקום', peak: 'הר / פסגה', spring: 'מעיין', water: 'מקווה מים', stream: 'נחל',
  reserve: 'שמורה / גן לאומי', viewpoint: 'תצפית', camp: 'חניון', site: 'אתר', cave: 'מערה', junction: 'צומת', mine: 'נקודה שלי',
};
const KIND_RANK: Record<string, number> = { city: 0, town: 1, reserve: 2, village: 3, peak: 3, stream: 4, spring: 4, site: 5, viewpoint: 5, camp: 5, water: 6, cave: 6, junction: 6, locality: 7 };

/** סוגי המקומות שמצוירים על המפה מתוך הרשימה: אלה שאינם כבר בשכבת נקודות העניין של אריחי המפה */
export const MAP_PLACE_KINDS = ['site', 'water', 'locality'];
// נקודות אישיות ('mine') מצוירות בשכבה משלהן, ולכן אינן ברשימה הזו

/** נקודות למפה, כ-GeoJSON */
export function placesGeoJson(idx: PlaceIndex, kinds = MAP_PLACE_KINDS): { type: 'FeatureCollection'; features: any[] } {
  return { type: 'FeatureCollection', features: idx.items.filter((p) => kinds.includes(p.kind)).map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: { name: p.name, kind: p.kind } })) };
}

/** נרמול להשוואה: בלי ניקוד, גרשיים ומקפים, אותיות סופיות כרגילות, אותיות קטנות */
export function norm(s: string): string {
  return s.normalize('NFKD').replace(/\u05BE/g, ' ').replace(/[\u0591-\u05C7\u0300-\u036f]/g, '').replace(/["'`׳״’]/g, '').replace(/[-־–_.,()]/g, ' ')
    .replace(/ך/g, 'כ').replace(/ם/g, 'מ').replace(/ן/g, 'נ').replace(/ף/g, 'פ').replace(/ץ/g, 'צ')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

export function parsePlaces(json: any): PlaceIndex {
  if (json?.format !== 'trekweather-places-1' || !Array.isArray(json.kinds) || !Array.isArray(json.items)) throw new PlacesError('קובץ המקומות אינו בפורמט המוכר.');
  const items: Place[] = [];
  const keys: string[] = [];
  for (const r of json.items) {
    if (!Array.isArray(r) || typeof r[0] !== 'string') continue;
    const lat = r[2] / 1e5, lon = r[3] / 1e5, kind = json.kinds[r[1]];
    if (typeof kind !== 'string' || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) continue;
    const alt = typeof r[4] === 'string' ? r[4] : '';
    items.push({ name: r[0], kind, lat, lon, alt });
    keys.push(norm(r[0]) + (alt ? '|' + norm(alt) : ''));
  }
  return { items, keys };
}

const distKm = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const dy = (a.lat - b.lat) * 111.2, dx = (a.lon - b.lon) * 111.2 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
};

export interface Hit { place: Place; km: number | null }

/** דירוג: התאמה מלאה, אחריה תחילת שם, תחילת מילה, ואז מופע כלשהו. בתוך כל דרגה: סוג המקום, ואז הקרבה למרכז המפה. */
export function searchPlaces(idx: PlaceIndex, query: string, near: { lat: number; lon: number } | null, limit = 30): Hit[] {
  const q = norm(query);
  if (q.length < 2) return [];
  const scored: { i: number; s: number; km: number | null }[] = [];
  for (let i = 0; i < idx.keys.length; i++) {
    const k = idx.keys[i];
    const at = k.indexOf(q);
    if (at < 0) continue;
    let tier = 3;
    for (const part of k.split('|')) {
      if (part === q) tier = Math.min(tier, 0);
      else if (part.startsWith(q)) tier = Math.min(tier, 1);
      else if (part.includes(' ' + q)) tier = Math.min(tier, 2);
    }
    const p = idx.items[i];
    const km = near ? distKm(near, p) : null;
    scored.push({ i, km, s: tier * 1000 + (KIND_RANK[p.kind] ?? 8) * 100 + Math.min(99, (km ?? 0) / 5) });
  }
  scored.sort((a, b) => a.s - b.s);
  return scored.slice(0, limit).map((x) => ({ place: idx.items[x.i], km: x.km }));
}

/** קואורדינטות שהוקלדו ישירות: "31.4612, 35.3921" */
export function parseCoords(q: string): { lat: number; lon: number } | null {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(q);
  if (!m) return null;
  const lat = +m[1], lon = +m[2];
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

async function gunzipJson(res: Response): Promise<any> {
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text());
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

let index: Promise<PlaceIndex> | null = null;

export const mergeIndexes = (list: PlaceIndex[]): PlaceIndex => ({ items: list.flatMap((i) => i.items), keys: list.flatMap((i) => i.keys) });

/** אינדקס של אזור נוסף, רק מהעותק שנשמר בטלפון בזמן הורדת האזור. null אם אין. */
export async function loadSavedPlaces(url: string): Promise<PlaceIndex | null> {
  const res = await (await mapCache())?.match(url);
  if (!res) return null;
  try {
    return parsePlaces(await gunzipJson(res));
  } catch {
    return null;
  }
}

/** האינדקס: מהעותק השמור בטלפון, ואם אין, מהשרת (פעם אחת) */
export function loadPlaces(baseUrl: string, fetchFn: typeof fetch = fetch): Promise<PlaceIndex> {
  index ??= (async () => {
    const url = baseUrl + PLACES_FILE;
    const cache = await mapCache();
    let res = (await cache?.match(url)) ?? null;
    if (!res) {
      let net: Response;
      try {
        net = await fetchFn(url);
      } catch {
        throw new PlacesError('רשימת המקומות לא ירדה (אין חיבור). החיפוש יעבוד בלי רשת אחרי טעינה אחת עם רשת.');
      }
      if (!net.ok) throw new PlacesError(`רשימת המקומות אינה זמינה בשרת (HTTP ${net.status}).`);
      await cache?.put(url, net.clone()).catch(() => {});
      res = net;
    } else if (cache && typeof navigator !== 'undefined' && navigator.onLine) {
      // העותק השמור משמש מיד; ברקע בודקים אם נבנתה רשימה חדשה, והיא תיכנס לשימוש בפתיחה הבאה
      const old = res.headers.get('etag') ?? res.headers.get('last-modified');
      void fetchFn(url, { cache: 'no-cache' }).then(async (net) => {
        const cur = net.headers.get('etag') ?? net.headers.get('last-modified');
        if (net.ok && cur && cur !== old) await cache.put(url, net);
      }).catch(() => {});
    }
    try {
      return parsePlaces(await gunzipJson(res));
    } catch (e) {
      await cache?.delete(url).catch(() => {});
      throw e instanceof PlacesError ? e : new PlacesError('רשימת המקומות פגומה ולא נקראה.');
    }
  })();
  index.catch(() => { index = null; });
  return index;
}
