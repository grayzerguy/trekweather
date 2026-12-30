// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { contentHash, deriveKeys, newMasterKey, open, pairingCode, parsePairingCode, remoteId, seal, stableStringify } from '../src/synccrypto';
import { planSync, type LocalEntry, type RemoteEntry, type StateEntry } from '../src/syncplan';
import { emptyState, pingSync, runSync, SyncError, type LocalStore, type SyncState } from '../src/sync';
import { handle, MAX_ITEM_BYTES, type Env, type KV } from '../syncworker/src/index';

function fakeKv(): KV & { data: Map<string, { value: ArrayBuffer; metadata: unknown }> } {
  const data = new Map<string, { value: ArrayBuffer; metadata: unknown }>();
  return {
    data,
    async getWithMetadata(key) { const v = data.get(key); return { value: v ? v.value : null, metadata: v ? v.metadata : null }; },
    async put(key, value, opts) { data.set(key, { value: typeof value === 'string' ? new TextEncoder().encode(value).buffer as ArrayBuffer : value.slice(0), metadata: opts?.metadata }); },
    async list({ prefix = '' }) { return { keys: [...data.entries()].filter(([k]) => k.startsWith(prefix)).map(([name, v]) => ({ name, metadata: v.metadata })), list_complete: true }; },
  };
}
function memStore(items: Record<string, unknown> = {}): LocalStore & { items: Record<string, unknown>; touched: Record<string, number>; state: SyncState } {
  const s = {
    items: { ...items }, touched: {} as Record<string, number>, state: emptyState(),
    async list() { return Object.entries(s.items).map(([itemId, data]) => ({ itemId, data })); },
    async apply(itemId: string, data: unknown) { s.items[itemId] = data; },
    async remove(itemId: string) { delete s.items[itemId]; },
    mtime(itemId: string) { return s.touched[itemId] ?? null; },
    async loadState() { return structuredClone(s.state); },
    async saveState(state: SyncState) { s.state = structuredClone(state); },
  };
  return s;
}
const URL0 = 'https://trekweather-sync.example.workers.dev';
async function setup() {
  const key = newMasterKey(), keys = await deriveKeys(key);
  const env: Env = { VAULT: fakeKv(), SYNC_TOKEN: keys.token, ALLOWED_ORIGIN: 'https://grayzerguy.github.io' };
  const fetchFn = (url: string, init?: RequestInit) => handle(new Request(url, init), env);
  return { cfg: { url: URL0, key }, keys, env, kv: env.VAULT as ReturnType<typeof fakeKv>, fetchFn };
}

describe('sync crypto', () => {
  it('seals and opens, and binds the blob to its id and key', async () => {
    const keys = await deriveKeys(newMasterKey()), other = await deriveKeys(newMasterKey());
    const data = { name: 'נחל ערוגות', lat: [31.46, 31.47], ele: [NaN, 120] };
    const blob = await seal(keys, 't:abc', data);
    const rid = await remoteId(keys, 't:abc');
    expect((await open(keys, rid, blob)).d).toEqual({ name: 'נחל ערוגות', lat: [31.46, 31.47], ele: [null, 120] });
    expect(new TextDecoder().decode(blob)).not.toContain('ערוגות');
    await expect(open(other, rid, blob)).rejects.toThrow(/הפענוח נכשל/);
    await expect(open(keys, await remoteId(keys, 't:other'), blob)).rejects.toThrow();
    blob[20] ^= 1;
    await expect(open(keys, rid, blob)).rejects.toThrow(/הפענוח נכשל/);
  });
  it('derives distinct, stable token and ids; ids hide the item type', async () => {
    const key = newMasterKey(), a = await deriveKeys(key), b = await deriveKeys(key);
    expect(a.token).toBe(b.token); expect(a.token).not.toBe(key); expect(a.token.length).toBeGreaterThanOrEqual(43);
    expect(await remoteId(a, 't:1')).toBe(await remoteId(b, 't:1'));
    expect(await remoteId(a, 't:1')).toMatch(/^[A-Za-z0-9_-]{32}$/);
    await expect(deriveKeys('short')).rejects.toThrow();
  });
  it('hashes content independent of key order, and drops undefined', async () => {
    expect(stableStringify({ b: 1, a: undefined, c: [NaN] })).toBe('{"b":1,"c":[null]}');
    expect(await contentHash({ a: 1, b: 2 })).toBe(await contentHash({ b: 2, a: 1 }));
    expect(await contentHash({ a: 1 })).not.toBe(await contentHash({ a: 2 }));
  });
  it('round-trips a pairing code and rejects junk', () => {
    const key = newMasterKey();
    expect(parsePairingCode(pairingCode(URL0, key))).toEqual({ url: URL0, key });
    expect(parsePairingCode('https://grayzerguy.github.io/trekweather/#/pair/' + pairingCode(URL0, key))).toEqual({ url: URL0, key });
    expect(parsePairingCode('שלום')).toBeNull();
    expect(parsePairingCode(pairingCode('http://x.dev', key))).toBeNull();
  });
});

describe('sync plan', () => {
  const plan = (l: Record<string, LocalEntry>, s: Record<string, StateEntry>, r: Record<string, RemoteEntry>) =>
    planSync(new Map(Object.entries(l)), new Map(Object.entries(s)), new Map(Object.entries(r)), 1000);
  it('pushes new local, pulls new remote, ignores unknown tombstones', () => {
    expect(plan({ a: { hash: 'h', mtime: null } }, {}, {})).toEqual([{ op: 'push', id: 'a', rev: 1000 }]);
    expect(plan({}, {}, { a: { rev: 5, del: false } })).toEqual([{ op: 'pull', id: 'a', rev: 5 }]);
    expect(plan({}, {}, { a: { rev: 5, del: true } })).toEqual([]);
  });
  it('does nothing when nothing changed', () => {
    expect(plan({ a: { hash: 'h', mtime: 3 } }, { a: { hash: 'h', rev: 5 } }, { a: { rev: 5, del: false } })).toEqual([]);
  });
  it('pushes a local edit with a rev above the remote one', () => {
    expect(plan({ a: { hash: 'h2', mtime: 3 } }, { a: { hash: 'h', rev: 5 } }, { a: { rev: 5, del: false } })).toEqual([{ op: 'push', id: 'a', rev: 6 }]);
  });
  it('pulls a remote edit and applies a remote delete', () => {
    expect(plan({ a: { hash: 'h', mtime: 3 } }, { a: { hash: 'h', rev: 5 } }, { a: { rev: 9, del: false } })).toEqual([{ op: 'pull', id: 'a', rev: 9 }]);
    expect(plan({ a: { hash: 'h', mtime: 3 } }, { a: { hash: 'h', rev: 5 } }, { a: { rev: 9, del: true } })).toEqual([{ op: 'applyDelete', id: 'a', rev: 9 }]);
  });
  it('resolves an edit on both sides by the later change', () => {
    const s = { a: { hash: 'h', rev: 5 } };
    expect(plan({ a: { hash: 'h2', mtime: 900 } }, s, { a: { rev: 800, del: false } })).toEqual([{ op: 'push', id: 'a', rev: 900 }]);
    expect(plan({ a: { hash: 'h2', mtime: 700 } }, s, { a: { rev: 800, del: false } })).toEqual([{ op: 'pull', id: 'a', rev: 800 }]);
  });
  it('never deletes locally just because the service lost an item', () => {
    expect(plan({ a: { hash: 'h', mtime: 3 } }, { a: { hash: 'h', rev: 5 } }, {})).toEqual([{ op: 'push', id: 'a', rev: 6 }]);
  });
  it('pushes a local delete, unless the item was edited elsewhere since', () => {
    expect(plan({}, { a: { hash: 'h', rev: 5 } }, { a: { rev: 5, del: false } })).toEqual([{ op: 'pushDelete', id: 'a', rev: 1000 }]);
    expect(plan({}, { a: { hash: 'h', rev: 5 } }, { a: { rev: 9, del: false } })).toEqual([{ op: 'pull', id: 'a', rev: 9 }]);
    expect(plan({}, { a: { hash: 'h', rev: 5 } }, { a: { rev: 9, del: true } })).toEqual([{ op: 'forget', id: 'a' }]);
  });
  it('on a newly paired device the service wins over an untouched local copy', () => {
    expect(plan({ s: { hash: 'defaults', mtime: null } }, {}, { s: { rev: 5, del: false } })).toEqual([{ op: 'pull', id: 's', rev: 5 }]);
    expect(plan({ s: { hash: 'mine', mtime: 9 } }, {}, { s: { rev: 5, del: false } })).toEqual([{ op: 'push', id: 's', rev: 9 }]);
  });
});

describe('sync worker', () => {
  it('requires the token, and reports a missing secret', async () => {
    const { env, keys } = await setup();
    const get = (path: string, token?: string, e: Env = env) => handle(new Request(URL0 + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} }), e);
    expect((await get('/v1/list')).status).toBe(401);
    expect((await get('/v1/list', 'x'.repeat(43))).status).toBe(401);
    expect((await get('/v1/list', keys.token)).status).toBe(200);
    expect((await get('/v1/ping', keys.token, { ...env, SYNC_TOKEN: undefined })).status).toBe(503);
    expect((await get('/v1/ping', 'short', { ...env, SYNC_TOKEN: 'short' })).status).toBe(503);
    expect((await get('/other', keys.token)).status).toBe(404);
    const pre = await handle(new Request(URL0 + '/v1/list', { method: 'OPTIONS', headers: { Origin: 'https://grayzerguy.github.io' } }), env);
    expect(pre.status).toBe(204); expect(pre.headers.get('Access-Control-Allow-Origin')).toBe('https://grayzerguy.github.io');
    expect((await handle(new Request(URL0 + '/v1/list', { headers: { Origin: 'https://evil.example', Authorization: 'Bearer ' + keys.token } }), env)).headers.get('Access-Control-Allow-Origin')).toBe('https://grayzerguy.github.io');
  });
  it('stores, lists, refuses older revisions, and keeps tombstones', async () => {
    const { env, keys } = await setup();
    const H = { Authorization: 'Bearer ' + keys.token };
    const id = 'A'.repeat(32), body = new Uint8Array(40).fill(7);
    const put = (rev: number, del = false, b: Uint8Array<ArrayBuffer> | null = body) => handle(new Request(`${URL0}/v1/item/${id}?rev=${rev}${del ? '&del=1' : ''}`, { method: 'PUT', headers: H, body: del ? undefined : b }), env);
    expect((await put(10)).status).toBe(200);
    expect((await put(5)).status).toBe(409);
    expect((await put(0)).status).toBe(400);
    expect((await put(11, false, new Uint8Array(3))).status).toBe(400);
    expect((await handle(new Request(`${URL0}/v1/item/bad!id?rev=1`, { method: 'PUT', headers: H, body }), env)).status).toBe(404);
    expect((await handle(new Request(`${URL0}/v1/item/${id}?rev=12`, { method: 'PUT', headers: { ...H, 'Content-Length': String(MAX_ITEM_BYTES + 1) }, body }), env)).status).toBe(413);
    const got = await handle(new Request(`${URL0}/v1/item/${id}`, { headers: H }), env);
    expect(got.headers.get('X-Rev')).toBe('10'); expect(new Uint8Array(await got.arrayBuffer())).toEqual(body);
    expect((await put(20, true)).status).toBe(200);
    expect((await handle(new Request(`${URL0}/v1/item/${id}`, { headers: H }), env)).status).toBe(410);
    expect(await (await handle(new Request(URL0 + '/v1/list', { headers: H }), env)).json()).toEqual({ items: [{ id, rev: 20, del: true, size: 0 }], complete: true });
  });
});

describe('sync between two devices', () => {
  it('moves new, edited and deleted items both ways, and stores nothing readable', async () => {
    const { cfg, fetchFn, kv } = await setup();
    const phone = memStore({ 't:1': { name: 'נחל זוויתן', lat: [32.9, 33.0] } }), laptop = memStore();
    let now = 1_000_000;
    const sync = (s: LocalStore) => runSync(cfg, s, fetchFn, (now += 1000));
    expect(await sync(phone)).toMatchObject({ pushed: 1, pulled: 0, failed: 0 });
    expect(await sync(laptop)).toMatchObject({ pushed: 0, pulled: 1 });
    expect(laptop.items['t:1']).toEqual({ name: 'נחל זוויתן', lat: [32.9, 33.0] });
    for (const v of kv.data.values()) expect(new TextDecoder().decode(v.value)).not.toMatch(/זוויתן|32\.9/);
    for (const k of kv.data.keys()) expect(k).not.toContain('t:1');
    // שום דבר לא השתנה: אין תעבורה מיותרת
    expect(await sync(laptop)).toMatchObject({ pushed: 0, pulled: 0 });
    expect(await sync(phone)).toMatchObject({ pushed: 0, pulled: 0 });
    // עריכה במחשב, מסלול חדש בטלפון
    laptop.items['t:1'] = { name: 'זוויתן עליון', lat: [32.9, 33.0] }; laptop.touched['t:1'] = now + 1;
    phone.items['t:2'] = { name: 'חדש' };
    expect(await sync(laptop)).toMatchObject({ pushed: 1, pulled: 0 });
    expect(await sync(phone)).toMatchObject({ pushed: 1, pulled: 1 });
    expect(await sync(laptop)).toMatchObject({ pulled: 1 });
    expect(phone.items).toEqual(laptop.items);
    // מחיקה בטלפון מגיעה למחשב, ואינה חוזרת
    delete phone.items['t:2'];
    expect(await sync(phone)).toMatchObject({ deletedRemote: 1 });
    expect(await sync(laptop)).toMatchObject({ deletedLocal: 1 });
    expect(Object.keys(laptop.items)).toEqual(['t:1']);
    expect(await sync(phone)).toMatchObject({ pushed: 0, pulled: 0, deletedLocal: 0, deletedRemote: 0 });
    expect(phone.state.lastOk).toBe(now);
  });
  it('resolves a double edit by the later change and loses neither device\'s other data', async () => {
    const { cfg, fetchFn } = await setup();
    const a = memStore({ 't:1': { v: 0 } }), b = memStore();
    let now = 1_000_000;
    const sync = (s: LocalStore) => runSync(cfg, s, fetchFn, (now += 1000));
    await sync(a); await sync(b);
    a.items['t:1'] = { v: 'a' }; a.touched['t:1'] = now + 100;
    b.items['t:1'] = { v: 'b' }; b.touched['t:1'] = now + 200;
    await sync(a);
    expect(await sync(b)).toMatchObject({ pushed: 1 });
    await sync(a);
    expect(a.items['t:1']).toEqual({ v: 'b' });
  });
  it('fails loudly on a wrong key or an unreachable service, and changes nothing', async () => {
    const { cfg, fetchFn } = await setup();
    const s = memStore({ 't:1': { v: 1 } });
    await expect(runSync({ ...cfg, key: newMasterKey() }, s, fetchFn)).rejects.toThrow(/דחה את המפתח/);
    await expect(runSync(cfg, s, async () => { throw new TypeError('net'); })).rejects.toThrow(SyncError);
    await expect(pingSync({ ...cfg, key: newMasterKey() }, fetchFn)).rejects.toThrow(/דחה את המפתח/);
    await expect(pingSync(cfg, fetchFn)).resolves.toBeUndefined();
    expect(s.items).toEqual({ 't:1': { v: 1 } }); expect(s.state.lastOk).toBeNull();
  });
  it('does not delete local data when the service was wiped', async () => {
    const { cfg, fetchFn, kv } = await setup();
    const s = memStore({ 't:1': { v: 1 } });
    await runSync(cfg, s, fetchFn, 1000);
    kv.data.clear();
    expect(await runSync(cfg, s, fetchFn, 2000)).toMatchObject({ pushed: 1, deletedLocal: 0 });
    expect(s.items).toEqual({ 't:1': { v: 1 } });
  });
});

import { mergeTrip, tripPayload, validTrack, validAlertsConfig, validWanted } from '../src/synclocal';
describe('sync local mapping', () => {
  it('alerts connection: accepts a valid url and key, rejects anything else', () => {
    expect(validAlertsConfig({ url: 'https://trekweather-alerts.x.workers.dev/', key: 'k'.repeat(32), extra: 1 })).toEqual({ url: 'https://trekweather-alerts.x.workers.dev', key: 'k'.repeat(32) });
    expect(validAlertsConfig({ url: 'http://evil.example', key: 'k'.repeat(32) })).toBeNull();
    expect(validAlertsConfig({ url: 'https://trekweather-alerts.x.workers.dev', key: 'short' })).toBeNull();
    expect(validAlertsConfig(null)).toBeNull();
  });
  it('maps list: keeps only well-formed entries', () => {
    expect(validWanted([{ id: 'israel', name: 'ישראל' }, { id: '../x', name: 'bad' }, { id: 'alps' }, 5, null])).toEqual([{ id: 'israel', name: 'ישראל' }]);
    expect(validWanted('nope')).toEqual([]);
  });
  const trip: any = { id: 'a', name: 'x', folder: undefined, createdAt: 1, lat: [1, 2], lon: [3, 4], ele: [NaN, 5], eleSource: 'gpx', waypoints: [], tz: 'Asia/Jerusalem', plan: { speed: 4 }, warnings: [], forecast: { big: 1 }, pois: { p: 1 }, air: { a: 1 } };
  it('leaves forecast data out of what is sent', () => {
    const p: any = tripPayload(trip);
    expect(p.forecast).toBeUndefined(); expect(p.pois).toBeUndefined(); expect(p.air).toBeUndefined(); expect(p.lat).toEqual([1, 2]);
  });
  it('restores missing elevations as NaN and keeps the local forecast only for an unchanged route and plan', () => {
    const wire = JSON.parse(JSON.stringify(tripPayload(trip)));
    const same = mergeTrip(wire, trip)!;
    expect(Number.isNaN(same.ele[0])).toBe(true); expect(same.ele[1]).toBe(5); expect(same.forecast).toEqual({ big: 1 }); expect(same.pois).toEqual({ p: 1 });
    expect(mergeTrip({ ...wire, plan: { speed: 5 } }, trip)!.forecast).toBeNull();
    expect(mergeTrip({ ...wire, lat: [1, 9] }, trip)!.forecast).toBeNull();
    expect(mergeTrip(wire, undefined)!.forecast).toBeNull();
  });
  it('rejects malformed items', () => {
    expect(mergeTrip({ id: 'a', name: 'x', lat: [1], lon: [1, 2], plan: {} }, undefined)).toBeNull();
    expect(mergeTrip({ id: 'a', lat: [1, 2], lon: [1, 2] }, undefined)).toBeNull();
    expect(validTrack({ id: 'r', lat: [1], lon: [1], t: [1], endedAt: 5 })).toBe(true);
    expect(validTrack({ id: 'r', lat: [1], lon: [1], t: [1], endedAt: null })).toBe(false);
  });
});
