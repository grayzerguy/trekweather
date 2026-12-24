import type { Trip } from './types';
import { mergeSettings, type Settings } from './settings';

const DB = 'trekweather';
const VERSION = 1;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('trips')) db.createObjectStore('trips', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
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

export const listTrips = () => tx<Trip[]>('trips', 'readonly', (s) => s.getAll());
export const getTrip = (id: string) => tx<Trip | undefined>('trips', 'readonly', (s) => s.get(id));
export const putTrip = (trip: Trip) => tx('trips', 'readwrite', (s) => s.put(trip));
export const deleteTrip = (id: string) => tx('trips', 'readwrite', (s) => s.delete(id));

export async function loadSettings(): Promise<Settings> {
  try {
    return mergeSettings(await tx<Partial<Settings> | undefined>('kv', 'readonly', (s) => s.get('settings')));
  } catch {
    return mergeSettings(null);
  }
}
export const saveSettings = (settings: Settings) => tx('kv', 'readwrite', (s) => s.put(settings, 'settings'));

export interface Backup {
  app: 'trekweather';
  version: 1;
  exportedAt: number;
  settings: Settings;
  trips: Trip[];
}

export async function exportBackup(settings: Settings): Promise<Backup> {
  return { app: 'trekweather', version: 1, exportedAt: Date.now(), settings, trips: await listTrips() };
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
  return { trips: n, settings: data.settings ? mergeSettings(data.settings) : null };
}
