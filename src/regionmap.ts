/** חיבור המפה האזורית למפה: פתיחת הקבצים השמורים (או שכבת השבילים מרחוק) והגשת אריחים מהם */
import { FetchSource, PMTiles } from 'pmtiles';
import { ChunkSource, fileComplete, tileInBounds, type RegionState } from './region';
import { chunkStore, getRegion } from './store';

export const REGION = 'israel';
/** גבולות קובץ ישראל, לשימוש לפני שהקובץ ירד (שכבת השבילים נקראת אז ישירות מהשרת) */
export const REGION_BOUNDS: [number, number, number, number] = [34, 29.44, 35.915, 33.454];
export const regionBaseUrl = () => new URL('./maps/', location.href.split('#')[0]).href;

let state: RegionState | null = null;
let base: PMTiles | null = null;
let trails: PMTiles | null = null;
let trailsRemote = false;

/** טוען מחדש את מצב המפה האזורית. נקרא בפתיחת מפה ואחרי הורדה או מחיקה. */
export async function openRegion(): Promise<RegionState | null> {
  state = (await getRegion(REGION).catch(() => undefined)) ?? null;
  base = fileComplete(state?.files.base) ? new PMTiles(new ChunkSource(chunkStore, REGION, 'base', state!.files.base!.bytes)) : null;
  if (fileComplete(state?.files.trails)) {
    trails = new PMTiles(new ChunkSource(chunkStore, REGION, 'trails', state!.files.trails!.bytes));
    trailsRemote = false;
  } else if (import.meta.env.PROD) {
    // בלי הורדה: רק האריחים שמוצגים נקראים מהשרת, בבקשות טווח
    trails = new PMTiles(new FetchSource(regionBaseUrl() + 'trails.pmtiles'));
    trailsRemote = true;
  } else {
    trails = null;
  }
  return state;
}

export const regionState = () => state;
export const regionBounds = (): [number, number, number, number] => state?.bounds ?? REGION_BOUNDS;
export const hasLocalBase = () => !!base;

const EMPTY = new ArrayBuffer(0);

/** אריח ממפת הבסיס האזורית, או null אם האזור לא ירד או שהאריח מחוץ לו */
export async function regionBaseTile(z: number, x: number, y: number, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  if (!base || z > 14 || !tileInBounds(regionBounds(), z, x, y)) return null;
  // רמות הזום הנמוכות בקובץ מכילות רק את ישראל; שם עדיף אריח עולמי מהרשת אם יש
  if (z < 7 && navigator.onLine !== false) return null;
  const t = await base.getZxy(z, x, y, signal);
  return t ? t.data : z >= 7 ? EMPTY : null;
}

/** אריח משכבת השבילים והנקודות. ריק כשאין נתונים, כדי שהמפה לא תדווח על תקלה. */
export async function regionTrailTile(z: number, x: number, y: number, signal?: AbortSignal): Promise<ArrayBuffer> {
  if (!trails || !tileInBounds(regionBounds(), z, x, y)) return EMPTY;
  if (trailsRemote && navigator.onLine === false) return EMPTY;
  try {
    return (await trails.getZxy(z, x, y, signal))?.data ?? EMPTY;
  } catch (e) {
    if (trailsRemote) return EMPTY;
    throw e;
  }
}
