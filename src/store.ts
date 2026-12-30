import type { Trip } from './types';
import { mergeSettings, type Settings } from './settings';
import type { Pack } from './offline';
import type { Trails } from './trails';
import type { ChunkStore, RegionState } from './region';
import type { Track } from './nav';

const DB = 'trekweather';
const VERSION = 4;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('trips')) db.createObjectStore('trips', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      // גרסה 2: חבילות מפה לאופליין וסימון שבילים, לפי מזהה הטיול
      if (!db.objectStoreNames.contains('packs')) db.createObjectStore('packs', { keyPath: 'tripId' });
      if (!db.objectStoreNames.contains('trails')) db.createObjectStore('trails');
      // גרסה 3: חלקי קובצי המפה האזורית
      if (!db.objectStoreNames.contains('mapchunks')) db.createObjectStore('mapchunks');
      // גרסה 4: מסלולים שהוקלטו בניווט
      if (!db.objectStoreNames.contains('tracks')) db.createObjectStore('tracks', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    t.onerror = t.onabort = () => {
      db.close();
      reject(t.error ?? req.error);
    };
  });
}

/** רישום "מתי השתנה" לכל פריט שמסתנכרן, והודעה לסנכרון האוטומטי. בלי תוכן, רק מזהה ושעה. */
const TOUCH_KEY = 'tw-sync-touch';
export function readTouch(): Record<string, number> {
  try { const m = JSON.parse(localStorage.getItem(TOUCH_KEY) ?? '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; }
}
function touch(itemId: string) {
  try { const m = readTouch(); m[itemId] = Date.now(); localStorage.setItem(TOUCH_KEY, JSON.stringify(m)); } catch { /* אין אחסון: הסנכרון יסתדר בלי השעה */ }
  try { dispatchEvent(new Event('tw-data-changed')); } catch { /* מחוץ לדפדפן */ }
}
export function forgetTouch(itemId: string) { try { const m = readTouch(); delete m[itemId]; localStorage.setItem(TOUCH_KEY, JSON.stringify(m)); } catch { /* כנ"ל */ } }

export const listTrips = () => tx<Trip[]>('trips', 'readonly', (s) => s.getAll());
export const getTrip = (id: string) => tx<Trip | undefined>('trips', 'readonly', (s) => s.get(id));
export const putTrip = (trip: Trip) => { touch('t:' + trip.id); return tx('trips', 'readwrite', (s) => s.put(trip)); };
export const deleteTrip = (id: string) => { touch('t:' + id); return tx('trips', 'readwrite', (s) => s.delete(id)); };

export const listPacks = () => tx<Pack[]>('packs', 'readonly', (s) => s.getAll());
export const getPack = (tripId: string) => tx<Pack | undefined>('packs', 'readonly', (s) => s.get(tripId));
export const putPack = (pack: Pack) => tx('packs', 'readwrite', (s) => s.put(pack));
export const deletePack = (tripId: string) => tx('packs', 'readwrite', (s) => s.delete(tripId));
export const getTrails = (tripId: string) => tx<Trails | undefined>('trails', 'readonly', (s) => s.get(tripId));
export const putTrails = (tripId: string, trails: Trails) => tx('trails', 'readwrite', (s) => s.put(trails, tripId));
export const deleteTrails = (tripId: string) => tx('trails', 'readwrite', (s) => s.delete(tripId));

export const listTracks = () => tx<Track[]>('tracks', 'readonly', (s) => s.getAll());
// הקלטה פעילה נשמרת כל כמה שניות ואינה מסתנכרנת; רק הקלטה שהסתיימה מסומנת כשינוי
export const putTrack = (track: Track) => { if (track.endedAt != null) touch('r:' + track.id); return tx('tracks', 'readwrite', (s) => s.put(track)); };
export const deleteTrack = (id: string) => { touch('r:' + id); return tx('tracks', 'readwrite', (s) => s.delete(id)); };

export const getRegion = (region: string) => tx<RegionState | undefined>('kv', 'readonly', (s) => s.get('region:' + region));
export const putRegion = (state: RegionState) => tx('kv', 'readwrite', (s) => s.put(state, 'region:' + state.region));
export const listRegions = () => tx<RegionState[]>('kv', 'readonly', (s) => s.getAll(IDBKeyRange.bound('region:', 'region:\uffff')));
export async function deleteRegion(region: string) {
  await tx('kv', 'readwrite', (s) => s.delete('region:' + region));
  // מפה שנמחקה בכוונה יוצאת גם מרשימת "המפות שלי", כדי שלא תוצע להורדה מחדש
  const wanted = await getKv<{ id: string }[]>('maps:wanted').catch(() => undefined);
  if (Array.isArray(wanted) && wanted.some((w) => w?.id === region)) await putKv('maps:wanted', wanted.filter((w) => w?.id !== region));
}

/** חלקי המפה האזורית ב-IndexedDB */
export const chunkStore: ChunkStore = {
  get: (key) => tx<ArrayBuffer | undefined>('mapchunks', 'readonly', (s) => s.get(key)),
  put: async (key, data) => { await tx('mapchunks', 'readwrite', (s) => s.put(data, key)); },
  deletePrefix: async (prefix) => { await tx('mapchunks', 'readwrite', (s) => s.delete(IDBKeyRange.bound(prefix, prefix + '\uffff'))); },
};

export const getKv = <T>(key: string) => tx<T | undefined>('kv', 'readonly', (s) => s.get(key));
const KV_SYNC: Record<string, string> = { mypoints: 'p', 'alerts-config': 'a', 'maps:wanted': 'm' };
export const putKv = (key: string, value: unknown) => { if (KV_SYNC[key]) touch(KV_SYNC[key]); return tx('kv', 'readwrite', (s) => s.put(value, key)); };

export async function loadSettings(): Promise<Settings> {
  try {
    return mergeSettings(await tx<Partial<Settings> | undefined>('kv', 'readonly', (s) => s.get('settings')));
  } catch {
    return mergeSettings(null);
  }
}
export const saveSettings = (settings: Settings) => { touch('s'); return tx('kv', 'readwrite', (s) => s.put(settings, 'settings')); };

export interface Backup {
  app: 'trekweather';
  version: 1;
  exportedAt: number;
  settings: Settings;
  /** נקודות אישיות, בלי התמונות שלהן */
  points?: unknown;
  trips: Trip[];
  tracks?: Track[];
}

export async function exportBackup(settings: Settings): Promise<Backup> {
  return { app: 'trekweather', version: 1, exportedAt: Date.now(), settings, trips: await listTrips(), tracks: await listTracks().catch(() => []),
    points: await getKv<unknown>('mypoints').catch(() => []) };
}

/** מייבא גיבוי. טיולים עם אותו מזהה נדרסים. מחזיר את מספר הטיולים שיובאו. */
export async function importBackup(text: string): Promise<{ trips: number; settings: Settings | null }> {
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('קובץ הגיבוי אינו JSON תקין.');
  }
  if (data?.app !== 'trekweather' || !Array.isArray(data.trips)) throw new Error('זה אינו קובץ גיבוי של TrekWeather.');
  let n = 0;
  for (const t of data.trips) {
    if (typeof t?.id !== 'string' || !Array.isArray(t.lat) || !Array.isArray(t.lon) || t.lat.length !== t.lon.length) continue;
    await putTrip(t as Trip);
    n++;
  }
  for (const t of Array.isArray(data.tracks) ? data.tracks : []) {
    if (typeof t?.id !== 'string' || !Array.isArray(t.lat) || !Array.isArray(t.lon) || !Array.isArray(t.t) || t.lat.length !== t.lon.length || t.lat.length !== t.t.length) continue;
    await putTrack({ ...t, endedAt: t.endedAt ?? t.t[t.t.length - 1] ?? Date.now() } as Track);
  }
  // נקודות אישיות (בלי התמונות, שאינן חלק מקובץ הגיבוי): מתמזגות עם הקיימות לפי מזהה
  if (Array.isArray(data.points) && data.points.length) {
    const cur = (await getKv<any[]>('mypoints').catch(() => [])) ?? [];
    const ids = new Set(data.points.map((p: any) => p?.id));
    await putKv('mypoints', [...data.points.map((p: any) => ({ ...p, hasPhoto: false })), ...(Array.isArray(cur) ? cur.filter((p) => !ids.has(p?.id)) : [])]);
  }
  return { trips: n, settings: data.settings ? mergeSettings(data.settings) : null };
}
