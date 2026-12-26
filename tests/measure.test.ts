import { describe, expect, it } from 'vitest';
import { measureStats } from '../src/measure';

describe('point-to-point measuring', () => {
  it('is empty for fewer than two points', () => {
    expect(measureStats([])).toEqual({ legs: [], totalM: 0, lastBearing: null, directM: 0 });
    expect(measureStats([[32, 35]]).totalM).toBe(0);
  });
  it('measures one leg: a minute of latitude is one nautical mile, heading north', () => {
    const s = measureStats([[32, 35], [32 + 1 / 60, 35]]);
    expect(s.totalM).toBeGreaterThan(1845); expect(s.totalM).toBeLessThan(1860);
    expect(s.lastBearing).toBeCloseTo(0, 3);
    expect(s.directM).toBeCloseTo(s.totalM, 6);
  });
  it('sums several legs and reports the last bearing and the direct distance', () => {
    const s = measureStats([[32, 35], [32.01, 35], [32.01, 35.01]]);
    expect(s.legs).toHaveLength(2);
    expect(s.totalM).toBeCloseTo(s.legs[0] + s.legs[1], 6);
    expect(s.lastBearing!).toBeGreaterThan(89); expect(s.lastBearing!).toBeLessThan(91);
    expect(s.directM).toBeLessThan(s.totalM);
    expect(s.directM).toBeCloseTo(Math.hypot(s.legs[0], s.legs[1]), -1);
  });
});

import { alongRoute, ascDesc, walkMinutes } from '../src/measure';

describe('walking distance', () => {
  const lat = [32, 32.001, 32.002, 32.003, 32.004], lon = [35, 35, 35, 35, 35], dist = [0, 111, 222, 333, 444];
  it('cuts the loaded route between two points on it, in the direction asked', () => {
    const a = { alongM: 50, lat: 32.00045, lon: 35 }, b = { alongM: 300, lat: 32.0027, lon: 35 };
    const f = alongRoute(lat, lon, dist, a, b);
    expect(f.lengthM).toBe(250);
    expect(f.coords).toEqual([[35, 32.00045], [35, 32.001], [35, 32.002], [35, 32.0027]]);
    expect([f.iLo, f.iHi]).toEqual([1, 2]);
    const r = alongRoute(lat, lon, dist, b, a);
    expect(r.lengthM).toBe(250);
    expect(r.coords[0]).toEqual([35, 32.0027]); expect(r.coords.at(-1)).toEqual([35, 32.00045]);
  });
  it('handles two points on the same segment', () => {
    const f = alongRoute(lat, lon, dist, { alongM: 120, lat: 32.0011, lon: 35 }, { alongM: 200, lat: 32.0018, lon: 35 });
    expect(f.coords).toHaveLength(2); expect(f.lengthM).toBe(80); expect(f.iLo).toBe(-1);
  });
  it('sums ascent and descent and ignores noise below the threshold', () => {
    expect(ascDesc([100, 102, 99, 101, 100])).toEqual({ asc: 0, desc: 0 });
    expect(ascDesc([100, 120, 150, 130, null, 160])).toEqual({ asc: 80, desc: 20 });
    expect(ascDesc([100])).toBeNull();
  });
  it('estimates walking time by the default rule', () => {
    expect(walkMinutes(4000, 0)).toBe(60);
    expect(walkMinutes(4000, 600)).toBe(120);
  });
});
