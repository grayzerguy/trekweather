import { describe, expect, it } from 'vitest';
import { downloadPack, packBytes, packTotals, PackError, planItems, removePackFiles, STYLE_URL, styleAssets, GLYPH_RANGES, type Pack } from '../src/offline';
import { PART_TILES } from '../src/tiles';
import { line } from './helpers';

const STYLE = {
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sprite: 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm',
  sources: {
    ne2_shaded: { type: 'raster', maxzoom: 6, tiles: ['https://tiles.openfreemap.org/natural_earth/ne2sr/{z}/{x}/{y}.png'] },
    openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
  },
  layers: [{ id: 'a', type: 'symbol', layout: { 'text-font': ['Noto Sans Regular'] } }, { id: 'b', type: 'symbol', layout: { 'text-font': ['Noto Sans Bold'] } }],
};
const TPL = 'https://tiles.openfreemap.org/planet/20261220_080001_pt/{z}/{x}/{y}.pbf';

class FakeCache {
  m = new Map<string, Response>();
  async match(k: string) { return this.m.get(k)?.clone(); }
  async put(k: string, r: Response) { this.m.set(k, r); }
  async delete(k: string) { return this.m.delete(k); }
}

function fakeFetch(opts: { fail?: (url: string) => number | 'throw' | null; log?: string[]; version?: string } = {}) {
  return (async (input: any) => {
    const url = String(input);
    opts.log?.push(url);
    if (url === STYLE_URL) return new Response(JSON.stringify(STYLE), { headers: { 'Content-Type': 'application/json' } });
    if (url === 'https://tiles.openfreemap.org/planet') return new Response(JSON.stringify({ tiles: [TPL.replace('20261220_080001_pt', opts.version ?? '20261220_080001_pt')] }));
    const f = opts.fail?.(url);
    if (f === 'throw') throw new TypeError('network');
    if (typeof f === 'number') return new Response('', { status: f });
    return new Response(new Uint8Array(url.includes('mapterhorn') ? 1000 : 100), { headers: { 'Content-Type': 'application/x-protobuf' } });
  }) as unknown as typeof fetch;
}

const pts = line(700, 23, () => 0, 33.05, 35.55); // כ-16 ק"מ
const trip = { id: 't1', name: 'מסלול בדיקה', lat: pts.map((p) => p.lat), lon: pts.map((p) => p.lon) };

describe('תכנון חבילת אופליין', () => {
  it('גליפים וספרייטים של הסגנון', () => {
    const a = styleAssets(STYLE);
    expect(a.filter((u) => u.includes('/fonts/')).length).toBe(2 * GLYPH_RANGES.length);
    expect(a).toContain('https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/1280-1535.pbf');
    expect(a).toContain('https://tiles.openfreemap.org/sprites/ofm_f384/ofm@2x.png');
  });
  it('מסלול של 16 ק"מ: מפה עד זום 14, תבליט ברמות 9–12, בלי כפילויות', () => {
    const items = planItems(trip.lat, trip.lon, STYLE, TPL);
    const vec = items.filter((i) => i.kind === 'vector');
    const dem = items.filter((i) => i.kind === 'terrain');
    const vecZ = vec.map((i) => Number(i.url.split('/').at(-3)));
    expect(Math.max(...vecZ)).toBe(14);
    expect(Math.min(...vecZ)).toBe(6);
    expect(items.filter((i) => i.url.includes('natural_earth')).length).toBe(1);
    expect(dem.every((i) => i.url.startsWith('https://tiles.mapterhorn.com/') && !i.ofm)).toBe(true);
    const demZ = dem.map((i) => Number(i.url.split('/').at(-3)));
    expect(Math.min(...demZ)).toBe(9);
    expect(Math.max(...demZ)).toBe(12);
    expect(dem.length).toBeLessThan(60);
    expect(items.length).toBeLessThan(400);
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
    expect(vec.every((i) => i.ofm && i.key.includes('/planet/_/'))).toBe(true);
  });
});

describe('הורדת חבילת אופליין', () => {
  it('הורדה מלאה: הכול נשמר, נספר ונמדד', async () => {
    const cache = new FakeCache();
    const seen: number[] = [];
    const pack = await downloadPack(trip, { cache: cache as any, fetchFn: fakeFetch(), onProgress: (p) => seen.push(p.done) });
    expect(pack.remaining).toBe(0);
    expect(pack.failed).toBe(0);
    expect(Object.keys(pack.sizes).length).toBe(pack.planned);
    expect(cache.m.size).toBe(pack.planned);
    const t = packTotals(pack);
    expect(t.terrain.bytes).toBe(t.terrain.n * 1000);
    expect(t.vector.bytes).toBe(t.vector.n * 100);
    expect(packBytes(pack)).toBe(t.terrain.bytes + t.vector.bytes + t.style.bytes);
    expect(seen.at(-1)).toBe(pack.planned - 2);
    expect(pack.name).toBe('מסלול בדיקה');
  });
  it('עדכון חוזר אינו מוריד שוב את מה שכבר שמור, גם כשגרסת האריחים בשרת התחלפה', async () => {
    const cache = new FakeCache();
    const first = await downloadPack(trip, { cache: cache as any, fetchFn: fakeFetch() });
    const log: string[] = [];
    const second = await downloadPack(trip, { cache: cache as any, fetchFn: fakeFetch({ log, version: '20270103_001001_pt' }), previous: { ...first, name: 'שם שלי' } });
    expect(log).toEqual([STYLE_URL, 'https://tiles.openfreemap.org/planet']);
    expect(second.name).toBe('שם שלי');
    expect(Object.keys(second.sizes).length).toBe(first.planned);
  });
  it('אריחים שנכשלו מדווחים ואינם נספרים כשמורים; 404 אינו כישלון', async () => {
    const cache = new FakeCache();
    const pack = await downloadPack(trip, { cache: cache as any, fetchFn: fakeFetch({ fail: (u) => (u.includes('_pt/14/') ? 500 : u.includes('_pt/13/') ? 'throw' : u.includes('_pt/12/') ? 404 : null) }) });
    const items = planItems(trip.lat, trip.lon, STYLE, TPL);
    const z = (n: number) => items.filter((i) => i.kind === 'vector' && i.url.includes(`_pt/${n}/`)).length;
    expect(pack.failed).toBe(z(14) + z(13));
    expect(Object.keys(pack.sizes).length).toBe(pack.planned - z(14) - z(13) - z(12));
    expect(pack.remaining).toBe(0);
    // ניסיון חוזר משלים רק את החסרים
    const log: string[] = [];
    const again = await downloadPack(trip, { cache: cache as any, fetchFn: fakeFetch({ log }), previous: pack });
    expect(again.failed).toBe(0);
    expect(log.length).toBe(2 + z(14) + z(13) + z(12));
  });
  it('מסלול ארוך מאוד נעצר במגבלת OpenFreeMap ומדווח מה נותר', async () => {
    // כ-900 ק"מ
    const long = line(9000, 100, () => 0, 30, 35);
    const lt = { id: 't2', name: 'ארוך', lat: long.map((p) => p.lat), lon: long.map((p) => p.lon) };
    const cache = new FakeCache();
    const log: string[] = [];
    const part1 = await downloadPack(lt, { cache: cache as any, fetchFn: fakeFetch({ log }) });
    const ofm = log.filter((u) => u.startsWith('https://tiles.openfreemap.org/')).length;
    expect(ofm).toBeLessThanOrEqual(PART_TILES);
    expect(ofm).toBeGreaterThan(PART_TILES - 10);
    expect(part1.remaining).toBeGreaterThan(0);
    expect(part1.remaining + Object.keys(part1.sizes).length).toBe(part1.planned);
    const log2: string[] = [];
    const part2 = await downloadPack(lt, { cache: cache as any, fetchFn: fakeFetch({ log: log2 }), previous: part1 });
    expect(log2.filter((u) => u.startsWith('https://tiles.openfreemap.org/')).length).toBeLessThanOrEqual(PART_TILES);
    expect(part2.remaining).toBeLessThan(part1.remaining);
  });
  it('לא יותר מ-4 בקשות במקביל', async () => {
    let active = 0, peak = 0;
    const base = fakeFetch();
    const slow = (async (u: any) => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      return base(u);
    }) as unknown as typeof fetch;
    await downloadPack(trip, { cache: new FakeCache() as any, fetchFn: slow });
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1);
  });
  it('תקלה בשרת המפות: שגיאה ברורה, לא "מוכן"', async () => {
    const down = (async () => { throw new TypeError('x'); }) as unknown as typeof fetch;
    await expect(downloadPack(trip, { cache: new FakeCache() as any, fetchFn: down })).rejects.toBeInstanceOf(PackError);
    const bad = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    await expect(downloadPack(trip, { cache: new FakeCache() as any, fetchFn: bad })).rejects.toThrow(/503/);
  });
  it('ביטול באמצע: מה שלא ירד נשאר ב"נותרו"', async () => {
    const ac = new AbortController();
    let n = 0;
    const base = fakeFetch();
    const f = (async (u: any) => { if (++n === 30) ac.abort(); return base(u); }) as unknown as typeof fetch;
    const pack = await downloadPack(trip, { cache: new FakeCache() as any, fetchFn: f, signal: ac.signal });
    expect(pack.remaining).toBeGreaterThan(0);
    expect(pack.remaining + pack.failed + Object.keys(pack.sizes).length).toBe(pack.planned);
  });
  it('מחיקת חבילה משאירה קבצים שחבילה אחרת משתמשת בהם', async () => {
    const cache = new FakeCache();
    const a = await downloadPack(trip, { cache: cache as any, fetchFn: fakeFetch() });
    const b: Pack = { ...a, tripId: 'other', sizes: Object.fromEntries(Object.entries(a.sizes).slice(0, 50)) };
    const removed = await removePackFiles(a, [a, b], cache as any);
    expect(removed).toBe(a.planned - 50);
    expect(cache.m.size).toBe(50);
  });
});

describe('תצוגת גודל', () => {
  it('ערך מבודד מכיווניות, ביחידות קריאות', async () => {
    const { fmtBytes } = await import('../src/tiles');
    expect(fmtBytes(12.04 * 1048576)).toBe('\u206612.0 MB\u2069');
    expect(fmtBytes(2048)).toBe('\u20662 KB\u2069');
    expect(fmtBytes(0)).toBe('\u20661 KB\u2069');
  });
});
