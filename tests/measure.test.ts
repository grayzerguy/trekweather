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
