/**
 * מפה אזורית: קובץ PMTiles שנבנה מראש מנתוני OpenStreetMap (ראה mapbuild/) ומוגש מאתר האפליקציה.
 * הקובץ יורד לטלפון בחלקים של 4MB ונשמר ב-IndexedDB, כך שהורדה שנקטעה ממשיכה מאותה נקודה,
 * והקריאה ממנו אינה טוענת את כולו לזיכרון.
 */
import { PMTiles, type RangeResponse, type Source } from 'pmtiles';

export const CHUNK = 4 * 1024 * 1024;
export type RegionFileId = 'base' | 'trails';

export interface RegionManifest {
  region: string;
  name: string;
  builtAt: string;
  source: string;
  files: Record<RegionFileId, { file: string; bytes: number }>;
}

export interface RegionFileState {
  bytes: number;
  etag: string;
  /** אינדקסים של חלקים שכבר נשמרו */
  done: number[];
}

export interface RegionState {
  region: string;
  name: string;
  builtAt: string;
  files: Partial<Record<RegionFileId, RegionFileState>>;
  /** גבולות האזור [מערב, דרום, מזרח, צפון], מכותרת הקובץ */
  bounds?: [number, number, number, number];
  updatedAt: number;
}

/** אחסון החלקים. מוזרק כדי שהלוגיקה תיבדק בלי דפדפן. */
export interface ChunkStore {
  get(key: string): Promise<ArrayBuffer | undefined>;
  put(key: string, data: ArrayBuffer): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
}

export const chunkCount = (bytes: number) => Math.ceil(bytes / CHUNK);
export const chunkKey = (region: string, file: RegionFileId, i: number) => `${region}/${file}/${i}`;
export const fileComplete = (f: RegionFileState | undefined) => !!f && f.done.length >= chunkCount(f.bytes);
export const regionComplete = (s: RegionState | null | undefined) => !!s && fileComplete(s.files.base) && fileComplete(s.files.trails);
export const regionBytesDone = (s: RegionState | null | undefined) =>
  Object.values(s?.files ?? {}).reduce((sum, f) => sum + Math.min(f!.bytes, f!.done.length * CHUNK), 0);

export class RegionError extends Error {}

export async function fetchManifest(baseUrl: string, fetchFn: typeof fetch = fetch): Promise<RegionManifest> {
  let res: Response;
  try {
    res = await fetchFn(baseUrl + 'maps.json', { cache: 'no-store' });
  } catch {
    throw new RegionError('אין חיבור לשרת המפות האזוריות.');
  }
  if (res.status === 404) throw new RegionError('עדיין אין מפה אזורית בשרת.');
  if (!res.ok) throw new RegionError(`שרת המפות האזוריות החזיר שגיאה (HTTP ${res.status}).`);
  let m: any;
  try {
    m = await res.json();
  } catch {
    throw new RegionError('רשימת המפות האזוריות אינה ניתנת לקריאה.');
  }
  const ok = (f: any) => f && typeof f.file === 'string' && /^[\w.-]+\.pmtiles$/.test(f.file) && Number.isFinite(f.bytes) && f.bytes > 0;
  if (typeof m?.region !== 'string' || typeof m.builtAt !== 'string' || !ok(m.files?.base) || !ok(m.files?.trails)) {
    throw new RegionError('רשימת המפות האזוריות אינה במבנה המוכר.');
  }
  return m as RegionManifest;
}

export interface RegionProgress {
  doneBytes: number;
  totalBytes: number;
}

export interface RegionDeps {
  fetchFn?: typeof fetch;
  store: ChunkStore;
  save: (state: RegionState) => Promise<void>;
  onProgress?: (p: RegionProgress) => void;
  signal?: AbortSignal;
}

/**
 * מוריד את קובצי האזור, או ממשיך הורדה קודמת. חלק נחשב שמור רק אחרי שנכתב במלואו.
 * אם הקובץ בשרת התחלף באמצע (ETag שונה), מה שירד ממנו נמחק והוא יורד מחדש, כדי שלא יתערבבו שתי גרסאות.
 */
export async function downloadRegion(baseUrl: string, manifest: RegionManifest, previous: RegionState | null, deps: RegionDeps): Promise<RegionState> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sameBuild = previous?.region === manifest.region && previous.builtAt === manifest.builtAt;
  const state: RegionState = {
    region: manifest.region, name: manifest.name, builtAt: manifest.builtAt,
    files: sameBuild ? structuredClone(previous!.files) : {}, bounds: sameBuild ? previous!.bounds : undefined, updatedAt: Date.now(),
  };
  if (previous && !sameBuild) await deps.store.deletePrefix(previous.region + '/');
  const totalBytes = manifest.files.base.bytes + manifest.files.trails.bytes;
  const report = () => deps.onProgress?.({ doneBytes: regionBytesDone(state), totalBytes });

  // הקובץ הקטן (שבילים) קודם, כדי שיהיה שימושי גם אם ההורדה הגדולה נקטעת
  for (const id of ['trails', 'base'] as RegionFileId[]) {
    const info = manifest.files[id];
    let f = state.files[id];
    if (!f || f.bytes !== info.bytes) {
      await deps.store.deletePrefix(`${manifest.region}/${id}/`);
      f = state.files[id] = { bytes: info.bytes, etag: '', done: [] };
    }
    const n = chunkCount(info.bytes);
    const have = new Set(f.done);
    for (let i = 0; i < n; i++) {
      if (have.has(i)) continue;
      if (deps.signal?.aborted) throw new RegionError('ההורדה בוטלה. מה שכבר ירד נשמר.');
      const from = i * CHUNK;
      const to = Math.min(info.bytes, from + CHUNK) - 1;
      let res: Response;
      try {
        res = await fetchFn(baseUrl + info.file, { headers: { Range: `bytes=${from}-${to}` }, signal: deps.signal, cache: 'no-store' });
      } catch {
        if (deps.signal?.aborted) throw new RegionError('ההורדה בוטלה. מה שכבר ירד נשמר.');
        throw new RegionError('החיבור נקטע באמצע ההורדה. מה שכבר ירד נשמר; לחץ "המשך הורדה".');
      }
      if (res.status !== 206) throw new RegionError(`שרת המפות לא החזיר את החלק המבוקש (HTTP ${res.status}).`);
      const etag = res.headers.get('ETag') ?? '';
      if (f.etag && etag && etag !== f.etag) {
        await deps.store.deletePrefix(`${manifest.region}/${id}/`);
        state.files[id] = { bytes: info.bytes, etag: '', done: [] };
        await deps.save(state);
        throw new RegionError('קובץ המפה בשרת התעדכן באמצע ההורדה. לחץ שוב כדי להוריד את הגרסה החדשה.');
      }
      const data = await res.arrayBuffer();
      if (data.byteLength !== to - from + 1) throw new RegionError('חלק מהמפה הגיע בגודל שגוי. לחץ "המשך הורדה".');
      try {
        await deps.store.put(chunkKey(manifest.region, id, i), data);
      } catch (e) {
        throw new RegionError((e as { name?: string })?.name === 'QuotaExceededError' ? 'אין מספיק מקום פנוי בטלפון למפה.' : 'שמירת המפה בטלפון נכשלה.');
      }
      f.etag = f.etag || etag;
      f.done.push(i);
      have.add(i);
      state.updatedAt = Date.now();
      // שמירת המצב כל כמה חלקים ובסוף, כדי שהמשך אחרי סגירה לא יתחיל מאפס
      if (f.done.length % 4 === 0 || f.done.length === n) await deps.save(state);
      report();
    }
  }
  if (!state.bounds) {
    const h = await new PMTiles(new ChunkSource(deps.store, manifest.region, 'base', manifest.files.base.bytes)).getHeader();
    state.bounds = [h.minLon, h.minLat, h.maxLon, h.maxLat];
  }
  await deps.save(state);
  return state;
}

/** מקור PMTiles שקורא טווחי בייטים מתוך החלקים השמורים */
export class ChunkSource implements Source {
  private recent = new Map<number, ArrayBuffer>();
  constructor(private store: ChunkStore, private region: string, private file: RegionFileId, private bytes: number) {}
  getKey() {
    return `chunks:${this.region}/${this.file}`;
  }
  private async chunk(i: number): Promise<ArrayBuffer> {
    const hit = this.recent.get(i);
    if (hit) return hit;
    const data = await this.store.get(chunkKey(this.region, this.file, i));
    if (!data) throw new RegionError(`חלק ${i} של המפה חסר בטלפון.`);
    this.recent.set(i, data);
    // שומרים בזיכרון רק את שלושת החלקים האחרונים (עד 12MB)
    if (this.recent.size > 3) this.recent.delete(this.recent.keys().next().value!);
    return data;
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const end = Math.min(this.bytes, offset + length);
    const out = new Uint8Array(Math.max(0, end - offset));
    let pos = offset;
    while (pos < end) {
      const i = Math.floor(pos / CHUNK);
      const data = await this.chunk(i);
      const start = pos - i * CHUNK;
      const take = Math.min(end - pos, data.byteLength - start);
      if (take <= 0) throw new RegionError('קובץ המפה בטלפון פגום.');
      out.set(new Uint8Array(data, start, take), pos - offset);
      pos += take;
    }
    return { data: out.buffer };
  }
}

export const inBounds = (b: [number, number, number, number] | undefined, lat: number, lon: number) =>
  !!b && lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3];

/** האם כל המסלול בתוך גבולות האזור */
export function routeInRegion(b: [number, number, number, number] | undefined, lat: number[], lon: number[]): boolean {
  if (!b || !lat.length) return false;
  for (let i = 0; i < lat.length; i++) if (!inBounds(b, lat[i], lon[i])) return false;
  return true;
}

/** האם אריח נוגע בגבולות האזור */
export function tileInBounds(b: [number, number, number, number] | undefined, z: number, x: number, y: number): boolean {
  if (!b) return false;
  const n = 2 ** z;
  const west = (x / n) * 360 - 180, east = ((x + 1) / n) * 360 - 180;
  const lat = (yy: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * yy) / n))) * 180) / Math.PI;
  const north = lat(y), south = lat(y + 1);
  return east >= b[0] && west <= b[2] && north >= b[1] && south <= b[3];
}
