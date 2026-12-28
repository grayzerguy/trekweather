/** הרצת סנכרון מול שירות הסנכרון. האחסון המקומי מופשט, כדי שאפשר יהיה לבדוק שני מכשירים בזיכרון. */
import { contentHash, deriveKeys, open, remoteId, seal } from './synccrypto';
import { planSync, type LocalEntry, type RemoteEntry, type StateEntry } from './syncplan';

export interface SyncConfig { url: string; key: string }
export interface SyncState { items: Record<string, { itemId: string; hash: string; rev: number }>; lastOk: number | null }
export const emptyState = (): SyncState => ({ items: {}, lastOk: null });
export interface LocalStore {
  list(): Promise<{ itemId: string; data: unknown }[]>;
  apply(itemId: string, data: unknown): Promise<void>;
  remove(itemId: string): Promise<void>;
  mtime(itemId: string): number | null;
  loadState(): Promise<SyncState>;
  saveState(state: SyncState): Promise<void>;
}
export class SyncError extends Error {}
export interface SyncResult { pushed: number; pulled: number; deletedLocal: number; deletedRemote: number; conflicts: number; failed: number; partialList: boolean }
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

function httpError(status: number, code: string): SyncError {
  if (status === 401) return new SyncError('שירות הסנכרון דחה את המפתח. ודא שה-SYNC_TOKEN ב-Cloudflare הוא זה שהאפליקציה הציגה.');
  if (status === 503 && code === 'not-configured') return new SyncError('ב-Cloudflare עוד לא הוזן SYNC_TOKEN (באורך מלא) כ-Secret.');
  if (status === 429) return new SyncError('המכסה היומית של שירות הסנכרון מוצתה. נסה מחר.');
  if (status === 413) return new SyncError('פריט גדול מדי לסנכרון.');
  return new SyncError(`שירות הסנכרון החזיר שגיאה (HTTP ${status}).`);
}

export function makeApi(cfg: SyncConfig, token: string, fetchFn: Fetch) {
  return async (path: string, init: RequestInit = {}, okStatuses: number[] = []): Promise<Response> => {
    let res: Response;
    try {
      res = await fetchFn(cfg.url + path, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), Authorization: 'Bearer ' + token }, cache: 'no-store' });
    } catch {
      throw new SyncError('אין חיבור לשירות הסנכרון.');
    }
    if (res.ok || okStatuses.includes(res.status)) return res;
    let code = '';
    try { code = (await res.json())?.error ?? ''; } catch { /* גוף לא קריא */ }
    throw httpError(res.status, code);
  };
}

/** בדיקת חיבור: הכתובת נכונה, ה-SYNC_TOKEN הוזן והוא תואם למפתח שבמכשיר */
export async function pingSync(cfg: SyncConfig, fetchFn: Fetch = fetch): Promise<void> {
  const keys = await deriveKeys(cfg.key);
  const res = await makeApi(cfg, keys.token, fetchFn)('/v1/ping');
  if (!(await res.json().catch(() => null))?.ok) throw new SyncError('הכתובת ענתה, אבל לא כשירות הסנכרון.');
}

export async function runSync(cfg: SyncConfig, store: LocalStore, fetchFn: Fetch = fetch, now: number = Date.now()): Promise<SyncResult> {
  const keys = await deriveKeys(cfg.key);
  const api = makeApi(cfg, keys.token, fetchFn);
  const listed = await (await api('/v1/list')).json() as { items?: { id: string; rev: number; del: boolean }[]; complete?: boolean };
  if (!Array.isArray(listed.items)) throw new SyncError('שירות הסנכרון החזיר רשימה לא תקינה.');
  const remote = new Map<string, RemoteEntry>(listed.items.map((i) => [i.id, { rev: i.rev, del: !!i.del }]));

  const state = await store.loadState();
  const local = new Map<string, LocalEntry>(), byRid = new Map<string, { itemId: string; data?: unknown; hash?: string }>();
  for (const [rid, s] of Object.entries(state.items)) byRid.set(rid, { itemId: s.itemId });
  for (const it of await store.list()) {
    const rid = await remoteId(keys, it.itemId), hash = await contentHash(it.data);
    local.set(rid, { hash, mtime: store.mtime(it.itemId) });
    byRid.set(rid, { itemId: it.itemId, data: it.data, hash });
  }
  const stateMap = new Map<string, StateEntry>(Object.entries(state.items).map(([rid, s]) => [rid, { hash: s.hash, rev: s.rev }]));

  const result: SyncResult = { pushed: 0, pulled: 0, deletedLocal: 0, deletedRemote: 0, conflicts: 0, failed: 0, partialList: listed.complete === false };
  const pulled = new Map<string, { itemId: string; rev: number }>();
  let fatal: SyncError | null = null;
  for (const a of planSync(local, stateMap, remote, now)) {
    const known = byRid.get(a.id);
    try {
      if (a.op === 'forget') { delete state.items[a.id]; continue; }
      if (a.op === 'push' && known?.data !== undefined) {
        const res = await api(`/v1/item/${a.id}?rev=${a.rev}`, { method: 'PUT', body: await seal(keys, known.itemId, known.data), headers: { 'Content-Type': 'application/octet-stream' } }, [409]);
        if (res.status === 409) { result.conflicts++; continue; }
        state.items[a.id] = { itemId: known.itemId, hash: known.hash!, rev: a.rev };
        result.pushed++;
      } else if (a.op === 'pushDelete') {
        const res = await api(`/v1/item/${a.id}?rev=${a.rev}&del=1`, { method: 'PUT' }, [409]);
        if (res.status === 409) { result.conflicts++; continue; }
        delete state.items[a.id];
        result.deletedRemote++;
      } else if (a.op === 'pull') {
        const res = await api(`/v1/item/${a.id}`, {}, [404, 410]);
        if (res.status === 404) continue; // הרשימה הקדימה את האחסון; ייבדק שוב בסנכרון הבא
        if (res.status === 410) { if (known) { await store.remove(known.itemId); delete state.items[a.id]; result.deletedLocal++; } continue; }
        const item = await open(keys, a.id, new Uint8Array(await res.arrayBuffer()));
        await store.apply(item.id, item.d);
        pulled.set(a.id, { itemId: item.id, rev: Number(res.headers.get('X-Rev')) || a.rev });
        result.pulled++;
      } else if (a.op === 'applyDelete' && known) {
        await store.remove(known.itemId);
        delete state.items[a.id];
        result.deletedLocal++;
      }
    } catch (e) {
      result.failed++;
      // תקלת חיבור או הרשאה תחזור בכל פריט: עוצרים, ושומרים את מה שכבר הצליח
      if (e instanceof SyncError) { fatal = e; break; }
    }
  }
  // התקציר של פריט שנמשך מחושב ממה שהמכשיר שמר בפועל, כדי שלא ייחשב מיד כשינוי מקומי
  if (pulled.size) {
    const after = new Map((await store.list()).map((it) => [it.itemId, it.data]));
    for (const [rid, p] of pulled) if (after.has(p.itemId)) state.items[rid] = { itemId: p.itemId, hash: await contentHash(after.get(p.itemId)), rev: p.rev };
  }
  if (!fatal && result.failed === 0) state.lastOk = now;
  await store.saveState(state);
  if (fatal) throw fatal;
  return result;
}
