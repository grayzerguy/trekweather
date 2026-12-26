import { describe, expect, it } from 'vitest';
import { fetchGraph } from '../src/router';
import { overpassPost } from '../src/trails';
import { distM, graphFromOverpass, routingBbox, routingQuery, RouterError, wayCost, type Bbox } from '../src/router';

// רשת קטנה ליד עין גדי. 0.001 מעלות רוחב = 111 מ'.
const P = (id: number, lat: number, lon: number) => ({ id, lat, lon });
const N = { a: P(1, 31.460, 35.380), b: P(2, 31.460, 35.385), c: P(3, 31.460, 35.390), d: P(4, 31.465, 35.385), e: P(5, 31.465, 35.390), f: P(6, 31.470, 35.400), g: P(7, 31.471, 35.400) };
const way = (tags: Record<string, string>, ...pts: { id: number; lat: number; lon: number }[]) => ({ type: 'way', tags, nodes: pts.map((p) => p.id), geometry: pts.map((p) => ({ lat: p.lat, lon: p.lon })) });
const BOX: Bbox = [31.45, 35.37, 31.48, 35.41];
const json = { elements: [
  way({ highway: 'primary' }, N.a, N.b, N.c),          // כביש ישיר a-b-c
  way({ highway: 'path' }, N.a, N.d),                   // שביל עוקף: a-d-e-c
  way({ highway: 'path' }, N.d, N.e, N.c),
  way({ highway: 'path' }, N.b, N.d),
  way({ highway: 'motorway' }, N.c, N.f),               // לא להולכי רגל
  way({ highway: 'track' }, N.f, N.g),                  // מנותק מהשאר
  { type: 'node', id: 99, lat: 31.46, lon: 35.38 },
] };

describe('ניתוב לאורך שבילים', () => {
  const g = graphFromOverpass(json, BOX);
  it('סוגי דרכים', () => {
    expect(wayCost({ highway: 'path' })).toBe(1);
    expect(wayCost({ highway: 'primary' })).toBe(4);
    expect(wayCost({ highway: 'motorway' })).toBeNull();
    expect(wayCost({ highway: 'track', access: 'private' })).toBeNull();
    expect(wayCost({ highway: 'service', access: 'no', foot: 'yes' })).toBe(1);
    expect(wayCost({ building: 'yes' })).toBeNull();
  });
  it('הצמדה לנקודה הקרובה על מקטע, ולא רק לצומת', () => {
    const s = g.snap(31.4603, 35.3825)!; // 33 מ' צפונית לאמצע a-b
    expect(Math.abs(s.offM - 33)).toBeLessThan(3);
    expect(Math.abs(s.lat - 31.460)).toBeLessThan(1e-5);
    expect(Math.abs(s.lon - 35.3825)).toBeLessThan(1e-5);
    expect(g.snap(31.455, 35.375)).toBeNull(); // רחוק מכל דרך
  });
  it('מעדיף שביל על פני כביש ראשי גם כשהשביל ארוך יותר', () => {
    const r = g.route(g.snap(N.a.lat, N.a.lon)!, g.snap(N.c.lat, N.c.lon)!)!;
    const direct = distM(N.a.lat, N.a.lon, N.c.lat, N.c.lon);
    expect(r.lengthM).toBeGreaterThan(direct * 1.2);
    expect(r.coords.some(([lon, lat]) => lat === N.d.lat && lon === N.d.lon)).toBe(true);
  });
  it('מתחיל ומסתיים באמצע מקטעים, והאורך נכון', () => {
    const from = g.snap(31.4625, 35.3825)!; // אמצע a-d
    const to = g.snap(31.465, 35.3875)!; // אמצע d-e
    const r = g.route(from, to)!;
    const expected = distM(from.lat, from.lon, N.d.lat, N.d.lon) + distM(N.d.lat, N.d.lon, to.lat, to.lon);
    expect(Math.abs(r.lengthM - expected)).toBeLessThan(1);
    expect(r.coords[0]).toEqual([from.lon, from.lat]);
    expect(r.coords[r.coords.length - 1]).toEqual([to.lon, to.lat]);
  });
  it('שתי נקודות על אותו מקטע', () => {
    const r = g.route(g.snap(31.461, 35.381)!, g.snap(31.464, 35.384)!)!;
    expect(r.coords.length).toBe(2);
  });
  it('אין חיבור: null ולא קו מומצא', () => {
    expect(g.route(g.snap(N.a.lat, N.a.lon)!, g.snap(N.g.lat, N.g.lon)!)).toBeNull();
  });
  it('תשובה לא תקינה היא תקלה', () => {
    expect(() => graphFromOverpass({ remark: 'x' }, BOX)).toThrow(RouterError);
  });
  it('מלבן הבקשה: שוליים, ותקרת שטח', () => {
    const b = routingBbox([{ lat: 31.46, lon: 35.38 }, { lat: 31.47, lon: 35.40 }])!;
    expect(b[0]).toBeLessThan(31.46 - 0.012);
    expect(routingQuery(b)).toMatch(/^\[out:json\]\[timeout:25\];way\[highway~"[^"]+"\]\(31\.\d+,35\.\d+,31\.\d+,35\.\d+\);out geom qt;$/);
    expect(routingBbox([{ lat: 31, lon: 35 }, { lat: 32, lon: 35.5 }])).toBeNull();
  });
  it('תקלה זמנית (502): ניסיון נוסף אחד, ואם גם הוא נכשל - תקלה ברורה', async () => {
    let calls = 0;
    const flaky = (async () => (++calls === 1 ? new Response('bad gateway', { status: 502 }) : new Response(JSON.stringify(json), { status: 200 }))) as typeof fetch;
    const res = await overpassPost('q', flaky, 1);
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
    calls = 0;
    const down = (async () => { calls++; return new Response('x', { status: 502 }); }) as typeof fetch;
    const realTimeout = globalThis.setTimeout;
    (globalThis as any).setTimeout = (fn: () => void) => realTimeout(fn, 0);
    try { await expect(fetchGraph(BOX, down)).rejects.toThrow(/עמוס או לא עונה/); } finally { globalThis.setTimeout = realTimeout; }
    expect(calls).toBe(2);
  });
});

import { routingQuery as rq, wayCost as wc, graphFromOverpass as gfo } from '../src/router';

describe('measuring along major roads', () => {
  it('keeps trunk roads and motorways out of walking routes but allows them for measuring', () => {
    expect(wc({ highway: 'trunk' })).toBeNull();
    expect(wc({ highway: 'motorway' })).toBeNull();
    expect(wc({ highway: 'trunk' }, true)).toBe(4);
    expect(wc({ highway: 'motorway_link', foot: 'no' }, true)).toBe(4);
    expect(wc({ highway: 'primary', foot: 'no' })).toBeNull();
    expect(wc({ highway: 'primary', foot: 'no' }, true)).toBe(4);
    expect(wc({ highway: 'track', access: 'private' }, true)).toBeNull();
  });
  it('asks Overpass for the right road classes per mode', () => {
    const b: [number, number, number, number] = [32, 35, 32.1, 35.1];
    expect(rq(b)).not.toContain('trunk');
    expect(rq(b, 'all')).toContain('trunk|trunk_link|motorway'); expect(rq(b, 'all')).toContain('path|');
    expect(rq(b, 'roads')).toContain('motorway'); expect(rq(b, 'roads')).not.toContain('path');
  });
  it('routes along a trunk road only when major roads are allowed', () => {
    const json = { elements: [{ type: 'way', id: 1, tags: { highway: 'trunk' }, nodes: [1, 2], geometry: [{ lat: 32.0, lon: 35.0 }, { lat: 32.01, lon: 35.0 }] }] };
    const b: [number, number, number, number] = [31.9, 34.9, 32.1, 35.1];
    expect(gfo(json, b).snap(32.005, 35.0, 150)).toBeNull();
    const g = gfo(json, b, true); const a = g.snap(32.001, 35.0, 150)!, z = g.snap(32.009, 35.0, 150)!;
    const r = g.route(a, z)!;
    expect(r.lengthM).toBeGreaterThan(850); expect(r.lengthM).toBeLessThan(930);
  });
});
