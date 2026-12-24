import { describe, expect, it } from 'vitest';
import { cacheKey, lonLatToTile, routeTiles, splitParts, OFM_MAX_TILES, PART_TILES } from '../src/tiles';
import { nearestOnRoute, updatedEnd } from '../src/locate';
import { cumulativeDistance } from '../src/geo';
import { fetchTrails, overpassQuery, parseOverpass, routeBbox, trailColor, TrailsError, DEFAULT_TRAIL_COLOR } from '../src/trails';
import { line } from './helpers';

describe('אריחים', () => {
  it('המרת קואורדינטות לאריח: ערכים ידועים', () => {
    expect(lonLatToTile(0, 0, 0)).toEqual({ z: 0, x: 0, y: 0 });
    expect(lonLatToTile(0, 0, 1)).toEqual({ z: 1, x: 1, y: 1 });
    // ירושלים בזום 10
    expect(lonLatToTile(35.2137, 31.7683, 10)).toEqual({ z: 10, x: 612, y: 416 });
    expect(lonLatToTile(-180, 85.2, 3)).toEqual({ z: 3, x: 0, y: 0 });
    expect(lonLatToTile(179.999, -89, 3)).toEqual({ z: 3, x: 7, y: 7 });
  });
  it('מסלול של 16 ק"מ: מאות אריחים בודדות, הרחק מתחת למגבלה', () => {
    const pts = line(700, 23, () => 0, 33.05, 35.55);
    const tiles = routeTiles(pts.map((p) => p.lat), pts.map((p) => p.lon), 0, 14, 11);
    expect(tiles.filter((t) => t.z === 0)).toEqual([{ z: 0, x: 0, y: 0 }]);
    expect(tiles.filter((t) => t.z === 5).length).toBe(1);
    expect(tiles.filter((t) => t.z === 14).length).toBeGreaterThanOrEqual(21);
    expect(tiles.length).toBeLessThan(250);
    expect(new Set(tiles.map((t) => `${t.z}/${t.x}/${t.y}`)).size).toBe(tiles.length);
  });
  it('נקודות דלילות אינן מדלגות על אריחים שבדרך', () => {
    const lat = [33.0, 33.3];
    const lon = [35.5, 35.5];
    const tiles = routeTiles(lat, lon, 12, 12, 99);
    const ys = tiles.map((t) => t.y).sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBe(1);
    expect(ys.length).toBeGreaterThan(3);
  });
  it('חלוקה לחלקים בתוך מגבלת OpenFreeMap', () => {
    const parts = splitParts(Array.from({ length: 6100 }, (_, i) => i));
    expect(parts.length).toBe(3);
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(PART_TILES);
    expect(PART_TILES).toBeLessThan(OFM_MAX_TILES);
    expect(parts.flat().length).toBe(6100);
  });
  it('מפתח המטמון מתעלם מגרסת האריחים של OpenFreeMap', () => {
    const a = cacheKey('https://tiles.openfreemap.org/planet/20261220_080001_pt/14/9811/6603.pbf');
    const b = cacheKey('https://tiles.openfreemap.org/planet/20270103_001001_pt/14/9811/6603.pbf');
    expect(a).toBe(b);
    expect(a).toBe('https://tiles.openfreemap.org/planet/_/14/9811/6603.pbf');
    expect(cacheKey('https://tiles.mapterhorn.com/12/2452/1650.webp')).toBe('https://tiles.mapterhorn.com/12/2452/1650.webp');
    expect(cacheKey('https://tiles.openfreemap.org/styles/liberty')).toBe('https://tiles.openfreemap.org/styles/liberty');
  });
});

describe('מיקום GPS על המסלול', () => {
  const pts = line(101, 100, () => 0, 31.5, 35.3); // 10 ק"מ צפונה
  const lat = pts.map((p) => p.lat);
  const lon = pts.map((p) => p.lon);
  const dist = cumulativeDistance(lat, lon);
  it('נקודה על המסלול: מרחק אפס ומיקום נכון לאורכו', () => {
    const f = nearestOnRoute(lat, lon, dist, lat[40] + (lat[41] - lat[40]) / 2, 35.3)!;
    expect(f.offM).toBeLessThan(0.5);
    expect(f.alongM).toBeCloseTo(4050, -1);
  });
  it('נקודה 200 מ\' ממזרח למסלול', () => {
    const dLon = 200 / (111195 * Math.cos((31.52 * Math.PI) / 180));
    const f = nearestOnRoute(lat, lon, dist, lat[22], 35.3 + dLon)!;
    expect(f.offM).toBeGreaterThan(195);
    expect(f.offM).toBeLessThan(205);
    expect(f.alongM).toBeCloseTo(2200, -1);
  });
  it('לפני ההתחלה ואחרי הסוף: נצמד לקצה', () => {
    expect(nearestOnRoute(lat, lon, dist, 31.49, 35.3)!.alongM).toBe(0);
    expect(nearestOnRoute(lat, lon, dist, 31.7, 35.3)!.alongM).toBeCloseTo(dist[100], 3);
  });
  it('מסלול הלוך-חזור: הרמז מהמיקום הקודם בוחר את הכיוון הנכון', () => {
    const lat2 = [...lat, ...lat.slice(0, -1).reverse()];
    const lon2 = [...lon, ...lon.slice(0, -1).reverse()];
    const d2 = cumulativeDistance(lat2, lon2);
    const out = nearestOnRoute(lat2, lon2, d2, lat[30], 35.3, 2800)!;
    const back = nearestOnRoute(lat2, lon2, d2, lat[30], 35.3, 16800)!;
    expect(out.alongM).toBeCloseTo(3000, -1);
    expect(back.alongM).toBeCloseTo(17000, -1);
  });
  it('שעת סיום מעודכנת: הזמן שנותר לפי התוכנית, מעכשיו', () => {
    const start = 1_000_000;
    const arriveAt = (m: number) => start + (m / 4000) * 3600000; // 4 קמ"ש
    const plannedEnd = arriveAt(10000);
    // באמצע המסלול, 40 דקות באיחור
    const now = arriveAt(5000) + 40 * 60000;
    expect(updatedEnd(now, 5000, arriveAt, plannedEnd)).toBe(plannedEnd + 40 * 60000);
    expect(updatedEnd(now, 10000, arriveAt, plannedEnd)).toBe(now);
  });
});

describe('סימון שבילים', () => {
  it('צבע מ-osmc:symbol, מ-colour, וברירת מחדל לערך לא מוכר', () => {
    expect(trailColor({ 'osmc:symbol': 'blue:white:blue_stripe' })).toBe('#1e63d0');
    expect(trailColor({ 'osmc:symbol': 'RED:white:red_bar' })).toBe('#d32f2f');
    expect(trailColor({ colour: '#00FF7f' })).toBe('#00ff7f');
    expect(trailColor({ colour: 'green' })).toBe('#2e7d32');
    expect(trailColor({ 'osmc:symbol': 'javascript:alert(1)', colour: 'url(x)' })).toBe(DEFAULT_TRAIL_COLOR);
    expect(trailColor({})).toBe(DEFAULT_TRAIL_COLOR);
  });
  it('bbox עם שוליים ושאילתה', () => {
    const b = routeBbox([33.05, 33.2], [35.5, 35.6], 1500);
    expect(b[0]).toBeLessThan(33.05); expect(b[2]).toBeGreaterThan(33.2);
    expect(b[1]).toBeLessThan(35.5); expect(b[3]).toBeGreaterThan(35.6);
    expect(b[2] - 33.2).toBeCloseTo(0.0135, 3);
    const q = overpassQuery(b);
    expect(q).toContain('relation["route"~"^(hiking|foot)$"]');
    expect(q).toContain(';out geom(');
    expect(q).not.toContain('out tags');
  });
  const sample = {
    elements: [
      { type: 'relation', id: 1, tags: { name: 'שביל ישראל', ref: 'INT', 'osmc:symbol': 'orange:white:blue_stripe', network: 'nwn' },
        members: [
          { type: 'way', ref: 10, role: '', geometry: [{ lat: 33.1, lon: 35.55 }, { lat: 33.11, lon: 35.551 }, { lat: 33.12, lon: 35.552 }] },
          { type: 'node', ref: 5, role: 'guidepost', lat: 33.1, lon: 35.55 },
          { type: 'way', ref: 11, role: '', geometry: [{ lat: 33.12, lon: 35.552 }, null, { lat: 'x', lon: 1 }] },
        ] },
      { type: 'relation', id: 2, tags: { name: 'x'.repeat(300) }, members: [{ type: 'way', ref: 12, geometry: [{ lat: 33.0, lon: 35.5 }, { lat: 33.01, lon: 35.5 }] }] },
      { type: 'way', id: 3 },
      { type: 'relation', id: 4, members: [{ type: 'way', ref: 13 }] },
    ],
  };
  it('המרת תשובת Overpass: רק דרכים עם גיאומטריה תקינה', () => {
    const t = parseOverpass(sample, [33, 35.5, 33.2, 35.6], 123);
    expect(t.features.length).toBe(2);
    expect(t.features[0].properties).toEqual({ name: 'שביל ישראל', ref: 'INT', color: '#ef6c00', network: 'nwn' });
    expect(t.features[0].geometry.coordinates).toEqual([[[35.55, 33.1], [35.551, 33.11], [35.552, 33.12]]]);
    expect(t.features[1].properties.name.length).toBe(80);
    expect(t.fetchedAt).toBe(123);
    expect(t.truncated).toBe(false);
  });
  it('תשובה ריקה או פגומה: אין שבילים, בלי קריסה', () => {
    expect(parseOverpass({}, [0, 0, 1, 1]).features).toEqual([]);
    expect(parseOverpass(null, [0, 0, 1, 1]).features).toEqual([]);
  });
  it('כמות גדולה מדי נחתכת ומסומנת', () => {
    expect(parseOverpass(sample, [0, 0, 1, 1], 1, 4).truncated).toBe(true);
  });
  it('תקלות במקור מדווחות בבירור', async () => {
    const lat = [33.05, 33.2], lon = [35.5, 35.6];
    await expect(fetchTrails(lat, lon, (() => Promise.reject(new TypeError('x'))) as any)).rejects.toBeInstanceOf(TrailsError);
    await expect(fetchTrails(lat, lon, (() => Promise.resolve(new Response('', { status: 429 }))) as any)).rejects.toThrow(/עמוס/);
    await expect(fetchTrails(lat, lon, (() => Promise.resolve(new Response('<html>', { status: 200 }))) as any)).rejects.toThrow(/אינה ניתנת לקריאה/);
    await expect(fetchTrails(lat, lon, (() => Promise.resolve(new Response('{"elements":[],"remark":"runtime error: Query timed out"}'))) as any)).rejects.toThrow(/בזמן/);
    await expect(fetchTrails([10, 30], [10, 30], fetch)).rejects.toThrow(/גדול מדי/);
    const ok = await fetchTrails(lat, lon, (() => Promise.resolve(new Response(JSON.stringify(sample)))) as any);
    expect(ok.features.length).toBe(2);
  });
});
