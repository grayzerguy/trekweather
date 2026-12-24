/** "הכן לאופליין": תכנון והורדה של מפת אזור המסלול, בתוך מגבלות תנאי השימוש של המקורות */
import type { Trip } from './types';
import { cacheKey, routeTiles, MAX_PARALLEL, PART_BYTES, PART_TILES, type Tile } from './tiles';
import { MAP_FETCH, mapCache } from './mapcache';

export const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const DEM_TILES = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
/** רמת הזום המרבית של אריחי הגובה. אריח של 512 פיקסלים ברמה 12 הוא כ-16 מ' לפיקסל בקו רוחב 33. */
export const DEM_MAXZOOM = 12;
export const DEM_MINZOOM = 9;
export const VECTOR_MAXZOOM = 14;
/** המפה אינה מתרחקת מתחת לרמה הזו. אריחי הרמות 0–5 מכסים יבשות שלמות, שוקלים כ-4MB ואינם שימושיים לטיול. */
export const MAP_MINZOOM = 6;

/** טווחי התווים שנשמרים לאופליין: לטינית, יוונית, קירילית, עברית, ערבית, דוונגרי וסימני פיסוק */
export const GLYPH_RANGES = ['0-255', '256-511', '768-1023', '1024-1279', '1280-1535', '1536-1791', '2304-2559', '8192-8447'];

export type Kind = 'style' | 'vector' | 'terrain';
export interface PackItem {
  url: string;
  key: string;
  kind: Kind;
  /** בקשה לשרת OpenFreeMap, שנספרת במגבלת ההורדה שלו */
  ofm: boolean;
}

export interface Pack {
  tripId: string;
  name: string;
  updatedAt: number;
  /** מפתח מטמון -> גודל בבייטים */
  sizes: Record<string, number>;
  kinds: Record<string, Kind>;
  planned: number;
  /** פריטים שתוכננו ועדיין לא ירדו (מגבלת הורדה, תקלה או ביטול) */
  remaining: number;
  failed: number;
}

export function packTotals(p: Pack): Record<Kind, { n: number; bytes: number }> {
  const t: Record<Kind, { n: number; bytes: number }> = { style: { n: 0, bytes: 0 }, vector: { n: 0, bytes: 0 }, terrain: { n: 0, bytes: 0 } };
  for (const [k, size] of Object.entries(p.sizes)) {
    const kind = p.kinds[k] ?? 'vector';
    t[kind].n++;
    t[kind].bytes += size;
  }
  return t;
}
export const packBytes = (p: Pack) => Object.values(p.sizes).reduce((a, b) => a + b, 0);

/** כתובות הגליפים והספרייטים של הסגנון */
export function styleAssets(style: any): string[] {
  const out: string[] = [];
  const fonts = new Set<string>();
  for (const l of style.layers ?? []) {
    const f = l.layout?.['text-font'];
    if (Array.isArray(f) && f.every((x: unknown) => typeof x === 'string')) fonts.add(f.join(','));
  }
  fonts.add('Noto Sans Regular');
  if (typeof style.glyphs === 'string') {
    for (const f of fonts) for (const r of GLYPH_RANGES) out.push(style.glyphs.replace('{fontstack}', encodeURIComponent(f)).replace('{range}', r));
  }
  if (typeof style.sprite === 'string') {
    for (const suffix of ['.json', '.png', '@2x.json', '@2x.png']) out.push(style.sprite + suffix);
  }
  return out;
}

const fill = (tpl: string, t: Tile) => tpl.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y));
const isOfm = (url: string) => url.startsWith('https://tiles.openfreemap.org/');

/**
 * רשימת הפריטים להורדה עבור מסלול. אריחי המפה: רמות הזום 6–14 לאורך המסלול, עם טבעת שכנים מרמה 11.
 * אריחי גובה: רמות 9–12, עם טבעת שכנים ברמות 11–12 (קווי הגובה נבנים מהאריח ומשמונת שכניו).
 */
export function planItems(lat: number[], lon: number[], style: any, vectorTpl: string): PackItem[] {
  const items: PackItem[] = [];
  const seen = new Set<string>();
  const add = (url: string, kind: Kind) => {
    const key = cacheKey(url);
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ url, key, kind, ofm: isOfm(url) });
  };
  for (const u of styleAssets(style)) add(u, 'style');
  for (const src of Object.values<any>(style.sources ?? {})) {
    if (src?.type === 'raster' && Array.isArray(src.tiles) && typeof src.tiles[0] === 'string') {
      const z = Math.min(MAP_MINZOOM, src.maxzoom ?? MAP_MINZOOM);
      for (const t of routeTiles(lat, lon, z, z, 99)) add(fill(src.tiles[0], t), 'style');
    }
  }
  for (const t of routeTiles(lat, lon, MAP_MINZOOM, VECTOR_MAXZOOM, 11)) add(fill(vectorTpl, t), 'vector');
  for (const t of routeTiles(lat, lon, DEM_MINZOOM, DEM_MAXZOOM, 11)) add(fill(DEM_TILES, t), 'terrain');
  return items;
}

export interface Progress {
  done: number;
  total: number;
  bytes: number;
}

export class PackError extends Error {}

export interface DownloadDeps {
  fetchFn?: typeof fetch;
  cache?: Cache;
  onProgress?: (p: Progress) => void;
  signal?: AbortSignal;
  previous?: Pack | null;
  /** המסלול כולו בתוך מפה אזורית שכבר בטלפון: אין צורך להוריד את אריחי המפה שלו */
  skipVector?: boolean;
}

/**
 * מוריד חלק אחד של חבילת האופליין. כל קריאה היא הורדה אחת שהמשתמש התחיל: לכל היותר PART_TILES בקשות
 * ו-PART_BYTES בייטים מ-OpenFreeMap, ועד 4 בקשות במקביל. מה שכבר במטמון אינו מורד שוב ואינו נספר.
 * מה שנשאר מדווח ב-remaining, והמשתמש ממשיך בלחיצה נוספת.
 */
export async function downloadPack(trip: Pick<Trip, 'id' | 'name' | 'lat' | 'lon'>, deps: DownloadDeps = {}): Promise<Pack> {
  const fetchFn = deps.fetchFn ?? fetch;
  const cache = deps.cache ?? (await mapCache());
  if (!cache) throw new PackError('הדפדפן הזה אינו תומך בשמירת מפות לאופליין.');
  const getJson = async (url: string) => {
    let res: Response;
    try {
      res = await fetchFn(url, { ...MAP_FETCH, signal: deps.signal });
    } catch {
      throw new PackError('אין חיבור לשרת המפות. מפת האופליין לא עודכנה.');
    }
    if (!res.ok) throw new PackError(`שרת המפות החזיר שגיאה (HTTP ${res.status}). מפת האופליין לא עודכנה.`);
    const copy = res.clone();
    let json: any;
    try {
      json = await res.json();
    } catch {
      throw new PackError('התקבלה משרת המפות תשובה שאינה ניתנת לקריאה.');
    }
    return { json, copy };
  };

  const style = await getJson(STYLE_URL);
  const vecSrc = Object.values<any>(style.json.sources ?? {}).find((s) => s?.type === 'vector' && typeof s.url === 'string');
  if (!vecSrc) throw new PackError('מבנה סגנון המפה השתנה ואינו מוכר. מפת האופליין לא עודכנה.');
  const tj = await getJson(vecSrc.url);
  const vectorTpl = tj.json?.tiles?.[0];
  if (typeof vectorTpl !== 'string') throw new PackError('רשימת האריחים של שרת המפות אינה מוכרת. מפת האופליין לא עודכנה.');

  const prev = deps.previous ?? null;
  const pack: Pack = {
    tripId: trip.id, name: prev?.name ?? trip.name, updatedAt: Date.now(),
    sizes: { ...(prev?.sizes ?? {}) }, kinds: { ...(prev?.kinds ?? {}) }, planned: 0, remaining: 0, failed: 0,
  };
  const store = async (key: string, kind: Kind, res: Response) => {
    const blob = await res.blob();
    await cache.put(key, new Response(blob, { headers: { 'Content-Type': res.headers.get('Content-Type') ?? 'application/octet-stream' } }));
    pack.sizes[key] = blob.size;
    pack.kinds[key] = kind;
    return blob.size;
  };
  let ofmRequests = 2;
  let ofmBytes = 0;
  try {
    ofmBytes += await store(cacheKey(STYLE_URL), 'style', style.copy);
    ofmBytes += await store(cacheKey(vecSrc.url), 'style', tj.copy);
  } catch (e) {
    throw new PackError(quotaText(e) ?? 'שמירת המפה בטלפון נכשלה.');
  }

  const items = planItems(trip.lat, trip.lon, style.json, vectorTpl).filter((it) => !(deps.skipVector && it.kind === 'vector'));
  pack.planned = items.length + 2;
  // מה שכבר שמור אינו מורד שוב
  const todo: PackItem[] = [];
  for (const it of items) {
    if (pack.sizes[it.key] != null && (await cache.match(it.key))) continue;
    delete pack.sizes[it.key];
    todo.push(it);
  }
  let done = items.length - todo.length;
  let bytes = 0;
  const report = () => deps.onProgress?.({ done, total: items.length, bytes });
  report();

  let next = 0;
  let stop: string | null = null;
  const worker = async () => {
    while (!stop) {
      if (deps.signal?.aborted) { stop = 'בוטל.'; break; }
      const it = todo[next];
      if (!it) break;
      if (it.ofm && (ofmRequests >= PART_TILES || ofmBytes >= PART_BYTES)) {
        // מגבלת ההורדה של OpenFreeMap: מדלגים על שאר הפריטים שלו בחלק הזה
        next++;
        pack.remaining++;
        continue;
      }
      next++;
      if (it.ofm) ofmRequests++;
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok && !stop; attempt++) {
        try {
          const res = await fetchFn(it.url, { ...MAP_FETCH, signal: deps.signal });
          if (res.status === 404 || res.status === 204) { ok = true; break; } // אין אריח במקום הזה
          if (!res.ok) continue;
          const size = await store(it.key, it.kind, res);
          bytes += size;
          if (it.ofm) ofmBytes += size;
          ok = true;
        } catch (e) {
          const q = quotaText(e);
          if (q) { stop = q; break; }
          if (deps.signal?.aborted) { stop = 'בוטל.'; break; }
        }
      }
      if (ok) done++;
      else if (!stop) pack.failed++;
      else pack.remaining++;
      report();
    }
  };
  await Promise.all(Array.from({ length: MAX_PARALLEL }, worker));
  pack.remaining += todo.length - next;
  pack.updatedAt = Date.now();
  if (stop && stop !== 'בוטל.') {
    (pack as Pack & { stopReason?: string }).stopReason = stop;
  }
  return pack;
}

/**
 * שומר את מה שהמפה צריכה מעבר לאריחים: הסגנון, רשימת האריחים, הגופנים והסמלים (כ-30 קבצים קטנים).
 * נדרש כדי שמפה אזורית שירדה תוצג בלי רשת גם למסלול שלא הוכן לאופליין.
 */
export async function downloadStyleAssets(deps: { fetchFn?: typeof fetch; cache?: Cache; signal?: AbortSignal } = {}): Promise<{ saved: number; failed: number }> {
  const fetchFn = deps.fetchFn ?? fetch;
  const cache = deps.cache ?? (await mapCache());
  if (!cache) throw new PackError('הדפדפן הזה אינו תומך בשמירת מפות לאופליין.');
  const put = async (url: string, res: Response) => cache.put(cacheKey(url), new Response(await res.blob(), { headers: { 'Content-Type': res.headers.get('Content-Type') ?? 'application/octet-stream' } }));
  let styleRes: Response;
  try {
    styleRes = await fetchFn(STYLE_URL, { ...MAP_FETCH, signal: deps.signal });
  } catch {
    throw new PackError('אין חיבור לשרת המפות. סגנון המפה לא נשמר.');
  }
  if (!styleRes.ok) throw new PackError(`שרת המפות החזיר שגיאה (HTTP ${styleRes.status}).`);
  const style = await styleRes.clone().json();
  await put(STYLE_URL, styleRes);
  const urls = styleAssets(style);
  for (const src of Object.values<any>(style.sources ?? {})) if (src?.type === 'vector' && typeof src.url === 'string') urls.push(src.url);
  let saved = 1, failed = 0, next = 0;
  const worker = async () => {
    while (next < urls.length && !deps.signal?.aborted) {
      const url = urls[next++];
      if (await cache.match(cacheKey(url))) { saved++; continue; }
      try {
        const res = await fetchFn(url, { ...MAP_FETCH, signal: deps.signal });
        if (res.ok) { await put(url, res); saved++; } else if (res.status !== 404) failed++;
      } catch {
        failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: MAX_PARALLEL }, worker));
  return { saved, failed };
}

function quotaText(e: unknown): string | null {
  return (e as { name?: string })?.name === 'QuotaExceededError' ? 'אין מספיק מקום פנוי בטלפון לשמירת המפה.' : null;
}

/** מוחק מהמטמון את האריחים של חבילה, חוץ מאלה שחבילות אחרות משתמשות בהם */
export async function removePackFiles(pack: Pack, others: Pack[], cache?: Cache | null): Promise<number> {
  const c = cache ?? (await mapCache());
  if (!c) return 0;
  const shared = new Set<string>();
  for (const o of others) if (o.tripId !== pack.tripId) for (const k of Object.keys(o.sizes)) shared.add(k);
  let n = 0;
  for (const k of Object.keys(pack.sizes)) {
    if (shared.has(k)) continue;
    if (await c.delete(k)) n++;
  }
  return n;
}
