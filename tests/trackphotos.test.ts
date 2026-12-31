import { describe, expect, it } from 'vitest';
import { photoAlongM, shouldOfferFinish, validTrackPhotos } from '../src/trackphotos';

describe('תמונות בהקלטה', () => {
  it('רשימה פגומה מסוננת וממוינת לפי שעה', () => {
    const list = validTrackPhotos([{ id: 'b', lat: 31, lon: 35, t: 200 }, null, { id: 'x', lat: 'a', lon: 35, t: 1 }, { id: 'a', lat: 31, lon: 35, t: 100 }]);
    expect(list.map((p) => p.id)).toEqual(['a', 'b']);
    expect(validTrackPhotos('x')).toEqual([]);
  });
  it('המרחק לאורך ההקלטה נקבע לפי שעת הצילום', () => {
    // שלוש נקודות על קו רוחב אחד, כ-95 מ' בין כל שתיים
    const track = { lat: [31, 31, 31], lon: [35, 35.001, 35.002], t: [0, 60000, 120000] };
    expect(photoAlongM(track, 0)).toBe(0);
    expect(photoAlongM(track, 60000)).toBeGreaterThan(90);
    expect(photoAlongM(track, 60000)).toBeLessThan(100);
    expect(photoAlongM(track, 999999)).toBeGreaterThan(185);
  });
});

describe('הצעה לסיים הקלטה בסוף המסלול', () => {
  it('מוצעת קרוב לסוף, אחרי שהוקלט חצי מהמסלול', () => {
    expect(shouldOfferFinish(8000, 7980, 10, 15, 7900)).toBe(true);
  });
  it('לא מוצעת בתחילת מסלול מעגלי', () => {
    expect(shouldOfferFinish(8000, 7990, 5, 10, 30)).toBe(false);
  });
  it('לא מוצעת רחוק מהסוף, רחוק מהמסלול או בדיוק נמוך', () => {
    expect(shouldOfferFinish(8000, 6000, 5, 10, 6000)).toBe(false);
    expect(shouldOfferFinish(8000, 7990, 120, 10, 7900)).toBe(false);
    expect(shouldOfferFinish(8000, 7990, 5, 90, 7900)).toBe(false);
  });
  it('במסלול ארוך מספיקים 3 ק"מ מוקלטים', () => {
    expect(shouldOfferFinish(20000, 19990, 5, 10, 3500)).toBe(true);
  });
});

import { statLines, summaryStats } from '../src/tracksummary';
describe('נתוני סיכום טיול', () => {
  const track = { id: 'x', tripId: null, name: 'בדיקה', startedAt: 0, endedAt: 3600000, lat: [31, 31.009, 31.018], lon: [35, 35, 35], ele: [100, 160, 120], t: [0, 1800000, 3600000] };
  it('מרחק, זמן, קצב, עלייה וירידה', () => {
    const s = summaryStats(track);
    expect(s.distanceM).toBeGreaterThan(1900); expect(s.distanceM).toBeLessThan(2100);
    expect(s.ascentM).toBe(60); expect(s.descentM).toBe(40);
    expect(s.avgKmh).toBeGreaterThan(1.9); expect(s.avgKmh).toBeLessThan(2.1);
    expect(statLines(s).map((l) => l[0])).toEqual(['מרחק', 'זמן כולל', 'זמן בתנועה', 'קצב בתנועה', 'עלייה', 'ירידה']);
  });
  it('בלי גבהים אין עלייה וירידה, ולא מומצא ערך', () => {
    const s = summaryStats({ ...track, ele: [null, null, null] });
    expect(s.ascentM).toBeNull(); expect(s.descentM).toBeNull();
    expect(statLines(s).map((l) => l[0])).not.toContain('עלייה');
  });
});
