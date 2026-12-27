/** חיבור המפה האזורית למפה: פתיחת הקבצים השמורים (או שכבת השבילים מרחוק) והגשת אריחים מהם */
import { FetchSource, PMTiles } from 'pmtiles';
import { ChunkSource, fileComplete, tileInBounds, type RegionState } from './region';
import { regionsBase } from './regions';
import { chunkStore, getRegion, listRegions } from './store';

export const REGION = 'israel';
/** גבולות קובץ ישראל, לשימוש לפני שהקובץ ירד (שכבת השבילים נקראת אז ישירות מהשרת) */
export const REGION_BOUNDS: [number, number, number, number] = [34, 29.44, 35.915, 33.454];
export const regionBaseUrl = () => new URL('./maps/', location.href.split('#')[0]).href;

let state: RegionState | null = null;
let base: PMTiles | null = null;
let trails: PMTiles | null = null;
let trailsRemote = false;

/** אזורים נוספים שירדו לטלפון (חו"ל). ריק כל עוד התכונה כבויה. */
interface Extra { id: string; bounds: [number, number, number, number]; base: PMTiles | null; trails: PMTiles | null }
let extras: Extra[] = [];
export const extraRegionIds = () => extras.map((e) => e.id);

/** שכבת שבילים עדכנית מהרשת, כשהעותק שבטלפון נבנה לפני הגרסה שבאתר. בלי רשת, או אם הבדיקה לא עונה תוך 2.5 שניות: null. */
let trailsFresh: PMTiles | null = null;
async function newerRemoteTrails(localBuiltAt: string): Promise<PMTiles | null> {
  if (!import.meta.env.PROD || navigator.onLine === false) return null;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 2500);
    const res = await fetch(regionBaseUrl() + 'maps.json', { cache: 'no-store', signal: ctl.signal });
    clearTimeout(timer);
    const m = res.ok ? await res.json() : null;
    if (typeof m?.builtAt !== 'string' || m.builtAt === localBuiltAt) return null;
    return new PMTiles(new FetchSource(regionBaseUrl() + 'trails.pmtiles?v=' + encodeURIComponent(m.builtAt)));
  } catch {
    return null;
  }
}
/** האם שכבת השבילים מוצגת מהרשת כי העותק שבטלפון ישן יותר */
export const trailsNewerOnline = () => !!trailsFresh;

/** טוען מחדש את מצב המפה האזורית. נקרא בפתיחת מפה ואחרי הורדה או מחיקה. */
export async function openRegion(): Promise<RegionState | null> {
  state = (await getRegion(REGION).catch(() => undefined)) ?? null;
  trailsFresh = null;
  base = fileComplete(state?.files.base) ? new PMTiles(new ChunkSource(chunkStore, REGION, 'base', state!.files.base!.bytes)) : null;
  if (fileComplete(state?.files.trails)) {
    trails = new PMTiles(new ChunkSource(chunkStore, REGION, 'trails', state!.files.trails!.bytes));
    trailsRemote = false;
    trailsFresh = await newerRemoteTrails(state!.builtAt);
  } else if (import.meta.env.PROD) {
    // בלי הורדה: רק האריחים שמוצגים נקראים מהשרת, בבקשות טווח
    trails = new PMTiles(new FetchSource(regionBaseUrl() + 'trails.pmtiles'));
    trailsRemote = true;
  } else {
    trails = null;
  }
  extras = [];
  if (regionsBase()) {
    for (const st of await listRegions().catch(() => [] as RegionState[])) {
      if (st.region === REGION || !st.bounds) continue;
      const b = fileComplete(st.files.base) ? new PMTiles(new ChunkSource(chunkStore, st.region, 'base', st.files.base!.bytes)) : null;
      const t = fileComplete(st.files.trails) ? new PMTiles(new ChunkSource(chunkStore, st.region, 'trails', st.files.trails!.bytes)) : null;
      if (b || t) extras.push({ id: st.region, bounds: st.bounds, base: b, trails: t });
    }
  }
  return state;
}

export const regionState = () => state;
export const regionBounds = (): [number, number, number, number] => state?.bounds ?? REGION_BOUNDS;
export const hasLocalBase = () => !!base;

async function extraTile(kind: 'base' | 'trails', z: number, x: number, y: number, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  for (const e of extras) {
    const src = e[kind];
    if (!src || !tileInBounds(e.bounds, z, x, y)) continue;
    const t = await src.getZxy(z, x, y, signal);
    if (t) return t.data;
  }
  return null;
}

const EMPTY = new ArrayBuffer(0);

/** אריח ממפת הבסיס האזורית, או null אם האזור לא ירד או שהאריח מחוץ לו */
export async function regionBaseTile(z: number, x: number, y: number, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  if (z > 14) return null;
  // רמות הזום הנמוכות בקבצים מכילות רק את האזור עצמו; שם עדיף אריח עולמי מהרשת אם יש
  if (z < 7 && navigator.onLine !== false) return null;
  if (!base || !tileInBounds(regionBounds(), z, x, y)) return extras.length ? extraTile('base', z, x, y, signal) : null;
  const t = await base.getZxy(z, x, y, signal);
  if (t) return t.data;
  // תיבות חוסמות של אזורים שכנים יכולות לחפוף; אריח שחסר כאן עשוי להיות באזור אחר
  const other = extras.length ? await extraTile('base', z, x, y, signal) : null;
  return other ?? (z >= 7 ? EMPTY : null);
}

/** אריח משכבת השבילים והנקודות. ריק כשאין נתונים, כדי שהמפה לא תדווח על תקלה. */
export async function regionTrailTile(z: number, x: number, y: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  if (!trails || !tileInBounds(regionBounds(), z, x, y)) return (extras.length ? await extraTile('trails', z, x, y, signal) : null) ?? EMPTY;
  const fallback = async () => (extras.length ? await extraTile('trails', z, x, y, signal) : null) ?? EMPTY;
  if (trailsRemote && navigator.onLine === false) return fallback();
  // העותק שבטלפון ישן מהגרסה שבאתר: כשיש רשת, האריחים שמוצגים נקראים מהגרסה החדשה. תקלה מחזירה לעותק שבטלפון.
  if (trailsFresh && navigator.onLine !== false) {
    try {
      const t = await trailsFresh.getZxy(z, x, y, signal);
      if (t) return t.data;
    } catch { /* ממשיך לעותק המקומי */ }
  }
  try {
    return (await trails.getZxy(z, x, y, signal))?.data ?? (await fallback());
  } catch (e) {
    if (trailsRemote) return fallback();
    throw e;
  }
}
