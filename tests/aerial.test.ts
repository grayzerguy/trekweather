import { describe, expect, it } from 'vitest';
import { govmapAerialUrl } from '../src/aerial';

describe('קישור לתצלום אוויר ב-GovMap', () => {
  it('בונה קישור לפי התיעוד: קו אורך לפני קו רוחב, רקע תצלום אוויר', () => {
    expect(govmapAerialUrl(31.46, 35.39, 15)).toBe('https://www.govmap.gov.il/?c=35.39000,31.46000&z=7&b=1&mk=1');
  });
  it('רמת הפירוט נשארת בין 6 ל-10, כדי לא לפתוח את כל הארץ', () => {
    expect(govmapAerialUrl(31.46, 35.39, 3)).toContain('&z=6&');
    expect(govmapAerialUrl(31.46, 35.39, 22)).toContain('&z=10&');
  });
  it('מחוץ לישראל אין קישור', () => {
    expect(govmapAerialUrl(43.35, 42.44, 12)).toBeNull();
    expect(govmapAerialUrl(NaN, 35, 12)).toBeNull();
  });
});
