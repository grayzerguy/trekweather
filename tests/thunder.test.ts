import { describe, expect, it } from 'vitest';
import { gridPoints, isThunder, padBounds, parseThunder, thunderUrl } from '../src/thunder';

const NOW = Date.UTC(2026, 11, 29, 5, 20);
const H = (h: number) => Date.UTC(2026, 11, 29, h) / 1000;
const loc = (codes: number[]) => ({ hourly: { time: [H(5), H(6), H(7)], weather_code: codes } });

describe('thunderstorm forecast', () => {
  it('only thunderstorm codes count, rain does not', () => {
    expect([95, 96, 99].every(isThunder)).toBe(true);
    expect([0, 3, 61, 65, 80, 82, 71, null, undefined].some(isThunder)).toBe(false);
  });
  it('builds a grid inside the bounds and one request for all points', () => {
    const g = gridPoints([34, 29, 36, 33], 5);
    expect(g).toHaveLength(25);
    expect(g.every((p) => p.lat > 29 && p.lat < 33 && p.lon > 34 && p.lon < 36)).toBe(true);
    expect(thunderUrl(g.slice(0, 2))).toContain('latitude=29.40,29.40&longitude=34.20,34.60&hourly=weather_code');
  });
  it('reports storms in the window, separates the own point, ignores heavy rain', () => {
    const pts = [{ lat: 32, lon: 35 }, { lat: 31, lon: 35 }, { lat: 30, lon: 35 }, { lat: 29, lon: 35 }];
    const r = parseThunder([loc([3, 95, 3]), loc([65, 82, 81]), loc([3, 3, 99]), loc([96, 3, 3])], pts, 0, NOW);
    expect(r.own).toMatchObject({ lat: 32, time: H(6) * 1000, hail: false });
    expect(r.hits.map((h) => [h.lat, h.hail])).toEqual([[30, true], [29, true]]);
    expect(r.checked).toBe(3);
  });
  it('a storm beyond the window or in a past hour is not reported', () => {
    const pts = [{ lat: 32, lon: 35 }];
    expect(parseThunder([loc([3, 3, 95])], pts, -1, NOW, 3600000).hits).toHaveLength(0);
    expect(parseThunder([{ hourly: { time: [H(3), H(4), H(5)], weather_code: [95, 95, 3] } }], pts, -1, NOW).hits).toHaveLength(0);
  });
  it('a malformed or short answer throws instead of reading as "no storms"', () => {
    const pts = [{ lat: 32, lon: 35 }, { lat: 31, lon: 35 }];
    expect(() => parseThunder([loc([3, 3, 3])], pts, -1, NOW)).toThrow();
    expect(() => parseThunder({ error: true }, pts, -1, NOW)).toThrow();
    expect(() => parseThunder([{ hourly: {} }, { hourly: {} }], pts, -1, NOW)).toThrow();
  });
  it('a close-up view is widened so the grid is not finer than the weather model', () => {
    const b = padBounds([35.20, 31.77, 35.22, 31.79]);
    expect(b[2] - b[0]).toBeCloseTo(1.2); expect(b[3] - b[1]).toBeCloseTo(1.2);
    expect(padBounds([30, 25, 40, 35])).toEqual([30, 25, 40, 35]);
  });
});
