import { describe, expect, it } from 'vitest';
import { parsePois, poiQuery, routeLine, PoiError } from '../src/poi';
import { eaqiBand, summarizeAir } from '../src/airq';
import { cumulativeDistance } from '../src/geo';

// מסלול של 10 ק"מ צפונה
const lat = Array.from({ length: 101 }, (_, i) => 31.5 + (i * 100) / 111195), lon = lat.map(() => 35.3);
const dist = cumulativeDistance(lat, lon);
const east = (m: number) => 35.3 + m / (111195 * Math.cos((31.5 * Math.PI) / 180));
const atKm = (km: number) => 31.5 + (km * 1000) / 111195;

describe('נקודות לאורך המסלול', () => {
  it('השאילתה מדוללת ומכילה את סוגי הנקודות', () => {
    const line = routeLine(lat, lon, dist);
    expect(line.split(',').length / 2).toBeLessThanOrEqual(81);
    const q = poiQuery(line);
    expect(q).toMatch(/drinking_water/);
    expect(q).toMatch(/natural=spring/);
    expect(q).toMatch(/highway~/);
  });
  it('מיקום לאורך המסלול, מרחק ממנו, הערות, וכביש אחד לכל ק"מ', () => {
    const json = { elements: [
      { type: 'node', lat: atKm(6), lon: east(120), tags: { natural: 'spring', name: 'עין בדיקה', seasonal: 'yes' } },
      { type: 'node', lat: atKm(2), lon: east(-40), tags: { amenity: 'drinking_water' } },
      { type: 'way', center: { lat: atKm(8), lon: east(200) }, tags: { tourism: 'camp_site', 'name:he': 'חניון לילה' } },
      { type: 'node', lat: atKm(4), lon: east(5000), tags: { amenity: 'shelter' } }, // רחוק מדי
      { type: 'node', lat: atKm(4), lon: east(10), tags: { shop: 'kiosk' } }, // לא רלוונטי
      { type: 'way', tags: { highway: 'secondary', ref: '90' }, geometry: [{ lat: atKm(9.0), lon: east(900) }, { lat: atKm(9.2), lon: east(150) }] },
      { type: 'way', tags: { highway: 'secondary', ref: '90' }, geometry: [{ lat: atKm(9.4), lon: east(60) }, { lat: atKm(9.6), lon: east(400) }] },
    ] };
    const r = parsePois(json, lat, lon, dist, 1);
    expect(r.items.map((p) => p.kind)).toEqual(['water', 'spring', 'camp', 'road']);
    const spring = r.items[1];
    expect(Math.abs(spring.alongM - 6000)).toBeLessThan(60);
    expect(Math.abs(spring.offM - 120)).toBeLessThan(10);
    expect(spring.note).toBe('לא ידוע אם ראוי לשתייה, עונתי');
    expect(r.items[2].name).toBe('חניון לילה');
    const road = r.items[3];
    expect(Math.abs(road.alongM - 9400)).toBeLessThan(60); // נשאר המקטע הקרוב יותר
    expect(road.note).toBe('כביש 90');
  });
  it('תשובה לא תקינה היא תקלה, ותשובה ריקה היא רשימה ריקה', () => {
    expect(() => parsePois({ remark: 'x' }, lat, lon, dist, 1)).toThrow(PoiError);
    expect(parsePois({ elements: [] }, lat, lon, dist, 1).items).toEqual([]);
  });
});

describe('איכות אוויר', () => {
  const t0 = Date.UTC(2026, 11, 26, 6);
  const time = Array.from({ length: 24 }, (_, i) => Date.UTC(2026, 11, 26) / 1000 + i * 3600);
  it('השיא בשעות הטיול בלבד, מכל הנקודות', () => {
    const a = { hourly: { time, european_aqi: time.map((_, i) => (i === 3 ? 150 : i === 9 ? 85 : 30)), pm10: time.map((_, i) => (i === 9 ? 180 : 40)), pm2_5: time.map(() => 12), dust: time.map((_, i) => (i === 9 ? 160 : 5)) } };
    const b = { hourly: { time, european_aqi: time.map(() => 25), pm10: time.map(() => 30), pm2_5: time.map(() => 10), dust: time.map(() => 2) } };
    const r = summarizeAir([a, b], t0, t0 + 6 * 3600000, 1);
    expect(r).toMatchObject({ eaqi: 85, pm10: 180, dust: 160, coverage: 1 });
    expect(r.peakAt).toBe(time[9] * 1000);
    expect(eaqiBand(r.eaqi!)).toEqual({ name: 'גרוע מאוד', level: 2 });
  });
  it('בלי נתונים: null ולא "אוויר נקי"', () => {
    const r = summarizeAir([{ hourly: { time, european_aqi: time.map(() => null) } }], t0, t0 + 3600000, 1);
    expect(r.eaqi).toBeNull();
    expect(r.coverage).toBe(0);
    expect(eaqiBand(10).level).toBe(0);
    expect(eaqiBand(120).level).toBe(3);
  });
});

import { hardNote } from '../src/poi';

describe('קטעי שביל קשים', () => {
  it('מזהה דירוג T3 ומעלה, שביל לא ברור וויה פראטה, ומתעלם משביל רגיל', () => {
    expect(hardNote({ highway: 'path', sac_scale: 'mountain_hiking' })).toBeNull();
    expect(hardNote({ highway: 'path' })).toBeNull();
    expect(hardNote({ highway: 'path', sac_scale: 'alpine_hiking' })).toMatch(/T4/);
    expect(hardNote({ highway: 'path', trail_visibility: 'horrible' })).toMatch(/כמעט לא נראה/);
    expect(hardNote({ highway: 'via_ferrata' })).toMatch(/ויה פראטה/);
    expect(poiQuery('31,35,31.1,35')).toMatch(/sac_scale/);
  });
  it('מציג קטע קשה שעל המסלול בתחילתו, לא קטע רחוק, ומאחד מקטעים רצופים', () => {
    const way = (id: number, fromKm: number, toKm: number, offM: number, tags: Record<string, string>) => ({ type: 'way', id, tags: { highway: 'path', ...tags },
      geometry: [{ lat: atKm(fromKm), lon: east(offM) }, { lat: atKm((fromKm + toKm) / 2), lon: east(offM) }, { lat: atKm(toKm), lon: east(offM) }] });
    const r = parsePois({ elements: [
      way(1, 3, 3.6, 5, { sac_scale: 'demanding_mountain_hiking' }),
      way(2, 3.6, 4.2, 5, { sac_scale: 'demanding_mountain_hiking' }), // המשך של אותו קטע
      way(3, 6, 6.5, 300, { sac_scale: 'alpine_hiking' }), // שביל אחר, 300 מ' מהמסלול
      way(4, 8, 8.4, 10, { trail_visibility: 'bad' }),
      way(5, 9, 9.2, 5, { sac_scale: 'hiking' }), // לא קשה: בלי שום תג אחר זה "כביש"? לא, path אינו נקודת מילוט
    ] }, lat, lon, dist, 1);
    const hard = r.items.filter((p) => p.kind === 'hard');
    expect(hard.map((p) => Math.round(p.alongM / 100) / 10)).toEqual([3, 8]);
    expect(hard[0].note).toMatch(/T3/);
    expect(hard[1].note).toMatch(/לא ברור/);
  });
});
