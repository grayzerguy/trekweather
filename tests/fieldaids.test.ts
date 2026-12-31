import { describe, expect, it } from 'vitest';
import { hm, homeGuide, lightLeft, lightLevel, turnText, validHome } from '../src/fieldaids';

describe('חזרה לנקודת ההתחלה', () => {
  const home = { lat: 31.47, lon: 35.39 };
  it('מרחק וכיוון בקו ישר', () => {
    const g = homeGuide(31.46, 35.39, home, null);
    expect(g.distM).toBeGreaterThan(1090); expect(g.distM).toBeLessThan(1130);
    expect(Math.round(g.bearing) % 360).toBe(0);
    expect(g.compass).toBe('צפון');
    expect(g.turn).toBeNull();
  });
  it('סטייה ביחס לכיוון ההליכה', () => {
    expect(homeGuide(31.46, 35.39, home, 0).turn).toBeCloseTo(0, 0);
    expect(homeGuide(31.46, 35.39, home, 90).turn).toBeCloseTo(-90, 0);
    expect(homeGuide(31.46, 35.39, home, 270).turn).toBeCloseTo(90, 0);
    expect(turnText(-90)).toBe('שמאלה'); expect(turnText(40)).toBe('מעט ימינה');
    expect(turnText(5)).toBe('ישר קדימה'); expect(turnText(170)).toBe('מאחוריך'); expect(turnText(null)).toBe('');
  });
  it('הגעה: פחות מ-30 מ׳, בלי הוראת פנייה כשממש קרוב', () => {
    const g = homeGuide(31.4701, 35.39, home, 90);
    expect(g.arrived).toBe(true); expect(g.turn).toBeNull();
  });
  it('נקודה שמורה פגומה נדחית', () => {
    expect(validHome({ lat: 31, lon: 35, name: 'רכב', at: 1 })).not.toBeNull();
    expect(validHome({ lat: 131, lon: 35, name: 'x', at: 1 })).toBeNull();
    expect(validHome(null)).toBeNull(); expect(validHome({ lat: 31 })).toBeNull();
  });
});

describe('כמה אור נשאר', () => {
  // עין גדי, 31.12.2026. שקיעה בסביבות 16:45 שעון ישראל (14:45 UTC)
  const at = (h: number, m = 0) => Date.UTC(2026, 11, 31, h, m);
  it('בצהריים: יום, כמה שעות עד החושך', () => {
    const l = lightLeft(31.46, 35.39, at(10));
    expect(l.state).toBe('day');
    expect(l.minToSunset!).toBeGreaterThan(260); expect(l.minToSunset!).toBeLessThan(300);
    expect(l.minToDark!).toBeGreaterThan(l.minToSunset!);
    expect(l.minToDark! - l.minToSunset!).toBeLessThan(40);
  });
  it('אחרי השקיעה: דמדומים, ואז לילה עד עלות השחר', () => {
    expect(lightLeft(31.46, 35.39, at(15)).state).toBe('dusk');
    expect(lightLeft(31.46, 35.39, at(18)).state).toBe('night');
    expect(lightLeft(31.46, 35.39, at(1)).state).toBe('night');
    expect(lightLeft(31.46, 35.39, at(18)).minToDark).toBe(0);
  });
  it('קיץ בצפון הרחוק: אין שקיעה, ולא מומצא זמן', () => {
    const l = lightLeft(78.2, 15.6, Date.UTC(2026, 5, 21, 12));
    expect(l.minToDark).toBeNull();
    expect(lightLevel(l, 600)).toBe(0);
  });
  it('דחיפות מול זמן ההליכה שנותר', () => {
    const l = lightLeft(31.46, 35.39, at(13)); // כשעתיים ורבע עד החושך
    expect(lightLevel(l, 60)).toBe(0);
    expect(lightLevel(l, l.minToDark! - 10)).toBe(1);
    expect(lightLevel(l, l.minToDark! + 20)).toBe(2);
  });
  it('דחיפות בלי מסלול: לפי הזמן עד החושך', () => {
    expect(lightLevel(lightLeft(31.46, 35.39, at(10)), null)).toBe(0);
    expect(lightLevel({ state: 'day', sunset: 0, dark: 0, minToDark: 50, minToSunset: 25 }, null)).toBe(1);
    expect(lightLevel({ state: 'dusk', sunset: 0, dark: 0, minToDark: 20, minToSunset: 0 }, null)).toBe(2);
    expect(lightLevel(lightLeft(31.46, 35.39, at(18)), null)).toBe(2);
  });
  it('תצוגת שעות ודקות', () => { expect(hm(95)).toBe('1:35'); expect(hm(5)).toBe('0:05'); });
});
