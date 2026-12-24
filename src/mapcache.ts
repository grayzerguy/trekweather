/** מטמון המפות לאופליין ב-Cache Storage, וגישה אחידה למשאבי מפה: קודם מהמטמון, אחר כך מהרשת */
import { cacheKey } from './tiles';

export const MAP_CACHE = 'tw-map-v1';

export function mapCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return Promise.resolve(null);
  return caches.open(MAP_CACHE).catch(() => null);
}

export class OfflineMiss extends Error {}

/**
 * הבקשות לשרתי המפות נשלחות עם Referer של האפליקציה (בלי החלק שאחרי #).
 * תנאי השימוש של OpenFreeMap מבקשים שהאפליקציה תזוהה, ובדפדפן ה-Referer הוא הזיהוי.
 */
export const MAP_FETCH: RequestInit = { referrerPolicy: 'no-referrer-when-downgrade', credentials: 'omit' };

/** משאב מפה: מהמטמון אם קיים, אחרת מהרשת. אינו כותב למטמון; רק "הכן לאופליין" כותב. */
export async function cachedFetch(url: string, signal?: AbortSignal): Promise<Response> {
  const c = await mapCache();
  const hit = c ? await c.match(cacheKey(url)) : undefined;
  if (hit) return hit;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new OfflineMiss('לא נשמר לאופליין: ' + url);
  return fetch(url, { ...MAP_FETCH, signal });
}

/** JSON של סגנון או TileJSON: קודם מהרשת (עם מגבלת זמן) כדי לקבל גרסה עדכנית, ואם אין רשת מהמטמון */
export async function freshJson(url: string, timeoutMs = 6000): Promise<{ json: any; fromCache: boolean }> {
  const c = await mapCache();
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...MAP_FETCH, signal: ac.signal });
      if (res.ok) return { json: await res.json(), fromCache: false };
    } catch {
      /* ממשיכים למטמון */
    } finally {
      clearTimeout(timer);
    }
  }
  const hit = c ? await c.match(cacheKey(url)) : undefined;
  if (hit) return { json: await hit.json(), fromCache: true };
  throw new OfflineMiss('אין רשת והמשאב לא נשמר לאופליין: ' + url);
}
