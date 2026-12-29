import { describe, expect, it } from 'vitest';
import { blurRgba } from '../src/smooth';

const img = (w: number, h: number, f: (x: number, y: number) => [number, number, number, number]) => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(f(x, y), (y * w + x) * 4);
  return d;
};

describe('radar smoothing', () => {
  it('leaves an empty image empty and a uniform image unchanged', () => {
    expect(blurRgba(img(8, 8, () => [0, 0, 0, 0]), 8, 8).every((v) => v === 0)).toBe(true);
    const u = blurRgba(img(8, 8, () => [10, 120, 200, 255]), 8, 8);
    expect([...u.slice(0, 4)]).toEqual([10, 120, 200, 255]);
    expect([...u.slice(-4)]).toEqual([10, 120, 200, 255]);
  });
  it('softens a hard edge without darkening the colour', () => {
    const out = blurRgba(img(16, 4, (x) => (x < 8 ? [0, 150, 255, 255] : [0, 0, 0, 0])), 16, 4);
    const px = (x: number) => [...out.slice((16 + x) * 4, (16 + x) * 4 + 4)];
    expect(px(2)[3]).toBe(255);
    expect(px(7)[3]).toBeLessThan(255); expect(px(7)[3]).toBeGreaterThan(120);
    expect(px(8)[3]).toBeGreaterThan(0); expect(px(8)[3]).toBeLessThan(130);
    expect(px(12)[3]).toBe(0);
    // הצבע בשוליים נשאר צבע הגשם, לא מתערבב עם שחור
    expect(px(8)[1]).toBeGreaterThan(140); expect(px(8)[2]).toBeGreaterThan(245);
  });
  it('keeps a small strong core visible', () => {
    const out = blurRgba(img(9, 9, (x, y) => (x === 4 && y === 4 ? [255, 255, 0, 255] : [0, 120, 255, 255])), 9, 9);
    const c = [...out.slice((4 * 9 + 4) * 4, (4 * 9 + 4) * 4 + 4)];
    expect(c[0]).toBeGreaterThan(25); // עדיין צהבהב ביחס לסביבה
    expect(c[3]).toBe(255);
  });
});

import { enhanceCloud } from '../src/smooth';
describe('satellite cloud enhancement', () => {
  it('thick cloud is opaque white, thin cloud is darker blue-grey and visible, faint haze and empty pixels vanish', () => {
    const px = new Uint8ClampedArray([137, 137, 137, 170, 100, 100, 100, 70, 90, 90, 90, 8, 0, 0, 0, 0]);
    enhanceCloud(px);
    expect([...px.slice(0, 4)]).toEqual([255, 255, 255, 255]);
    expect(px[7]).toBeGreaterThan(140);
    expect(px[4]).toBeLessThan(170); expect(px[6]).toBeGreaterThan(px[4]);
    expect(px[11]).toBe(0);
    expect([...px.slice(12, 16)]).toEqual([0, 0, 0, 0]);
  });
});
