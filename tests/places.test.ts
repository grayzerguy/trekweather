import { describe, expect, it } from 'vitest';
import { norm, parseCoords, parsePlaces, searchPlaces } from '../src/places';
// @ts-expect-error סקריפט בנייה בלי טיפוסים
import { build, kindOf, pointOf } from '../mapbuild/places.mjs';

const feats = [
  { properties: { place: 'village', name: 'Merom Golan', 'name:he': 'מרום גולן' }, geometry: { type: 'Point', coordinates: [35.775, 33.133] } },
  { properties: { natural: 'peak', name: 'הר בנטל', 'name:en': 'Mount Bental' }, geometry: { type: 'Point', coordinates: [35.785, 33.127] } },
  { properties: { natural: 'peak', name: 'הר אביטל' }, geometry: { type: 'Point', coordinates: [35.79, 33.105] } },
  { properties: { waterway: 'wadi', name: 'נחל ערוגות' }, geometry: { type: 'LineString', coordinates: [[35.3, 31.45], [35.35, 31.46], [35.39, 31.46]] } },
  { properties: { waterway: 'wadi', name: 'נחל ערוגות' }, geometry: { type: 'LineString', coordinates: [[35.34, 31.455], [35.36, 31.46], [35.37, 31.46]] } },
  { properties: { leisure: 'nature_reserve', name: 'שמורת טבע עין גדי' }, geometry: { type: 'Polygon', coordinates: [[[35.36, 31.44], [35.4, 31.44], [35.4, 31.48], [35.36, 31.48], [35.36, 31.44]]] } },
  { properties: { place: 'city', name: 'ירושלים' }, geometry: { type: 'Point', coordinates: [35.21, 31.77] } },
  { properties: { shop: 'bakery', name: 'מאפייה' }, geometry: { type: 'Point', coordinates: [35, 32] } },
  { properties: { natural: 'peak' }, geometry: { type: 'Point', coordinates: [35, 32] } },
  { properties: { natural: 'spring', name: 'עין בנטל' }, geometry: { type: 'Point', coordinates: [35.2, 31.0] } },
];

describe('places index build', () => {
  it('classifies, drops unnamed and unrelated features, and merges split streams', () => {
    const data = build(feats);
    const names = data.items.map((r: any[]) => r[0]);
    expect(names).not.toContain('מאפייה');
    expect(names.filter((n: string) => n === 'נחל ערוגות')).toHaveLength(1);
    expect(data.items).toHaveLength(7);
    expect(kindOf({ boundary: 'national_park' })).toBe('reserve');
    expect(kindOf({ amenity: 'cafe' })).toBeNull();
    expect(pointOf(feats[5].geometry)[0]).toBeCloseTo(35.38, 6);
  });
});

describe('place search', () => {
  const idx = parsePlaces(build(feats));
  it('normalizes Hebrew: niqqud, final letters, quotes and hyphens', () => {
    expect(norm('מָרוֹם־גּוֹלָן')).toBe('מרומ גולנ');
    expect(norm('צה"ל')).toBe('צהל');
    expect(norm('  Mount  Bental ')).toBe('mount bental');
  });
  it('finds by prefix, by a later word and by the English name', () => {
    expect(searchPlaces(idx, 'מרום', null)[0].place.name).toBe('מרום גולן');
    expect(searchPlaces(idx, 'ערוגות', null)[0].place.name).toBe('נחל ערוגות');
    expect(searchPlaces(idx, 'bental', null)[0].place.name).toBe('הר בנטל');
    expect(searchPlaces(idx, 'merom gol', null)[0].place.name).toBe('מרום גולן');
  });
  it('ranks a name that starts with the query above one that only contains it, and nearer first within a kind', () => {
    const hits = searchPlaces(idx, 'הר', { lat: 33.1, lon: 35.79 });
    expect(hits.map((x) => x.place.name).slice(0, 2)).toEqual(['הר אביטל', 'הר בנטל']);
    const b = searchPlaces(idx, 'בנטל', { lat: 33.13, lon: 35.78 });
    expect(b.map((x) => x.place.name)).toEqual(['הר בנטל', 'עין בנטל']);
    expect(b[0].km).toBeLessThan(2);
  });
  it('returns nothing for a one-letter query or no match, and never throws on junk', () => {
    expect(searchPlaces(idx, 'ה', null)).toEqual([]);
    expect(searchPlaces(idx, 'קקקקק', null)).toEqual([]);
    expect(() => parsePlaces({ format: 'x' })).toThrow();
    expect(parsePlaces({ format: 'trekweather-places-1', kinds: ['peak'], items: [['א', 0, 9e9, 0], [5], ['ב', 3, 1, 1]] }).items).toHaveLength(0);
  });
  it('parses typed coordinates', () => {
    expect(parseCoords('31.4612, 35.3921')).toEqual({ lat: 31.4612, lon: 35.3921 });
    expect(parseCoords('31.46 35.39')).toEqual({ lat: 31.46, lon: 35.39 });
    expect(parseCoords('מרום גולן')).toBeNull();
    expect(parseCoords('131, 35')).toBeNull();
  });
});

import { placesGeoJson, parsePlaces as pp } from '../src/places';
// @ts-expect-error קובץ בנייה ב-JavaScript בלי הצהרות טיפוסים
import { kindOf as ko } from '../mapbuild/places.mjs';
describe('places on the map', () => {
  it('draws sites, water points and localities, and leaves out kinds the map tiles already show', () => {
    const idx = pp({ format: 'trekweather-places-1', kinds: ['site', 'peak', 'water', 'locality'], items: [['הסדקים הדרומיים', 0, 3072477, 3491309], ['הר גמל', 1, 3061000, 3480000], ['מאגורה', 2, 3070000, 3490000], ['מקום', 3, 3071000, 3491000]] });
    const g = placesGeoJson(idx);
    expect(g.features.map((f) => f.properties.name)).toEqual(['הסדקים הדרומיים', 'מאגורה', 'מקום']);
    expect(g.features[0].geometry.coordinates).toEqual([34.91309, 30.72477]);
  });
  it('indexes cisterns and wells as water points and named landforms as sites', () => {
    expect(ko({ man_made: 'cistern' })).toBe('water');
    expect(ko({ man_made: 'water_well' })).toBe('water');
    expect(ko({ natural: 'arch' })).toBe('site');
    expect(ko({ natural: 'cliff' })).toBe('site');
    expect(ko({ natural: 'peak' })).toBe('peak');
  });
});
