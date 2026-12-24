import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { assessUpstream, basinPoints, cellAt, cellCenter, cellKm2, HydroError, OUTLET, parseFlow, routeReaches, UpstreamCounter, upstreamCells, type FlowGrid, type RainSeries } from '../src/hydro';
import { cumulativeDistance } from '../src/geo';

// רשת מלאכותית 5×5: עמק שיורד דרומה בעמודה האמצעית, והצדדים מתנקזים אליו
function toyGrid(): FlowGrid {
  const w = 5, h = 5;
  const dir = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) dir[y * w + x] = x < 2 ? 0 : x > 2 ? 4 : 2; // מזרח / מערב / דרום
  dir[4 * w + 2] = OUTLET;
  return { z: 9, tile: 512, x0: 156800, y0: 107000, w, h, dir, builtAt: '', source: '' };
}

describe('רשת זרימה מלאכותית', () => {
  const g = toyGrid();
  it('ספירת תאים במעלה', () => {
    const c = new UpstreamCounter(g);
    expect(c.count(0)).toBe(1);
    expect(c.count(1)).toBe(2);
    expect(c.count(2)).toBe(5); // שורה עליונה: 2+2 מהצדדים ועצמו
    expect(c.count(2 * 5 + 2)).toBe(15);
    expect(c.count(4 * 5 + 2)).toBe(25);
  });
  it('איסוף תאי האגן, מהקרוב לרחוק, עם קיטוע', () => {
    const all = upstreamCells(g, 4 * 5 + 2, 100);
    expect(all.cells.length).toBe(25);
    expect(all.truncated).toBe(false);
    expect(all.cells[0]).toBe(22);
    const part = upstreamCells(g, 4 * 5 + 2, 6);
    expect(part.truncated).toBe(true);
    expect(part.cells.length).toBe(6);
  });
  it('תא ↔ קואורדינטות', () => {
    const p = cellCenter(g, 12);
    expect(cellAt(g, p.lat, p.lon)).toBe(12);
    expect(cellAt(g, 0, 0)).toBe(-1);
    expect(cellKm2(g, 12)).toBeGreaterThan(0.012);
    expect(cellKm2(g, 12)).toBeLessThan(0.024);
  });
});

describe('קובץ האגנים', () => {
  it('קובץ פגום נדחה בבירור', () => {
    expect(() => parseFlow(new ArrayBuffer(4))).toThrow(HydroError);
    const bad = new Uint8Array(64);
    new DataView(bad.buffer).setUint32(0, 5000, true);
    expect(() => parseFlow(bad.buffer)).toThrow(/מבנה/);
    const hdr = new TextEncoder().encode(JSON.stringify({ format: 'trekweather-flow-1', z: 9, tile: 512, x0: 0, y0: 0, w: 100, h: 100 }));
    const cut = new Uint8Array(4 + hdr.length + 50);
    new DataView(cut.buffer).setUint32(0, hdr.length, true);
    cut.set(hdr, 4);
    expect(() => parseFlow(cut.buffer)).toThrow(/קטוע/);
  });
});

// קטע אמיתי מהרשת: נחל ערוגות ומדבר יהודה (נבנה ב-mapbuild/flowgrid.py)
const buf = gunzipSync(readFileSync(resolve(__dirname, 'fixtures/flow-judean.bin.gz')));
const g = parseFlow(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const T0 = Date.UTC(2026, 11, 26, 6);

/** יורד מנקודה במורד הזרימה ומחזיר את המסלול כקואורדינטות */
function downstream(lat: number, lon: number, steps: number) {
  const counter = new UpstreamCounter(g);
  // מתחילים מהתא עם שטח ההיקוות הגדול בסביבה, כלומר מהערוץ עצמו
  let c = cellAt(g, lat, lon), best = 0;
  const x0 = c % g.w, y0 = Math.floor(c / g.w);
  for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
    const j = (y0 + dy) * g.w + x0 + dx;
    const n = counter.count(j);
    if (n > best) { best = n; c = j; }
  }
  const DX = [1, 1, 0, -1, -1, -1, 0, 1], DY = [0, 1, 1, 1, 0, -1, -1, -1];
  const la: number[] = [], lo: number[] = [];
  for (let i = 0; i < steps && g.dir[c] !== OUTLET; i++) {
    const p = cellCenter(g, c);
    la.push(p.lat); lo.push(p.lon);
    c += DY[g.dir[c]] * g.w + DX[g.dir[c]];
  }
  return { lat: la, lon: lo };
}

describe('בדיקת קבלה: נחל במדבר יהודה', () => {
  // מסלול של כ-3 ק"מ בתוך קניון נחל ערוגות, מעל עין גדי
  const route = downstream(31.457, 35.36, 25);
  const dist = cumulativeDistance(route.lat, route.lon);
  const found = routeReaches(g, route.lat, route.lon, dist, { minKm2: 3 });
  const reach = found.reaches[0];

  it('המסלול מזוהה כעובר בנחל, עם שטח היקוות שתואם את נחל ערוגות (כ-235 קמ"ר)', () => {
    expect(dist[dist.length - 1]).toBeGreaterThan(2000);
    expect(found.reaches.length).toBe(1);
    expect(found.outside).toBe(false);
    expect(reach.areaKm2).toBeGreaterThan(200);
    expect(reach.areaKm2).toBeLessThan(260);
    expect(reach.toM - reach.fromM).toBeGreaterThan(1800);
  });

  const basin = upstreamCells(g, reach.outlet, 400000);
  const points = basinPoints(g, basin.cells, 12);

  it('נקודות הדגימה מכסות את האגן עד הרי חברון, הרחק מהמסלול', () => {
    expect(basin.truncated).toBe(false);
    expect(points.length).toBeGreaterThanOrEqual(4);
    expect(points.length).toBeLessThanOrEqual(12);
    expect(Math.min(...points.map((p) => p.lon))).toBeLessThan(35.2); // כ-18 ק"מ מערבה מהמסלול
    expect(points.reduce((s, p) => s + p.share, 0)).toBeGreaterThan(0.95);
  });

  const hours = Array.from({ length: 72 }, (_, i) => (T0 - 36 * 3600000) / 1000 + i * 3600);
  const series = (rain: (p: { lat: number; lon: number }, hourIdx: number, model: string) => number | null): RainSeries[] =>
    points.map((p) => ({ lat: p.lat, lon: p.lon, times: hours, byModel: { ecmwf: hours.map((_, i) => rain(p, i, 'ecmwf')), gfs: hours.map((_, i) => rain(p, i, 'gfs')) } }));
  const TH: [number, number, number] = [0.5, 5, 20];

  it('גשם רק במעלה האגן, יבש לגמרי במסלול עצמו: חייבת לצאת אזהרה', () => {
    // 3 מ"מ לשעה במשך 3 שעות, 10 שעות לפני ההגעה, רק מערבית לקו אורך 35.2 ורק במודל אחד
    const r = assessUpstream(series((p, i, m) => (p.lon < 35.2 && m === 'gfs' && i >= 26 && i < 29 ? 3 : 0)), T0, T0 + 3600000, TH);
    expect(r.level).toBe(2);
    expect(r.maxSumMm).toBeCloseTo(9, 5);
    expect(r.maxRateMm).toBe(3);
    expect(r.wettestModel).toBe('gfs');
    expect(r.modelsWithRain).toBe(1);
    expect(r.models).toBe(2);
    expect(r.peakAt).toBe(hours[26] * 1000);
  });
  it('גשם שירד יותר מ-24 שעות לפני ההגעה אינו נספר, וגשם כבד מדורג כסכנה', () => {
    expect(assessUpstream(series((_p, i) => (i < 10 ? 5 : 0)), T0, T0 + 3600000, TH).level).toBe(0);
    expect(assessUpstream(series((p, i) => (p.lon < 35.2 && i >= 30 && i < 34 ? 8 : 0)), T0, T0 + 3600000, TH).level).toBe(3);
    expect(assessUpstream(series((_p, i) => (i === 30 ? 0.6 : 0)), T0, T0 + 3600000, TH).level).toBe(1);
  });
  it('בלי גשם: רמה 0, שהממשק מציג כ"לא נחזה גשם נכון ל-..." ולא כ"בטוח"', () => {
    const r = assessUpstream(series(() => 0), T0, T0 + 3600000, TH);
    expect(r.level).toBe(0);
    expect(r.coverage).toBe(1);
    expect(r.peakAt).toBeNull();
  });
  it('נתונים חסרים אינם הופכים ל"לא נחזה גשם"', () => {
    expect(assessUpstream(series(() => null), T0, T0 + 3600000, TH).level).toBeNull();
    expect(assessUpstream([], T0, T0 + 3600000, TH).level).toBeNull();
    // רק שליש מהחלון מכוסה, ובו אין גשם: לא ידוע
    const partial = assessUpstream(series((_p, i) => (i > 30 ? 0 : null)), T0, T0 + 3600000, TH);
    expect(partial.level).toBeNull();
    expect(partial.coverage).toBeLessThan(0.75);
    // כיסוי חלקי, אבל בחלק שיש נחזה גשם: מזהירים
    expect(assessUpstream(series((_p, i) => (i > 30 ? 2 : null)), T0, T0 + 3600000, TH).level).toBe(2);
  });
  it('מסלול על רכס אינו מסומן כנחל, ומסלול מחוץ לרשת מדווח', () => {
    // קו ישר על קו פרשת המים שמצפון לקניון
    const la = [31.52, 31.523, 31.526], lo = [35.30, 35.303, 35.306];
    const ridge = routeReaches(g, la, lo, cumulativeDistance(la, lo), { minKm2: 3 });
    expect(ridge.reaches.every((r) => r.areaKm2 < 60)).toBe(true);
    const far = routeReaches(g, [43.35, 43.36], [42.44, 42.45], [0, 1300], { minKm2: 3 });
    expect(far.outside).toBe(true);
    expect(far.reaches.length).toBe(0);
  });
});
