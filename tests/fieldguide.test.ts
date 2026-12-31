import { describe, expect, it } from 'vitest';
import { AID_CARDS, litresText, waterPlan } from '../src/fieldguide';

describe('waterPlan (טבלאות משרד החינוך)', () => {
  it('עומס חום רגיל: ליטר לשעה לפי מדרגות הטבלה', () => {
    expect(waterPlan(0.5, 20, 26)).toMatchObject({ bandH: 1, heavy: false, litres: 1 });
    expect(waterPlan(3, 20, 26)).toMatchObject({ bandH: 4, litres: 4 });
    expect(waterPlan(6, 25.9, 26)).toMatchObject({ bandH: 6, litres: 6 });
    expect(waterPlan(9.2, 20, 26)).toMatchObject({ bandH: 10, litres: 10 });
  });
  it('עומס חום כבד: ליטר ורבע לשעה, כמו סך הטבלה ל-30 איש חלקי 30', () => {
    expect(waterPlan(1, 26, 26)).toMatchObject({ heavy: true, litres: 1.25 });
    expect(waterPlan(4, 28, 26)!.litres).toBe(150 / 30);
    expect(waterPlan(10, 30, 26)!.litres).toBe(375 / 30);
  });
  it('בלי תחזית לא בוחרים מצב חום', () => {
    const w = waterPlan(5, null, 26)!;
    expect(w.heavy).toBeNull(); expect(w.litres).toBeNull(); expect(w.normalL).toBe(6); expect(w.heavyL).toBe(7.5);
  });
  it('מעל 10 שעות לא ממציאים מעבר לטבלה', () => {
    expect(waterPlan(14, 20, 26)).toMatchObject({ bandH: null, beyondTable: true, litres: 10 });
  });
  it('קלט לא תקין', () => { expect(waterPlan(0, 20, 26)).toBeNull(); expect(waterPlan(NaN, 20, 26)).toBeNull(); });
  it('ניסוח ליטרים', () => { expect(litresText(4)).toBe('4 ליטר'); expect(litresText(1.25)).toBe('1.25 ליטר'); expect(litresText(7.5)).toBe('7.5 ליטר'); });
});

describe('כרטיסי חירום', () => {
  it('לכל כרטיס מקור עם קישור ומספר חירום', () => {
    expect(AID_CARDS).toHaveLength(5);
    for (const c of AID_CARDS) { expect(c.source.url).toMatch(/^https:\/\//); expect(c.call.n).toMatch(/^\d{3}$/); }
  });
  it('כרטיס בלי מקור שנקרא אינו מכיל הנחיות', () => {
    for (const c of AID_CARDS.filter((x) => x.source.name === 'מגן דוד אדום')) { expect(c.quotes).toHaveLength(0); expect(c.note).toContain('אין כאן הנחיות'); }
  });
  it('ציטוטים קצרים בלבד', () => { for (const c of AID_CARDS) for (const q of c.quotes) expect(q.length).toBeLessThan(160); });
});
