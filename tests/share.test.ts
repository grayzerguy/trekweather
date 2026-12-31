import { describe, expect, it } from 'vitest';
import { contactPlan, emergencyFor, shareText, sosText, smsHref, whatsappHref, windyUrl, type ShareInput } from '../src/share';
import { fmtDayTime, fmtTime } from '../src/tz';

const tz = 'Asia/Jerusalem';
const s: ShareInput = {
  name: 'נחל ערוגות', tz, departUtc: Date.UTC(2026, 11, 25, 4, 0), endUtc: Date.UTC(2026, 11, 25, 12, 30), lengthM: 16300, ascentM: 866,
  forecast: { summary: 'אזהרה: גשם בק"מ 12.', fetchedAt: Date.UTC(2026, 11, 24, 15, 0) }, flood: 'גשם במעלה האגן: עד 6 מ"מ.',
  start: [31.46012, 35.38954], end: [31.47, 35.36], fmtDayTime: (t) => fmtDayTime(t, tz), fmtTime: (t) => fmtTime(t, tz),
};

describe('שיתוף', () => {
  it('רק מה שנבחר נכנס לטקסט, ובלי מיקום כברירת מחדל', () => {
    const base = shareText(s, { forecast: false, flood: false, coords: false });
    expect(base).toContain('טיול: נחל ערוגות');
    expect(base).toContain('16.3 ק"מ, עלייה 866 מ\'');
    expect(base).toContain('06:00');
    expect(base).toContain('14:30');
    expect(base).not.toMatch(/31\.4|maps|תחזית|אגן/);
    const full = shareText(s, { forecast: true, flood: true, coords: true });
    expect(full).toContain('אזהרה: גשם בק"מ 12.');
    expect(full).toContain('גשם במעלה האגן');
    expect(full).toContain('31.46012, 35.38954');
    expect(shareText({ ...s, forecast: null }, { forecast: true, flood: false, coords: false })).toContain('תחזית: לא נבדקה.');
  });
  it('תוכנית לאיש קשר: שעת הזעקה = סיום + מרווח, ומספר לפי המדינה', () => {
    const p = contactPlan(s, 2, false, emergencyFor(tz));
    expect(p).toContain('אם לא יצרתי קשר עד יום ו׳ 25.12 16:30');
    expect(p).toContain('התקשר ל-100 (משטרה (גם חילוץ), ישראל)');
    expect(p).not.toContain('31.46');
    expect(contactPlan(s, 3, true, emergencyFor('Europe/Paris'))).toMatch(/17:30[\s\S]*התקשר ל-112[\s\S]*/);
  });
  it('מספרי חירום: מדינה מוכרת, אירופה, ולא מזוהה', () => {
    expect(emergencyFor('Asia/Hebron').numbers.map((x) => x.n)).toEqual(['100', '101', '102']);
    expect(emergencyFor('Europe/Zurich').numbers.map((x) => x.n)).toContain('1414');
    expect(emergencyFor('Europe/Rome').numbers[0].n).toBe('112');
    expect(emergencyFor('America/Denver').numbers[0].n).toBe('911');
    const u = emergencyFor('Asia/Bishkek');
    expect(u.known).toBe(false);
    expect(u.numbers[0].n).toBe('112');
    expect(emergencyFor(null).known).toBe(false);
    expect(emergencyFor('Asia/Jerusalem').verified).toBe(false);
  });
  it('קישורים והודעת חירום', () => {
    expect(windyUrl(43.35, 42.44)).toBe('https://www.windy.com/?43.350,42.440,10');
    expect(whatsappHref('א ב')).toBe('https://wa.me/?text=%D7%90%20%D7%91');
    expect(smsHref('x y')).toBe('sms:?&body=x%20y');
    expect(sosText(31.46012, 35.38954, 12.4, '14:05')).toBe('חירום. המיקום שלי: 31.46012, 35.38954 (דיוק ±12 מ\'), נכון ל-14:05. https://www.google.com/maps?q=31.46012,35.38954');
  });
});

import { driveLinks, startPointText } from '../src/share';

describe('navigation to the start point', () => {
  it('builds driving links for Waze, Google Maps and Apple Maps', () => {
    const l = driveLinks(31.461234567, 35.389);
    expect(l.waze).toBe('https://waze.com/ul?ll=31.46123,35.38900&navigate=yes');
    expect(l.google).toBe('https://www.google.com/maps/dir/?api=1&destination=31.46123,35.38900&travelmode=driving');
    expect(l.apple).toBe('https://maps.apple.com/?daddr=31.46123,35.38900&dirflg=d');
    expect(driveLinks(-33.9, -70.5).waze).toContain('ll=-33.90000,-70.50000');
  });
  it('writes a message for participants with the start point only, and the time only when asked', () => {
    const s = { name: 'נחל בדיקה', tz: 'Asia/Jerusalem', departUtc: Date.UTC(2026, 11, 26, 5, 0), endUtc: Date.UTC(2026, 11, 26, 11, 0), lengthM: 10000, ascentM: 300, forecast: null, flood: null,
      start: [31.5, 35.3], end: [31.6, 35.4], fmtDayTime: (t: number) => fmtDayTime(t, 'Asia/Jerusalem'), fmtTime: (t: number) => fmtTime(t, 'Asia/Jerusalem') } as ShareInput;
    const t = startPointText(s, true);
    expect(t).toContain('נחל בדיקה');
    expect(t).toContain('31.50000, 35.30000');
    expect(t).toContain('07:00');
    expect(t).toContain('waze.com');
    expect(t).not.toContain('31.6');
    expect(startPointText(s, false)).not.toContain('07:00');
  });
});

import { routeGpx, gpxFileName } from '../src/share';
import { parseGpx } from '../src/gpx';

describe('route export for watches', () => {
  it('writes a GPX track without timestamps that our own parser reads back', () => {
    const text = routeGpx('נחל <בדיקה> & עוד', [31.5, 31.51, 31.52], [35.3, 35.31, 35.32], [100, null, 140.26]);
    expect(text).toContain('<name>נחל &lt;בדיקה&gt; &amp; עוד</name>');
    expect(text).not.toContain('<time>');
    expect(text).toContain('<ele>140.3</ele>');
    const g = parseGpx(text, 'x');
    const pts = g.points;
    expect(g.hasTime).toBe(false);
    expect(g.source).toBe('trk');
    expect(pts).toHaveLength(3);
    expect(pts[2].lat).toBeCloseTo(31.52, 6);
    expect(pts[1].ele == null).toBe(true);
  });
  it('omits elevations when there are none', () => {
    expect(routeGpx('a', [1, 2], [3, 4], null)).not.toContain('<ele>');
  });
  it('מסלול מעגלי: נקודת הסיום מוזזת מעט מנקודת ההתחלה, ומסלול רגיל אינו משתנה', () => {
    const loop = parseGpx(routeGpx('לולאה', [31.5, 31.51, 31.5], [35.3, 35.31, 35.3], null), 'x').points;
    expect(loop[0].lat).toBe(31.5);
    expect(loop[2].lat).not.toBe(loop[0].lat);
    expect(Math.abs(loop[2].lat - 31.5)).toBeLessThan(0.00001);
    expect(loop[2].lon).toBe(35.3);
    const line = parseGpx(routeGpx('קו', [31.5, 31.51, 31.52], [35.3, 35.31, 35.32], null), 'x').points;
    expect(line.map((q) => q.lat)).toEqual([31.5, 31.51, 31.52]);
  });
  it('builds an ASCII file name', () => {
    expect(gpxFileName('Elbrus south 2026')).toBe('Elbrus-south-2026.gpx');
    expect(gpxFileName('נחל ערוגות')).toBe('trekweather-route.gpx');
    expect(gpxFileName('../x/y')).toBe('xy.gpx');
  });
});

import { GPX_WPT_MAX } from '../src/share';

describe('waypoints in the watch file', () => {
  it('writes waypoints before the track and our parser reads them back', () => {
    const text = routeGpx('r', [31.5, 31.51], [35.3, 35.31], [100, 120], [
      { lat: 31.5, lon: 35.3, ele: 100, name: 'התחלה', sym: 'Flag, Green' },
      { lat: 31.505, lon: 35.305, name: 'מעיין: עין <בדיקה>', desc: 'לא מאומת', sym: 'Drinking Water' },
    ]);
    expect(text.indexOf('<wpt')).toBeLessThan(text.indexOf('<trk>'));
    expect(text).toContain('<name>מעיין: עין &lt;בדיקה&gt;</name><desc>לא מאומת</desc><sym>Drinking Water</sym>');
    const g = parseGpx(text, 'x');
    expect(g.waypoints.map((w) => w.name)).toEqual(['התחלה', 'מעיין: עין <בדיקה>']);
    expect(g.waypoints[0].ele).toBe(100);
    expect(g.points).toHaveLength(2);
  });
  it('caps the number of waypoints', () => {
    const many = Array.from({ length: GPX_WPT_MAX + 30 }, (_, i) => ({ lat: 31 + i / 1000, lon: 35, name: 'p' + i }));
    expect((routeGpx('r', [31, 32], [35, 35], null, many).match(/<wpt /g) || []).length).toBe(GPX_WPT_MAX);
  });
});
