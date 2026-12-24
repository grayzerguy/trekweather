import { describe, expect, it } from 'vitest';
import { addFix, angleDiff, bearing, compassName, distM, OffRouteMonitor, recentSpeedKmh, remaining, smoothAngle, trackStats, trackToGpx, type GpsFix, type Track } from '../src/nav';
import { parseGpx } from '../src/gpx';

const track = (): Track => ({ id: 't', tripId: null, name: 'בדיקה <1> & "שם"', startedAt: Date.UTC(2026, 11, 24, 6), endedAt: null, lat: [], lon: [], ele: [], t: [] });
const T0 = Date.UTC(2026, 11, 24, 6);
// 0.0001° רוחב ≈ 11.1 מ'
const fix = (i: number, over: Partial<GpsFix> = {}): GpsFix => ({ lat: 31.5 + i * 0.0001, lon: 35.3, accuracyM: 6, ele: 100 + i, at: T0 + i * 10000, ...over });

describe('כיוונים', () => {
  it('כיוון בין נקודות', () => {
    expect(bearing(31, 35, 32, 35)).toBeCloseTo(0, 5);
    expect(bearing(31, 35, 31, 36)).toBeCloseTo(90, 0);
    expect(bearing(31, 35, 30, 35)).toBeCloseTo(180, 5);
    expect(bearing(31, 35, 31, 34)).toBeCloseTo(270, 0);
  });
  it('הפרש והחלקה סביב הצפון', () => {
    expect(angleDiff(10, 350)).toBe(20);
    expect(angleDiff(350, 10)).toBe(-20);
    expect(smoothAngle(null, 370)).toBe(10);
    expect(smoothAngle(350, 10, 0.5)).toBeCloseTo(0, 5);
    expect(smoothAngle(10, 350, 0.5)).toBeCloseTo(0, 5);
  });
  it('שמות כיוונים', () => {
    expect(compassName(0)).toBe('צפון');
    expect(compassName(359)).toBe('צפון');
    expect(compassName(92)).toBe('מזרח');
    expect(compassName(-90)).toBe('מערב');
    expect(compassName(225)).toBe('דרום-מערב');
  });
  it('מרחק', () => {
    expect(distM(31.5, 35.3, 31.5001, 35.3)).toBeCloseTo(11.12, 1);
  });
});

describe('ירידה מהמסלול', () => {
  it('מתריע רק אחרי כמה קריאות רצופות, וחוזר רק מתחת ל-60% מהסף', () => {
    const m = new OffRouteMonitor();
    expect(m.update(80, 8, 0)).toBeNull();
    expect(m.update(90, 8, 5000)).toBeNull();
    expect(m.update(95, 8, 10000)).toBe('left');
    expect(m.off).toBe(true);
    expect(m.update(45, 8, 15000)).toBeNull(); // עדיין מעל 30 מ'
    expect(m.update(20, 8, 20000)).toBe('returned');
    expect(m.off).toBe(false);
  });
  it('קריאה אחת חריגה אינה מפעילה התראה', () => {
    const m = new OffRouteMonitor();
    expect(m.update(200, 8, 0)).toBeNull();
    expect(m.update(5, 8, 5000)).toBeNull();
    expect(m.update(200, 8, 10000)).toBeNull();
    expect(m.update(200, 8, 15000)).toBeNull();
    expect(m.off).toBe(false);
  });
  it('דיוק גרוע: המרחק חייב לעלות על שני מרווחי דיוק, וקריאה גרועה מאוד מתעלמים ממנה', () => {
    const m = new OffRouteMonitor();
    for (let i = 0; i < 5; i++) expect(m.update(70, 40, i * 5000)).toBeNull(); // 70 < 2×40
    for (let i = 0; i < 5; i++) expect(m.update(500, 150, i * 5000)).toBeNull();
    expect(m.off).toBe(false);
  });
  it('התראה חוזרת כל שתי דקות כל עוד בחוץ', () => {
    const m = new OffRouteMonitor();
    m.update(100, 5, 0); m.update(100, 5, 1000);
    expect(m.update(100, 5, 2000)).toBe('left');
    expect(m.update(100, 5, 60000)).toBeNull();
    expect(m.update(100, 5, 122000)).toBe('still-off');
    expect(m.update(100, 5, 130000)).toBeNull();
  });
});

describe('הקלטת מסלול', () => {
  it('מסנן קריאות לא מדויקות, צעדים קטנים וזמן שאינו מתקדם', () => {
    const tr = track();
    expect(addFix(tr, fix(0))).toBe(true);
    expect(addFix(tr, fix(0.3))).toBe(false); // 3 מ'
    expect(addFix(tr, fix(1, { accuracyM: 80 }))).toBe(false);
    expect(addFix(tr, fix(1))).toBe(true);
    expect(addFix(tr, fix(3, { at: T0 }))).toBe(false);
    expect(addFix(tr, fix(2, { accuracyM: 30 }))).toBe(false); // 11 מ' < 18 מ'
    expect(addFix(tr, fix(3, { accuracyM: 30, ele: null }))).toBe(true);
    expect(tr.lat.length).toBe(3);
    expect(tr.ele[2]).toBeNull();
  });
  it('סטטיסטיקה: מרחק, זמן בתנועה ועלייה עם סף רעש', () => {
    const tr = track();
    for (let i = 0; i <= 100; i++) addFix(tr, fix(i, { ele: 100 + (i % 2) * 4 + i * 0.5 }));
    // הפסקה של 20 דקות ואז עוד נקודה
    addFix(tr, fix(101, { at: T0 + 1000000 + 1200000, ele: 151 }));
    const s = trackStats(tr);
    expect(s.points).toBe(102);
    expect(s.distanceM).toBeGreaterThan(1110);
    expect(s.distanceM).toBeLessThan(1135);
    expect(s.movingMs).toBe(1000000);
    expect(s.elapsedMs).toBe(1000000 + 1200000);
    expect(s.ascentM).toBeGreaterThanOrEqual(40);
    expect(s.ascentM).toBeLessThanOrEqual(55);
  });
  it('בלי נתוני גובה אין עלייה מומצאת', () => {
    const tr = track();
    for (let i = 0; i < 10; i++) addFix(tr, fix(i, { ele: null }));
    expect(trackStats(tr).ascentM).toBeNull();
    expect(trackStats(track()).distanceM).toBe(0);
  });
  it('ייצוא GPX נקרא חזרה על ידי קורא ה-GPX של האפליקציה, כולל שם עם תווים מיוחדים וזמנים', () => {
    const tr = track();
    for (let i = 0; i < 20; i++) addFix(tr, fix(i));
    const gpx = parseGpx(trackToGpx(tr), 'x');
    expect(gpx.name).toBe('בדיקה <1> & "שם"');
    expect(gpx.points.length).toBe(20);
    expect(gpx.points[19].lat).toBeCloseTo(31.5019, 5);
    expect(gpx.points[5].ele).toBeCloseTo(105, 5);
    expect(gpx.points[1].time).toBe(T0 + 10000);
    expect(gpx.hasTime).toBe(true);
  });
});

describe('מה נותר ומהירות', () => {
  const dist = [0, 1000, 2000, 3000];
  const ele = [100, 300, 200, 260];
  it('מרחק ועלייה שנותרו, כולל מאמצע מקטע', () => {
    expect(remaining(dist, ele, true, 0)).toEqual({ distM: 3000, ascentM: 260 });
    expect(remaining(dist, ele, true, 500)).toEqual({ distM: 2500, ascentM: 160 });
    expect(remaining(dist, ele, true, 1500)).toEqual({ distM: 1500, ascentM: 60 });
    expect(remaining(dist, ele, true, 3500)).toEqual({ distM: 0, ascentM: 0 });
    expect(remaining(dist, ele, false, 500).ascentM).toBeNull();
  });
  it('מהירות אחרונה: הליכה, עמידה במקום ומעט מדי נתונים', () => {
    const walk = Array.from({ length: 8 }, (_, i) => fix(i)); // 11.1 מ' כל 10 שניות = 4 קמ"ש
    expect(recentSpeedKmh(walk)).toBeCloseTo(4.0, 1);
    const still = Array.from({ length: 8 }, (_, i) => fix(0.05 * (i % 2), { at: T0 + i * 10000 }));
    expect(recentSpeedKmh(still)).toBe(0);
    expect(recentSpeedKmh([fix(0)])).toBeNull();
    expect(recentSpeedKmh([fix(0), fix(0.1, { at: T0 + 3000 })])).toBeNull();
  });
});
