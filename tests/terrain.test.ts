import { describe, expect, it } from 'vitest';
import { demSampler, exposureAlong, exposureSummary, slopeClass, slopeDegrees, slopeRgba, type Dem } from '../src/terrain';

const plane = (w: number, f: (r: number, c: number) => number): Dem => {
  const data = new Float32Array(w * w);
  for (let r = 0; r < w; r++) for (let c = 0; c < w; c++) data[r * w + c] = f(r, c);
  return { width: w, height: w, data };
};

describe('slope shading', () => {
  it('computes the slope of a tilted plane from the pixel size at that latitude', () => {
    // זום 12, y=1648: קו רוחב כ-31.6°. פיקסל של אריח 64 = כ-130 מ'
    const z = 12, y = 1648;
    const px = (40075016.686 * Math.cos((31.6 * Math.PI) / 180)) / (2 ** z * 64);
    const t = plane(64, (_r, c) => c * px); // 45° מזרחה
    const deg = slopeDegrees(t, z, y);
    expect(deg[10 * 64 + 10]).toBeGreaterThan(44);
    expect(deg[10 * 64 + 10]).toBeLessThan(46);
    expect(slopeDegrees(plane(64, () => 500), z, y)[100]).toBe(0);
  });
  it('leaves gentle terrain transparent and colours steep terrain by class', () => {
    expect(slopeClass(20)).toBeNull();
    expect(slopeClass(28)!.label).toBe('27°–30°');
    expect(slopeClass(37)!.label).toBe('35°–40°');
    expect(slopeClass(60)!.label).toBe('מעל 45°');
    const flat = slopeRgba(plane(16, () => 100), 12, 1648);
    expect(flat.every((v) => v === 0)).toBe(true);
    const steep = slopeRgba(plane(16, (_r, c) => c * 10000), 12, 1648);
    expect(steep[3]).toBe(255);
  });
});

describe('sun and shade along a route', () => {
  // 21.6.2026: בצהריים השמש כמעט בזנית בים המלח; ב-03:00 UTC (06:00 מקומי) היא נמוכה במזרח-צפון-מזרח
  const noon = Date.UTC(2026, 5, 21, 9, 40);
  const morning = Date.UTC(2026, 5, 21, 3, 15);
  const night = Date.UTC(2026, 5, 21, 22, 0);
  const p = { lat: 31.5, lon: 35.4 };
  it('is sunny on flat ground by day and night after dark', async () => {
    const flat = async () => 0;
    expect(await exposureAlong([{ ...p, t: noon }, { ...p, t: morning }, { ...p, t: night }], flat)).toEqual(['sun', 'sun', 'night']);
  });
  it('is shaded when a ridge stands between the point and a low sun, but not at noon', async () => {
    const ridgeEast = async (_lat: number, lon: number) => (lon > 35.402 ? 800 : 0); // קיר של 800 מ', כ-190 מ' מזרחה
    expect(await exposureAlong([{ ...p, t: morning }], ridgeEast)).toEqual(['shade']);
    expect(await exposureAlong([{ ...p, t: noon }], ridgeEast)).toEqual(['sun']);
    const ridgeWest = async (_lat: number, lon: number) => (lon < 35.398 ? 800 : 0);
    expect(await exposureAlong([{ ...p, t: morning }], ridgeWest)).toEqual(['sun']);
  });
  it('summarises lengths and the longest sunny stretch', () => {
    const s = exposureSummary([0, 1000, 2000, 3000, 4000, 5000], ['shade', 'sun', 'sun', 'night', 'sun', 'sun']);
    expect(s).toEqual({ sunM: 3000, shadeM: 1000, nightM: 1000, longestSun: { fromM: 1000, toM: 3000 } });
    expect(exposureSummary([0, 500], ['night', 'night']).longestSun).toBeNull();
  });
  it('samples the right pixel of the right tile and fetches each tile once', async () => {
    let calls = 0;
    const s = demSampler(async (_z, x, y) => { calls++; return plane(4, (r, c) => x * 1000 + y + r * 10 + c); }, 11);
    // lon 35.4 → x=1225, lat 31.5 → y=835 בזום 11
    const v = await s(31.5, 35.4);
    expect(Math.floor(v / 1000)).toBe(1225);
    await s(31.5001, 35.4001);
    expect(calls).toBe(1);
  });
});
