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
