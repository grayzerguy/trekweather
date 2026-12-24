import { describe, expect, it } from 'vitest';
import {
  ascentDescent, cumulativeDistance, fillElevation, findPeaks, haversine, interpAt, samplePoints, smoothElevation, thinIndices,
} from '../src/geo';

describe('מרחקים', () => {
  it('מעלה אחת של קו רוחב היא כ-111.2 ק"מ', () => {
    expect(haversine(31, 35, 32, 35)).toBeGreaterThan(111000);
    expect(haversine(31, 35, 32, 35)).toBeLessThan(111400);
  });
  it('מרחק מצטבר אינו סופר קפיצה בין מקטעים', () => {
    const lat = [31, 31.001, 31.5, 31.501];
    const lon = [35, 35, 35, 35];
    const joined = cumulativeDistance(lat, lon);
    const split = cumulativeDistance(lat, lon, [2]);
    expect(joined[3]).toBeGreaterThan(50000);
    expect(split[3]).toBeCloseTo(2 * haversine(31, 35, 31.001, 35), 3);
  });
  it('דילול שומר את הקצוות ואינו עובר את המכסה', () => {
    const n = 50000;
    const lat = Array.from({ length: n }, (_, i) => 31 + i * 1e-5);
    const lon = new Array(n).fill(35);
    const keep = thinIndices(lat, lon, 8000);
    expect(keep[0]).toBe(0);
    expect(keep[keep.length - 1]).toBe(n - 1);
    expect(keep.length).toBeLessThanOrEqual(8000);
    expect(keep.length).toBeGreaterThan(3000);
  });
});

describe('גבהים', () => {
  it('השלמת גבהים חסרים באינטרפולציה לפי מרחק', () => {
    const r = fillElevation([0, 100, 300, 400, 500], [NaN, 100, NaN, 400, NaN])!;
    expect(r.ele).toEqual([100, 100, 300, 400, 400]);
    expect(r.filled).toBe(3);
  });
  it('אין אף גובה: מחזיר null ולא ממציא', () => {
    expect(fillElevation([0, 100], [NaN, NaN])).toBeNull();
  });
  it('רעש GPS על מישור אינו מייצר עלייה מצטברת', () => {
    const n = 2000;
    const dist = Array.from({ length: n }, (_, i) => i * 10);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 6; // ±3 מ'
    const noisy = dist.map(() => 500 + rnd());
    const raw = ascentDescent(noisy, 0.1);
    const smooth = ascentDescent(smoothElevation(dist, noisy));
    expect(raw.ascent).toBeGreaterThan(1000);
    expect(smooth.ascent).toBeLessThan(40);
  });
  it('עלייה אמיתית נשמרת אחרי ההחלקה', () => {
    const n = 1001;
    const dist = Array.from({ length: n }, (_, i) => i * 10);
    let seed = 3;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 4;
    // 600 מ' עלייה ואחריהם 300 מ' ירידה
    const ele = dist.map((d) => (d <= 6000 ? 200 + d * 0.1 : 800 - (d - 6000) * 0.075) + rnd());
    const r = ascentDescent(smoothElevation(dist, ele));
    expect(r.ascent).toBeGreaterThan(570);
    expect(r.ascent).toBeLessThan(640);
    expect(r.descent).toBeGreaterThan(270);
    expect(r.descent).toBeLessThan(340);
  });
  it('קפיצה בודדת של 200 מ\' מוסרת', () => {
    const dist = Array.from({ length: 50 }, (_, i) => i * 20);
    const ele = dist.map(() => 300);
    ele[25] = 500;
    expect(Math.max(...smoothElevation(dist, ele))).toBeLessThan(301);
  });
  it('אינטרפולציה לפי מרחק', () => {
    expect(interpAt([0, 10, 20], [0, 100, 300], 15)).toBe(200);
    expect(interpAt([0, 10], [5, 7], -3)).toBe(5);
    expect(interpAt([0, 10], [5, 7], 99)).toBe(7);
  });
});

describe('פסגות ודגימה', () => {
  const dist = Array.from({ length: 2001 }, (_, i) => i * 10); // 20 ק"מ
  // שתי פסגות: 900 מ' בק"מ 5 ו-1400 מ' בק"מ 14, עם אוכף ביניהן
  const ele = dist.map((d) => 300 + 600 * Math.exp(-(((d - 5000) / 1200) ** 2)) + 1100 * Math.exp(-(((d - 14000) / 1500) ** 2)));
  it('מזהה שתי פסגות בולטות ואת הגבוהה', () => {
    const peaks = findPeaks(ele);
    expect(peaks.length).toBe(2);
    expect(dist[peaks[0].index]).toBeCloseTo(5000, -2);
    expect(dist[peaks[1].index]).toBeCloseTo(14000, -2);
    expect(peaks[1].ele).toBeCloseTo(1400, -1);
  });
  it('גבשושית קטנה אינה פסגה', () => {
    const bumpy = ele.map((e, i) => e + (i === 300 ? 0 : 20 * Math.exp(-(((dist[i] - 9500) / 100) ** 2))));
    expect(findPeaks(bumpy).length).toBe(2);
  });
  it('דגימה כל 2 ק"מ בערך, כולל התחלה, סוף ופסגות', () => {
    const s = samplePoints(dist, findPeaks(ele), 2000);
    expect(s[0].distM).toBe(0);
    expect(s[s.length - 1].distM).toBe(20000);
    expect(s.filter((x) => x.isPeak).length).toBe(2);
    expect(s.length).toBeGreaterThanOrEqual(11);
    expect(s.length).toBeLessThanOrEqual(13);
    for (let i = 1; i < s.length; i++) expect(s[i].distM - s[i - 1].distM).toBeLessThanOrEqual(2600);
  });
  it('מסלול ארוך מאוד: לא יותר מ-60 דגימות', () => {
    const long = Array.from({ length: 5001 }, (_, i) => i * 100); // 500 ק"מ
    expect(samplePoints(long, [], 2000).length).toBeLessThanOrEqual(60);
  });
});

import { reverseTrip } from '../src/route';

describe('reverseTrip', () => {
  it('flips the points, mirrors breaks and nights, and drops everything computed for the old direction', () => {
    const trip: any = { id: 'a', name: 'n', lat: [31, 31.01, 31.03], lon: [35, 35, 35], ele: [100, NaN, 300], waypoints: [], tz: 'Asia/Jerusalem', warnings: [],
      plan: { departUtc: 1, speedKmh: 4, ascentMPerH: 600, restMinPerHour: 0, breaks: [{ km: 1, min: 20 }, { km: 3, min: 10 }], nights: [{ km: 1, resume: '07:00' }] },
      forecast: { x: 1 }, flood: { y: 1 }, lastCheck: {}, prevCheck: {}, pois: {}, air: {}, airError: 'e' };
    const r = reverseTrip(trip);
    expect(r.lat).toEqual([31.03, 31.01, 31]);
    expect(r.ele[0]).toBe(300);
    expect(Number.isNaN(r.ele[1])).toBe(true);
    const total = 3.336; // כ-3.34 ק"מ
    expect(r.plan.breaks.map((b) => b.min)).toEqual([10, 20]);
    expect(r.plan.breaks[1].km).toBeCloseTo(total - 1, 1);
    expect(r.plan.nights[0].km).toBeCloseTo(total - 1, 1);
    expect(r.forecast).toBeNull();
    expect(r.flood).toBeNull();
    expect(r.pois).toBeNull();
    expect(r.id).toBe('a');
    expect(trip.lat[0]).toBe(31);
    expect(reverseTrip(r).lat).toEqual(trip.lat);
  });
});

import { cleanFolder, folderNames, groupByFolder } from '../src/folders';

describe('trip folders', () => {
  const trips: { id: number; folder?: string }[] = [{ id: 1, folder: 'נגב' }, { id: 2 }, { id: 3, folder: ' גליל ' }, { id: 4, folder: 'נגב' }, { id: 5, folder: '' }];
  it('groups by folder in alphabetical order with unfiled trips last, keeping order inside a group', () => {
    const g = groupByFolder(trips);
    expect(g.map((x) => x.folder)).toEqual(['גליל', 'נגב', '']);
    expect(g[1].items.map((t) => t.id)).toEqual([1, 4]);
    expect(g[2].items.map((t) => t.id)).toEqual([2, 5]);
    expect(folderNames(trips)).toEqual(['גליל', 'נגב']);
    expect(groupByFolder([{ id: 1 } as { id: number; folder?: string }])).toEqual([{ folder: '', items: [{ id: 1 }] }]);
  });
  it('cleans folder names', () => {
    expect(cleanFolder('  חו"ל \n 2027 ')).toBe('חו"ל 2027');
    expect(cleanFolder(null)).toBe('');
    expect(cleanFolder('x'.repeat(100))).toHaveLength(40);
  });
});

import { effortOf, effortSegments } from '../src/profile';

describe('effort colouring of the elevation profile', () => {
  it('classifies grades, with steep descents separate from steep climbs', () => {
    expect(effortOf(0).id).toBe('flat');
    expect(effortOf(-3).id).toBe('flat');
    expect(effortOf(7).id).toBe('up');
    expect(effortOf(14).id).toBe('hard');
    expect(effortOf(25).id).toBe('steep');
    expect(effortOf(-8).id).toBe('down');
    expect(effortOf(-30).id).toBe('steep-down');
  });
  it('splits a route into merged segments by windowed grade and ignores point-to-point noise', () => {
    const dist: number[] = [], ele: number[] = [];
    for (let m = 0; m <= 3000; m += 25) {
      dist.push(m);
      const base = m <= 1000 ? 100 : m <= 2000 ? 100 + (m - 1000) * 0.2 : 300 - (m - 2000) * 0.08;
      ele.push(base + (m % 50 === 0 ? 1 : -1)); // רעש של מטר
    }
    const segs = effortSegments(dist, ele);
    // חלון שחוצה גבול בין קטעים יכול לקבל דרגת ביניים קצרה; הרעש לבדו לא יוצר קטעים
    expect(segs.length).toBeLessThanOrEqual(6);
    expect(segs[0].id).toBe('flat');
    expect(segs[segs.length - 1].id).toBe('down');
    const longest = (id: string) => Math.max(0, ...segs.filter((x) => x.id === id).map((x) => x.toM - x.fromM));
    expect(longest('flat')).toBeGreaterThanOrEqual(850);
    expect(longest('steep')).toBeGreaterThanOrEqual(700);
    expect(longest('down')).toBeGreaterThanOrEqual(850);
    expect(segs[0].fromM).toBe(0);
    expect(segs[segs.length - 1].toM).toBe(3000);
    expect(effortSegments([0], [5])).toEqual([]);
    expect(effortSegments([0, 100, 200], [NaN, NaN, NaN]).map((s) => s.id)).toEqual(['flat']);
  });
});

import { areaAt, pointInGeometry } from '../src/areas';

describe('point in area', () => {
  const sq = (x: number, y: number, s: number) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]];
  const poly = { type: 'Polygon', coordinates: [sq(35, 31, 1), sq(35.4, 31.4, 0.2)] };
  it('handles polygons with holes and multipolygons', () => {
    expect(pointInGeometry(35.1, 31.1, poly)).toBe(true);
    expect(pointInGeometry(35.5, 31.5, poly)).toBe(false); // בתוך החור
    expect(pointInGeometry(36.5, 31.5, poly)).toBe(false);
    const multi = { type: 'MultiPolygon', coordinates: [[sq(34, 30, 0.1)], [sq(35, 31, 1)]] };
    expect(pointInGeometry(34.05, 30.05, multi)).toBe(true);
    expect(pointInGeometry(34.5, 30.5, multi)).toBe(false);
    expect(pointInGeometry(35, 31, { type: 'LineString', coordinates: [] })).toBe(false);
  });
  it('returns the area name, an empty string for unnamed areas, and null outside', () => {
    const fs = [{ geometry: poly, properties: { name: 'שטח 100' } }, { geometry: { type: 'Polygon', coordinates: [sq(34, 30, 0.1)] }, properties: {} }];
    expect(areaAt(31.1, 35.1, fs)).toBe('שטח 100');
    expect(areaAt(30.05, 34.05, fs)).toBe('');
    expect(areaAt(33, 33, fs)).toBeNull();
  });
});
