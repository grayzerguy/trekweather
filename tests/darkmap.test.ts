import { describe, expect, it } from 'vitest';
import { darkColor, darkPaint, keepsColors } from '../src/darkmap';

const rgb = (s: string) => s.match(/[\d.]+/g)!.map(Number);

describe('dark map colours', () => {
  it('flips lightness: light becomes dark and dark becomes light', () => {
    const [r, g, b] = rgb(darkColor('#ffffff'));
    expect(Math.max(r, g, b)).toBeLessThan(40);
    const [r2, g2, b2] = rgb(darkColor('#000'));
    expect(Math.min(r2, g2, b2)).toBeGreaterThan(200);
  });
  it('keeps the hue and the alpha', () => {
    const [r, g, b, a] = rgb(darkColor('rgba(200, 230, 200, 0.5)')); // ירוק בהיר -> ירוק כהה
    expect(g).toBeGreaterThan(r); expect(g).toBeGreaterThan(b); expect(g).toBeLessThan(120); expect(a).toBe(0.5);
    const [r2, , b2] = rgb(darkColor('hsl(210, 60%, 85%)')); // כחול בהיר -> כחול כהה
    expect(b2).toBeGreaterThan(r2);
  });
  it('leaves non-colour strings alone', () => {
    expect(darkColor('residential')).toBe('residential');
    expect(darkColor('red')).toBe('red');
  });
  it('walks expressions and stop functions without touching match labels', () => {
    const out = darkPaint(['match', ['get', 'color'], 'black', '#000000', 'red', '#ff0000', '#ffffff']) as unknown[];
    expect(out[0]).toBe('match'); expect(out[2]).toBe('black'); expect(out[4]).toBe('red');
    expect(rgb(out[3] as string)[0]).toBeGreaterThan(200);
    const fn = darkPaint({ stops: [[6, '#fff'], [12, '#eee']] }) as { stops: [number, string][] };
    expect(fn.stops[0][0]).toBe(6); expect(rgb(fn.stops[0][1])[0]).toBeLessThan(40);
    expect(rgb(darkPaint('white') as string)[0]).toBeLessThan(40);
  });
  it('keeps data layers, the route and trail markings in their own colours', () => {
    for (const id of ['radar-img-3', 'radar-cov', 'tw-snow', 'tw-slope', 'route-line', 'me-dot', 'trails-line', 'hike-trail', 'rec-line']) expect(keepsColors(id, 'line')).toBe(true);
    expect(keepsColors('anything', 'raster')).toBe(true);
    for (const id of ['background', 'water', 'tw-contour', 'hike-area', 'hike-poi-label', 'landuse']) expect(keepsColors(id, 'fill')).toBe(false);
  });
});
