import { describe, expect, it } from 'vitest';
import { fetchCatalog, parseCatalog, regionDir, regionsBase, regionTotal, toManifest } from '../src/regions';

const good = { id: 'greece', name: 'יוון', builtAt: '2026-12-24T15:11:00Z', bounds: [19.2, 34.7, 29.7, 41.8],
  files: { base: { file: 'base.pmtiles', bytes: 331259829 }, trails: { file: 'trails.pmtiles', bytes: 41700846 }, places: { file: 'places.json.gz', bytes: 649042 } } };
const loc = { href: 'https://example.github.io/app/#/maps', origin: 'https://example.github.io' };
const store = (v: string | null) => ({ getItem: () => v });

describe('regions feature switch', () => {
  it('is off by default and stays off for an external or malformed override', () => {
    expect(regionsBase(loc, store(null))).toBeNull();
    expect(regionsBase(loc, store('https://evil.example/maps/'))).toBeNull();
    expect(regionsBase(loc, store('//evil.example/maps/'))).toBeNull();
    expect(regionsBase(loc, store('./../../other/'))).toBeNull();
    expect(regionsBase(loc, store('./regions'))).toBeNull();
    expect(regionsBase(loc, null)).toBeNull();
  });
  it('accepts a same-site test path', () => {
    expect(regionsBase(loc, store('./regions/'))).toBe('https://example.github.io/app/regions/');
  });
});

describe('regions catalog', () => {
  it('keeps valid regions and drops broken, duplicate and reserved ones', () => {
    const cat = parseCatalog({ format: 'trekweather-regions-1', regions: [
      good,
      { ...good },
      { ...good, id: 'israel' },
      { ...good, id: '../x' },
      { ...good, id: 'morocco', bounds: [10, 20, 5, 30] },
      { ...good, id: 'bad-file', files: { ...good.files, base: { file: '../base.pmtiles', bytes: 5 } } },
      { ...good, id: 'no-places', name: ' מרוקו ', files: { base: good.files.base, trails: good.files.trails, places: { file: 'x.exe', bytes: 3 } } },
      null, 7,
    ] });
    expect(cat.map((r) => r.id)).toEqual(['greece', 'no-places']);
    expect(cat[1].name).toBe('מרוקו');
    expect(cat[1].files.places).toBeUndefined();
    expect(regionTotal(cat[0])).toBe(331259829 + 41700846 + 649042);
    expect(toManifest(cat[0]).region).toBe('greece');
    expect(regionDir('https://h/m/', 'greece')).toBe('https://h/m/greece/');
  });
  it('rejects an unknown format, and reports a failing source as a failure', async () => {
    expect(() => parseCatalog({ regions: [] })).toThrow();
    await expect(fetchCatalog('https://h/', (async () => new Response('x', { status: 503 })) as any)).rejects.toThrow(/503/);
    await expect(fetchCatalog('https://h/', (async () => { throw new TypeError('net'); }) as any)).rejects.toThrow(/אין חיבור/);
    await expect(fetchCatalog('https://h/', (async () => new Response('not json')) as any)).rejects.toThrow(/קריאה/);
    const ok = await fetchCatalog('https://h/', (async () => new Response(JSON.stringify({ format: 'trekweather-regions-1', regions: [good] }))) as any);
    expect(ok).toHaveLength(1);
  });
});
