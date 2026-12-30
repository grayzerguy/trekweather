/** אזהרות רשמיות משירות האזהרות (Cloudflare Worker): הגדרות החיבור, משיכה, ועותק שמור עם גיל הנתונים */
import { getKv, putKv } from './store';

export interface AlertsConfig {
  url: string;
  key: string;
}

export interface AlertItem { id: string; title: string; text: string; pub: number | null; link: string }
export interface ImsFeed { area: string; type: string; build: number | null; readAt: number | null; error: string | null; items: AlertItem[] }
export interface AlertsData {
  now: number;
  ims: { lastOk: number | null; lastAttempt: number | null; error: string | null; link: string; credit: string; feeds: ImsFeed[] };
  rtg: { status: 'unknown' | 'ok' | 'blocked' | 'disallowed' | 'no-feed' | 'error'; detail: string; lastOk: number | null; lastAttempt: number | null; link: string; items: AlertItem[] };
  push: { areas: string[]; types: string[]; pending: number; lastDaily: string };
}
export interface AlertsCache {
  fetchedAt: number;
  data: AlertsData;
}

export const IMS_LINK = 'https://ims.gov.il/he/warnings';
export const RTG_LINK = 'https://www.parks.org.il/category/newsflash/';
export const AREA_NAMES: Record<string, string> = { south: 'דרום', center: 'מרכז', north: 'צפון', country: 'כל הארץ' };
export const TYPE_NAMES: Record<string, string> = { flood: 'שיטפונות', storm: 'סערה', fire: 'סכנת שרפות', general: 'כללי', visibility: 'ראות', sea: 'ים' };
/** אחרי כמה זמן בלי קריאה מוצלחת של המקור הנתונים מוצגים כתקלה */
export const SOURCE_STALE_MS = 45 * 60000;

export class AlertsError extends Error {}

/** מנקה כתובת שהודבקה: רק https, בלי נתיב, ורק בכתובת workers.dev (מדיניות האבטחה של האפליקציה מתירה רק אותה) */
export function normalizeUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim().includes('://') ? raw.trim() : 'https://' + raw.trim());
    return u.protocol === 'https:' && u.hostname.endsWith('.workers.dev') ? u.origin : null;
  } catch {
    return null;
  }
}

export const getAlertsConfig = async (): Promise<AlertsConfig | null> => (await getKv<AlertsConfig>('alerts-config')) ?? null;
export const saveAlertsConfig = (c: AlertsConfig | null) => putKv('alerts-config', c);
export const getAlertsCache = async (): Promise<AlertsCache | null> => (await getKv<AlertsCache>('alerts-cache')) ?? null;

function valid(d: any): d is AlertsData {
  return !!d && typeof d.now === 'number' && Array.isArray(d.ims?.feeds) && Array.isArray(d.rtg?.items) && typeof d.rtg?.status === 'string';
}

async function call(cfg: AlertsConfig, path: string, method: string, fetchFn: typeof fetch): Promise<any> {
  let res: Response;
  try {
    res = await fetchFn(cfg.url + path, { method, headers: { Authorization: 'Bearer ' + cfg.key } });
  } catch {
    throw new AlertsError('אין חיבור לשירות האזהרות.');
  }
  if (res.status === 401) throw new AlertsError('שירות האזהרות דחה את המפתח. בדוק את המפתח במסך ההגדרות.');
  if (res.status === 503) throw new AlertsError('שירות האזהרות עוד לא הוגדר עד הסוף (חסר סוד ב-Cloudflare).');
  let body: any = null;
  try { body = await res.json(); } catch { /* מטופל למטה */ }
  if (!res.ok && path !== '/test') throw new AlertsError(`שירות האזהרות החזיר שגיאה (HTTP ${res.status}).`);
  if (body == null) throw new AlertsError('התקבלה משירות האזהרות תשובה שאינה ניתנת לקריאה.');
  return body;
}

export async function fetchAlerts(cfg: AlertsConfig, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<AlertsCache> {
  const data = await call(cfg, '/alerts', 'GET', fetchFn);
  if (!valid(data)) throw new AlertsError('התקבלה משירות האזהרות תשובה במבנה לא מוכר.');
  const cache = { fetchedAt: now, data };
  await putKv('alerts-cache', cache).catch(() => {});
  return cache;
}

export async function sendTestPush(cfg: AlertsConfig, fetchFn: typeof fetch = fetch): Promise<boolean> {
  return (await call(cfg, '/test', 'POST', fetchFn))?.sent === true;
}

export interface OfficialState { configured: boolean; cache: AlertsCache | null; error: string }
/** מצב האזהרות הרשמיות למסכים שאינם כרטיס האזהרות: מהמטמון אם הוא טרי, אחרת קריאה לשירות. תקלה מוחזרת כתקלה, לא כ"אין אזהרות". */
export async function loadOfficial(maxAgeMs = 10 * 60000, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<OfficialState> {
  const cfg = await getAlertsConfig().catch(() => null);
  if (!cfg) return { configured: false, cache: null, error: '' };
  let cache = await getAlertsCache().catch(() => null);
  let error = '';
  if (!cache || now - cache.fetchedAt > maxAgeMs) {
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new AlertsError('אין רשת.');
      cache = await fetchAlerts(cfg, fetchFn, now);
    } catch (e) { error = e instanceof AlertsError ? e.message : 'שירות האזהרות לא נענה.'; }
  }
  return { configured: true, cache, error };
}
/** אזהרה על סופות רעמים או ברקים, לפי הנוסח של השמ"ט */
export const isThunderAlert = (i: AlertItem): boolean => /רעמים|ברקים/.test(i.title + ' ' + i.text);

export interface ImsView {
  /** ok: המקור נקרא לאחרונה במלואו. partial: חלק מהערוצים בתקלה. stale: לא נקרא זמן רב. never: מעולם לא נקרא. */
  state: 'ok' | 'partial' | 'stale' | 'never';
  /** מתי המקור נקרא בהצלחה לאחרונה */
  asOf: number | null;
  active: { area: string; type: string; item: AlertItem }[];
  failedFeeds: string[];
}

/** מצב אזהרות השמ"ט להצגה. אזהרה שמופיעה בכמה ערוצים מוצגת פעם אחת, עם כל האזורים. */
export function imsView(d: AlertsData, now: number): ImsView {
  const failed = d.ims.feeds.filter((f) => f.error).map((f) => `${TYPE_NAMES[f.type] ?? f.type}, ${AREA_NAMES[f.area] ?? f.area}`);
  const seen = new Map<string, { area: string; type: string; item: AlertItem }>();
  for (const f of d.ims.feeds) for (const item of f.items) {
    // לפי הנוסח בלבד: השמ"ט מפרסם אותה אזהרה בכמה ערוצים עם מזהה שונה
    const key = (item.text || item.title).replace(/\s+/g, ' ').trim().slice(0, 300);
    const prev = seen.get(key);
    if (prev) { if (!prev.area.split(',').includes(f.area) && f.area !== 'country') prev.area += ',' + f.area; }
    else seen.set(key, { area: f.area, type: f.type, item });
  }
  const asOf = d.ims.lastOk;
  const state: ImsView['state'] = asOf == null ? 'never' : now - asOf > SOURCE_STALE_MS ? 'stale' : failed.length || d.ims.error ? 'partial' : 'ok';
  return { state, asOf, active: [...seen.values()], failedFeeds: failed };
}
