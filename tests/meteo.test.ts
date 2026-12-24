import { describe, expect, it } from 'vitest';
import { discomfortIndex, interpolateToHeight, levelsAround, standardPressure, wetBulbStull, windChill, windDirName } from '../src/meteo';

describe('נוסחאות', () => {
  it('wind chill לפי טבלת Environment Canada', () => {
    expect(Math.round(windChill(-10, 20))).toBe(-18);
    expect(Math.round(windChill(-20, 30))).toBe(-33);
    expect(Math.round(windChill(0, 40))).toBe(-7);
    expect(Math.round(windChill(5, 10))).toBe(3);
  });
  it('מחוץ לתחום התקפות מוחזרת הטמפרטורה עצמה', () => {
    expect(windChill(15, 40)).toBe(15);
    expect(windChill(-5, 3)).toBe(-5);
  });
  it('טמפרטורה לחה (Stull): 20°C ו-50% נותנים כ-13.7°C', () => {
    expect(wetBulbStull(20, 50)).toBeCloseTo(13.7, 1);
    expect(wetBulbStull(30, 100)).toBeCloseTo(30, 0);
  });
  it('מדד אי-נוחות הוא ממוצע היבשה והלחה', () => {
    expect(discomfortIndex(34, 24)).toBe(29);
  });
  it('אטמוספירה תקנית: 5,642 מ\' הם כ-495 hPa', () => {
    expect(standardPressure(0)).toBeCloseTo(1013.25, 2);
    expect(standardPressure(5642)).toBeGreaterThan(490);
    expect(standardPressure(5642)).toBeLessThan(500);
    expect(standardPressure(8849)).toBeGreaterThan(305);
    expect(standardPressure(8849)).toBeLessThan(320);
  });
  it('כיווני רוח', () => {
    expect(windDirName(0)).toBe('צפון');
    expect(windDirName(350)).toBe('צפון');
    expect(windDirName(225)).toBe('דרום-מערב');
  });
});

describe('רמות לחץ לפסגה', () => {
  it('אלברוס (כ-495 hPa): שתי רמות מתחת לפסגה (600, 500) ושתיים מעליה (400, 300)', () => {
    expect(levelsAround(5642)).toEqual([600, 500, 400, 300]);
  });
  it('חרמון (2,236 מ\') ואוורסט', () => {
    expect(levelsAround(2236)).toEqual([925, 850, 700, 600]);
    expect(levelsAround(8849)).toEqual([500, 400, 300, 250]);
  });
  it('גובה פני הים ומתחתיו: ארבע הרמות הנמוכות', () => {
    expect(levelsAround(-400)).toEqual([1000, 925, 850, 700]);
  });
});

describe('אינטרפולציה לגובה הפסגה לפי geopotential height', () => {
  const levels = [600, 500, 400, 300];
  const values = [
    { gph: 4250, temp: -10, windSpeed: 40, windDir: 270 },
    { gph: 5600, temp: -20, windSpeed: 60, windDir: 280 },
    { gph: 7200, temp: -32, windSpeed: 90, windDir: 290 },
    { gph: 9200, temp: -46, windSpeed: 120, windDir: 290 },
  ];
  it('אלברוס 5,642 מ\': בין 500 ל-400 hPa, קרוב מאוד לערכי 500', () => {
    const r = interpolateToHeight(levels, values, 5642)!;
    expect(r.between).toEqual([500, 400]);
    expect(r.clamped).toBe(false);
    const f = (5642 - 5600) / 1600;
    expect(r.temp).toBeCloseTo(-20 + f * -12, 6);
    expect(r.windSpeed).toBeCloseTo(60 + f * 30, 6);
    expect(r.windDir).toBeGreaterThan(280);
    expect(r.windDir).toBeLessThan(281);
  });
  it('אמצע הדרך בין שתי רמות', () => {
    const r = interpolateToHeight(levels, values, 4925)!;
    expect(r.between).toEqual([600, 500]);
    expect(r.temp).toBeCloseTo(-15, 6);
    expect(r.windSpeed).toBeCloseTo(50, 6);
  });
  it('הרמות יכולות להגיע בכל סדר', () => {
    const r = interpolateToHeight([300, 600, 400, 500], [values[3], values[0], values[2], values[1]], 4925)!;
    expect(r.temp).toBeCloseTo(-15, 6);
  });
  it('כיוון רוח סביב הצפון: 350° ו-10° נותנים 0° ולא 180°', () => {
    const r = interpolateToHeight([600, 500], [
      { gph: 4000, temp: 0, windSpeed: 20, windDir: 350 },
      { gph: 5000, temp: -6, windSpeed: 20, windDir: 10 },
    ], 4500)!;
    const dir = r.windDir!;
    expect(Math.min(dir, 360 - dir)).toBeLessThan(0.001);
    expect(r.windSpeed).toBeCloseTo(20, 6);
  });
  it('ערך חסר ברמה אחת אינו מומצא', () => {
    const r = interpolateToHeight([600, 500], [
      { gph: 4000, temp: null, windSpeed: 20, windDir: null },
      { gph: 5000, temp: -6, windSpeed: 30, windDir: 10 },
    ], 4500)!;
    expect(r.temp).toBeNull();
    expect(r.windSpeed).toBe(25);
    expect(r.windDir).toBeNull();
  });
  it('פסגה מעט מחוץ לטווח: הרמה הקרובה, מסומן clamped', () => {
    const r = interpolateToHeight(levels, values, 9350)!;
    expect(r.clamped).toBe(true);
    expect(r.temp).toBe(-46);
  });
  it('פסגה רחוק מחוץ לטווח או בלי geopotential height: אין ערך', () => {
    expect(interpolateToHeight(levels, values, 9900)).toBeNull();
    expect(interpolateToHeight(levels, values, 1000)).toBeNull();
    expect(interpolateToHeight(levels, values.map((v) => ({ ...v, gph: null })), 5642)).toBeNull();
  });
});
