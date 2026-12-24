import { describe, expect, it } from 'vitest';
import { GpxError, parseGpx } from '../src/gpx';
import { tripFromGpx, derive } from '../src/route';
import { DEFAULT_SETTINGS } from '../src/settings';
import { line, makeGpx } from './helpers';

describe('קריאת GPX', () => {
  it('GPX תקין: track עם גבהים וזמנים', () => {
    const pts = line(101, 100, (i) => 200 + i * 3).map((p, i) => ({ ...p, time: new Date(Date.UTC(2026, 3, 1, 6, 0, i * 90)).toISOString() }));
    const g = parseGpx(makeGpx(pts, { name: 'נחל דוד' }));
    expect(g.name).toBe('נחל דוד');
    expect(g.points.length).toBe(101);
    expect(g.source).toBe('trk');
    expect(g.hasTime).toBe(true);
    expect(g.warnings).toEqual([]);
    const trip = tripFromGpx(g, DEFAULT_SETTINGS);
    expect(trip.tz).toBe('Asia/Jerusalem');
    const d = derive(trip, DEFAULT_SETTINGS);
    expect(d.totalM).toBeGreaterThan(9900);
    expect(d.totalM).toBeLessThan(10100);
    expect(d.ascent).toBeGreaterThan(280);
    expect(d.ascent).toBeLessThan(305);
    expect(d.descent).toBeLessThan(5);
  });
  it('כמה מקטעים מתחברים לרצף אחד עם הערה', () => {
    const g = parseGpx(makeGpx(line(90, 50, () => 100), { segments: 3 }));
    expect(g.points.length).toBe(90);
    expect(g.segmentStarts).toEqual([0, 30, 60]);
    expect(g.warnings.join(' ')).toContain('3 מקטעים');
  });
  it('route במקום track, ו-waypoints', () => {
    const wpts = '<wpt lat="31.6" lon="35.3"><ele>-380</ele><name>מעיין</name></wpt><wpt lat="999" lon="1"><name>שגוי</name></wpt>';
    const g = parseGpx(makeGpx(line(5, 500, () => null), { asRoute: true, wpts }));
    expect(g.source).toBe('rte');
    expect(g.points.length).toBe(5);
    expect(g.waypoints).toEqual([{ lat: 31.6, lon: 35.3, ele: -380, name: 'מעיין' }]);
  });
  it('בלי גבהים: נטען, מסומן, ואין עלייה מומצאת', () => {
    const g = parseGpx(makeGpx(line(50, 100, () => null)));
    expect(g.warnings.join(' ')).toContain('אין נתוני גובה');
    const trip = tripFromGpx(g, DEFAULT_SETTINGS);
    expect(trip.eleSource).toBe('none');
    const d = derive(trip, DEFAULT_SETTINGS);
    expect(d.hasEle).toBe(false);
    expect(d.ascent).toBe(0);
    expect(d.totalM).toBeGreaterThan(4800);
  });
  it('גבהים חלקיים מושלמים באינטרפולציה', () => {
    const g = parseGpx(makeGpx(line(11, 100, (i) => (i % 5 === 0 ? 100 + i * 10 : null))));
    const trip = tripFromGpx(g, DEFAULT_SETTINGS);
    expect(trip.eleSource).toBe('gpx-partial');
    expect(g.warnings.join(' ')).toContain('הושלם באינטרפולציה');
    expect(derive(trip, DEFAULT_SETTINGS).hasEle).toBe(true);
  });
  it('קובץ פגום (XML קטוע) נדחה עם הודעה ברורה', () => {
    const xml = makeGpx(line(20, 100, () => 5));
    expect(() => parseGpx(xml.slice(0, xml.length - 40))).toThrow(GpxError);
    expect(() => parseGpx('זה לא XML בכלל')).toThrow(GpxError);
    expect(() => parseGpx('')).toThrow(GpxError);
  });
  it('XML תקין שאינו GPX נדחה', () => {
    expect(() => parseGpx('<?xml version="1.0"?><kml><Document/></kml>')).toThrow(/אינו קובץ GPX/);
  });
  it('GPX בלי מסלול נדחה', () => {
    expect(() => parseGpx('<gpx><wpt lat="31" lon="35"/></gpx>')).toThrow(/לא נמצא בקובץ מסלול/);
  });
  it('DOCTYPE ו-ENTITY נדחים (XXE, מיליארד צחוקים)', () => {
    const evil = `<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><gpx><trk><name>&xxe;</name><trkseg><trkpt lat="1" lon="1"/><trkpt lat="2" lon="2"/></trkseg></trk></gpx>`;
    expect(() => parseGpx(evil)).toThrow(/DOCTYPE/);
  });
  it('קואורדינטות לא תקינות מושמטות ונספרות', () => {
    const xml = '<gpx><trk><trkseg><trkpt lat="31" lon="35"/><trkpt lat="abc" lon="35"/><trkpt lat="91" lon="35"/><trkpt lat="31.01" lon="35"/></trkseg></trk></gpx>';
    const g = parseGpx(xml);
    expect(g.points.length).toBe(2);
    expect(g.warnings.join(' ')).toContain('2 נקודות');
  });
  it('גובה בלתי סביר נחשב חסר', () => {
    const g = parseGpx('<gpx><trk><trkseg><trkpt lat="31" lon="35"><ele>99999</ele></trkpt><trkpt lat="31.01" lon="35"><ele>120</ele></trkpt></trkseg></trk></gpx>');
    expect(g.points[0].ele).toBeNull();
    expect(g.points[1].ele).toBe(120);
  });
  it('שם המסלול אינו מתפרש כ-HTML ואורכו מוגבל', () => {
    const g = parseGpx(`<gpx><trk><name>${'x'.repeat(500)}</name><trkseg><trkpt lat="1" lon="1"/><trkpt lat="1.1" lon="1"/></trkseg></trk></gpx>`);
    expect(g.name.length).toBe(80);
  });
  it('GPX גדול מאוד (150 אלף נקודות) נטען ומדולל בזמן סביר', () => {
    const n = 150000;
    const pts = Array.from({ length: n }, (_, i) => ({ lat: 43 + i * 2e-6, lon: 42.4 + Math.sin(i / 500) * 1e-3, ele: 2000 + Math.sin(i / 3000) * 800 }));
    const t0 = Date.now();
    const g = parseGpx(makeGpx(pts));
    const trip = tripFromGpx(g, DEFAULT_SETTINGS);
    const d = derive(trip, DEFAULT_SETTINGS);
    expect(g.points.length).toBe(n);
    expect(trip.lat.length).toBeLessThanOrEqual(8000);
    expect(trip.warnings.join(' ')).toContain('דולל');
    expect(d.samples.length).toBeLessThanOrEqual(63);
    expect(Date.now() - t0).toBeLessThan(20000);
  }, 30000);
  it('קובץ מעל מגבלת הגודל נדחה לפני הפענוח', () => {
    expect(() => parseGpx('x'.repeat(60_000_001))).toThrow(/גדול מדי/);
  });
});
