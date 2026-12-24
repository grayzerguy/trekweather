import { describe, expect, it } from 'vitest';
import { CHUNK, ChunkSource, chunkCount, downloadRegion, fetchManifest, fileComplete, inBounds, regionBytesDone, regionComplete, RegionError, routeInRegion, tileInBounds, type ChunkStore, type RegionManifest, type RegionState } from '../src/region';

class MemStore implements ChunkStore {
  m = new Map<string, ArrayBuffer>();
  async get(k: string) { return this.m.get(k); }
  async put(k: string, d: ArrayBuffer) { this.m.set(k, d); }
  async deletePrefix(p: string) { for (const k of [...this.m.keys()]) if (k.startsWith(p)) this.m.delete(k); }
}

// "קובץ" מדומה: כל בייט הוא פונקציה של המיקום שלו, כך שאפשר לאמת כל טווח
const byteAt = (file: string, i: number) => (i * 31 + file.length * 7) % 251;
const BASE = CHUNK * 2 + 1234, TRAILS = 5000;
const manifest: RegionManifest = { region: 'israel', name: 'ישראל', builtAt: '2026-12-24T09:26:01.121Z', source: 'OSM', files: { base: { file: 'base.pmtiles', bytes: BASE }, trails: { file: 'trails.pmtiles', bytes: TRAILS } } };

function server(opts: { etag?: () => string; failAfter?: number; status?: number; short?: boolean; log?: string[] } = {}) {
  let calls = 0;
  return (async (input: any, init: any) => {
    const url = String(input);
    const range = /bytes=(\d+)-(\d+)/.exec(init?.headers?.Range ?? '');
    opts.log?.push(url.split('/').pop() + ' ' + (range ? range[0] : ''));
    if (opts.failAfter != null && calls++ >= opts.failAfter) throw new TypeError('network');
    if (opts.status) return new Response('', { status: opts.status });
    if (!range) return new Response('', { status: 200 });
    const from = +range[1], to = +range[2];
    const file = url.split('/').pop()!;
    const buf = new Uint8Array(to - from + 1 - (opts.short ? 1 : 0));
    for (let i = 0; i < buf.length; i++) buf[i] = byteAt(file, from + i);
    return new Response(buf, { status: 206, headers: { ETag: opts.etag?.() ?? '"v1"' } });
  }) as unknown as typeof fetch;
}
const noHeader = { bounds: [34, 29.4, 35.9, 33.5] as [number, number, number, number] };

describe('הורדת מפה אזורית', () => {
  it('חישובי חלקים', () => {
    expect(chunkCount(1)).toBe(1);
    expect(chunkCount(CHUNK)).toBe(1);
    expect(chunkCount(CHUNK + 1)).toBe(2);
    expect(chunkCount(100086679)).toBe(24);
    expect(fileComplete({ bytes: BASE, etag: '', done: [0, 1] })).toBe(false);
    expect(fileComplete({ bytes: BASE, etag: '', done: [0, 1, 2] })).toBe(true);
    expect(regionComplete(null)).toBe(false);
  });

  it('הורדה שנקטעת ממשיכה מאותה נקודה, בלי להוריד שוב את מה שנשמר', async () => {
    const store = new MemStore();
    let saved: RegionState | null = null;
    const save = async (s: RegionState) => { saved = structuredClone(s); };
    // השרת נופל אחרי 2 בקשות: חלק השבילים וחלק אחד של הבסיס
    await expect(downloadRegion('/maps/', manifest, { ...noHeader, region: 'israel', name: '', builtAt: manifest.builtAt, files: {}, updatedAt: 0 }, { store, save, fetchFn: server({ failAfter: 2 }) })).rejects.toThrow(/נקטע/);
    expect(store.m.size).toBe(2);
    // המצב נשמר בסוף כל קובץ וכל 4 חלקים; חלק בודד של הבסיס עוד לא נרשם ולכן יירד שוב
    expect(fileComplete(saved!.files.trails)).toBe(true);
    const log: string[] = [];
    const seen: number[] = [];
    const done = await downloadRegion('/maps/', manifest, saved, { store, save, fetchFn: server({ log }), onProgress: (p) => seen.push(p.doneBytes) });
    expect(log.some((l) => l.startsWith('trails'))).toBe(false);
    expect(regionComplete(done)).toBe(true);
    expect(regionBytesDone(done)).toBe(BASE + TRAILS);
    expect(seen.at(-1)).toBe(BASE + TRAILS);
    expect(store.m.size).toBe(1 + 3);
  });

  it('קריאת טווחים מהחלקים השמורים, כולל טווח שחוצה גבול בין חלקים', async () => {
    const store = new MemStore();
    const state = await downloadRegion('/maps/', manifest, { ...noHeader, region: 'israel', name: '', builtAt: manifest.builtAt, files: {}, updatedAt: 0 }, { store, save: async () => {}, fetchFn: server() });
    expect(regionComplete(state)).toBe(true);
    const src = new ChunkSource(store, 'israel', 'base', BASE);
    const check = async (offset: number, length: number, expectLen = length) => {
      const { data } = await src.getBytes(offset, length);
      const u = new Uint8Array(data);
      expect(u.length).toBe(expectLen);
      for (const i of [0, Math.floor(u.length / 2), u.length - 1]) expect(u[i]).toBe(byteAt('base.pmtiles', offset + i));
    };
    await check(0, 127);
    await check(CHUNK - 10, 20);
    await check(CHUNK - 5, CHUNK + 10);
    await check(BASE - 100, 500, 100);
    await expect(new ChunkSource(new MemStore(), 'israel', 'base', BASE).getBytes(0, 10)).rejects.toBeInstanceOf(RegionError);
  });

  it('קובץ שהתחלף בשרת באמצע: לא מערבבים גרסאות', async () => {
    const store = new MemStore();
    let n = 0;
    let saved: RegionState | null = null;
    const p = downloadRegion('/maps/', manifest, { ...noHeader, region: 'israel', name: '', builtAt: manifest.builtAt, files: {}, updatedAt: 0 },
      { store, save: async (s) => { saved = structuredClone(s); }, fetchFn: server({ etag: () => (++n <= 2 ? '"v1"' : '"v2"') }) });
    await expect(p).rejects.toThrow(/התעדכן/);
    expect([...store.m.keys()].filter((k) => k.includes('/base/')).length).toBe(0);
    expect(saved!.files.base!.done).toEqual([]);
  });

  it('גרסה חדשה של המפה מוחקת את הישנה', async () => {
    const store = new MemStore();
    const v1 = await downloadRegion('/maps/', manifest, { ...noHeader, region: 'israel', name: '', builtAt: manifest.builtAt, files: {}, updatedAt: 0 }, { store, save: async () => {}, fetchFn: server() });
    const log: string[] = [];
    const m2 = { ...manifest, builtAt: '2027-01-02T03:17:00.000Z' };
    const p = downloadRegion('/maps/', m2, v1, { store, save: async () => {}, fetchFn: server({ log, failAfter: 1 }) });
    await expect(p).rejects.toBeInstanceOf(RegionError);
    expect(store.m.size).toBe(1);
    expect(log[0]).toMatch(/^trails/);
  });

  it('תקלות מדווחות בבירור: שרת בלי תמיכה בטווחים, חלק קצר, ביטול', async () => {
    const run = (fetchFn: typeof fetch, signal?: AbortSignal) =>
      downloadRegion('/maps/', manifest, { ...noHeader, region: 'israel', name: '', builtAt: manifest.builtAt, files: {}, updatedAt: 0 }, { store: new MemStore(), save: async () => {}, fetchFn, signal });
    await expect(run(server({ status: 200 }))).rejects.toThrow(/HTTP 200/);
    await expect(run(server({ short: true }))).rejects.toThrow(/גודל שגוי/);
    const ac = new AbortController();
    ac.abort();
    await expect(run(server(), ac.signal)).rejects.toThrow(/בוטלה/);
  });

  it('רשימת המפות: תקינה, חסרה ופגומה', async () => {
    const f = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;
    expect((await fetchManifest('/maps/', f(JSON.stringify(manifest)))).files.base.bytes).toBe(BASE);
    await expect(fetchManifest('/maps/', f('', 404))).rejects.toThrow(/עדיין אין/);
    await expect(fetchManifest('/maps/', f('<html>'))).rejects.toThrow(/אינה ניתנת לקריאה/);
    await expect(fetchManifest('/maps/', f(JSON.stringify({ ...manifest, files: { base: { file: '../x.pmtiles', bytes: 5 }, trails: manifest.files.trails } })))).rejects.toThrow(/מבנה/);
    await expect(fetchManifest('/maps/', (async () => { throw new TypeError('x'); }) as any)).rejects.toThrow(/אין חיבור/);
  });
});

describe('גבולות אזור', () => {
  const b: [number, number, number, number] = [34, 29.44, 35.915, 33.454];
  it('נקודה ומסלול', () => {
    expect(inBounds(b, 31.77, 35.21)).toBe(true);
    expect(inBounds(b, 43.35, 42.44)).toBe(false);
    expect(inBounds(undefined, 31.77, 35.21)).toBe(false);
    expect(routeInRegion(b, [31.5, 31.6], [35.3, 35.4])).toBe(true);
    expect(routeInRegion(b, [31.5, 33.6], [35.3, 35.4])).toBe(false);
    expect(routeInRegion(b, [], [])).toBe(false);
  });
  it('אריחים', () => {
    expect(tileInBounds(b, 0, 0, 0)).toBe(true);
    expect(tileInBounds(b, 10, 612, 416)).toBe(true); // ירושלים
    expect(tileInBounds(b, 14, 9809, 6596)).toBe(true); // נחל דישון
    expect(tileInBounds(b, 10, 632, 372)).toBe(false); // אלברוס
    expect(tileInBounds(b, 10, 100, 416)).toBe(false);
  });
});
