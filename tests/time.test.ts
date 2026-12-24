import { describe, expect, it } from 'vitest';
import { fmtDayTime, fmtTime, fromInputs, inputValues, localToUtc, nextLocalTime, tzOffsetMs } from '../src/tz';
import { calibrate, computeTimeline, segmentHours } from '../src/pace';
import { routeTimeZone } from '../src/route';
import type { Plan } from '../src/types';

const H = 3600000;

describe('אזורי זמן', () => {
  it('ישראל: שעון חורף +2, שעון קיץ +3', () => {
    expect(tzOffsetMs(Date.UTC(2026, 0, 15, 12), 'Asia/Jerusalem')).toBe(2 * H);
    expect(tzOffsetMs(Date.UTC(2026, 6, 15, 12), 'Asia/Jerusalem')).toBe(3 * H);
  });
  it('שעון מקומי ל-UTC ובחזרה', () => {
    const t = localToUtc(2026, 7, 15, 6, 30, 'Asia/Jerusalem');
    expect(new Date(t).toISOString()).toBe('2026-07-15T03:30:00.000Z');
    expect(fmtTime(t, 'Asia/Jerusalem')).toBe('06:30');
    expect(inputValues(t, 'Asia/Jerusalem')).toEqual({ date: '2026-07-15', time: '06:30' });
    expect(fromInputs('2026-07-15', '06:30', 'Asia/Jerusalem')).toBe(t);
  });
  it('אזורים עם היסט לא עגול: נפאל +5:45, הודו +5:30', () => {
    expect(tzOffsetMs(Date.UTC(2026, 3, 1), 'Asia/Kathmandu')).toBe(5.75 * H);
    expect(new Date(localToUtc(2026, 4, 1, 5, 0, 'Asia/Kathmandu')).toISOString()).toBe('2026-03-31T23:15:00.000Z');
    expect(tzOffsetMs(Date.UTC(2026, 3, 1), 'Asia/Kolkata')).toBe(5.5 * H);
  });
  it('אלברוס בשעון מוסקבה (+3 כל השנה)', () => {
    expect(routeTimeZone(43.35, 42.44)).toBe('Europe/Moscow');
    expect(tzOffsetMs(Date.UTC(2026, 0, 1), 'Europe/Moscow')).toBe(3 * H);
    expect(tzOffsetMs(Date.UTC(2026, 6, 1), 'Europe/Moscow')).toBe(3 * H);
  });
  it('מדבר יהודה ממופה לשעון ישראל ולא ל-Asia/Hebron', () => {
    expect(routeTimeZone(31.5, 35.3)).toBe('Asia/Jerusalem');
    expect(routeTimeZone(31.47, 35.39)).toBe('Asia/Jerusalem');
    expect(routeTimeZone(32.08, 34.78)).toBe('Asia/Jerusalem');
  });
  it('מעבר לשעון קיץ בישראל (27.3.2026, 02:00 הופך ל-03:00): שעה שאינה קיימת נדחית קדימה', () => {
    const before = localToUtc(2026, 3, 27, 1, 30, 'Asia/Jerusalem');
    const gap = localToUtc(2026, 3, 27, 2, 30, 'Asia/Jerusalem');
    const after = localToUtc(2026, 3, 27, 3, 30, 'Asia/Jerusalem');
    expect(new Date(before).toISOString()).toBe('2026-03-26T23:30:00.000Z');
    expect(new Date(after).toISOString()).toBe('2026-03-27T00:30:00.000Z');
    expect(gap).toBeGreaterThan(before);
    expect(gap).toBeLessThanOrEqual(after);
    expect(after - before).toBe(H); // שעתיים על השעון, שעה אחת בפועל
  });
  it('מעבר לשעון חורף בישראל (25.10.2026): 01:30 מופיעה פעמיים ומתפרשת כמופע הראשון', () => {
    const t = localToUtc(2026, 10, 25, 1, 30, 'Asia/Jerusalem');
    expect(new Date(t).toISOString()).toBe('2026-10-24T22:30:00.000Z');
    expect(fmtTime(t, 'Asia/Jerusalem')).toBe('01:30');
  });
  it('חצי הכדור הדרומי וקו התאריך', () => {
    expect(new Date(localToUtc(2026, 1, 10, 7, 0, 'Pacific/Auckland')).toISOString()).toBe('2026-01-09T18:00:00.000Z');
    expect(new Date(localToUtc(2026, 1, 10, 7, 0, 'America/Anchorage')).toISOString()).toBe('2026-01-10T16:00:00.000Z');
  });
  it('המופע הבא של שעה מקומית', () => {
    const arrive = localToUtc(2026, 5, 1, 16, 0, 'Asia/Jerusalem');
    const resume = nextLocalTime(arrive, 6, 0, 'Asia/Jerusalem');
    expect(fmtDayTime(resume, 'Asia/Jerusalem')).toBe('שבת 2.5 06:00');
    expect(resume - arrive).toBe(14 * H);
    const early = localToUtc(2026, 5, 1, 3, 0, 'Asia/Jerusalem');
    expect(nextLocalTime(early, 6, 0, 'Asia/Jerusalem') - early).toBe(3 * H);
  });
  it('לינה בלילה של מעבר לשעון קיץ: יציאה ב-06:00 על השעון, שעה פחות בפועל', () => {
    const arrive = localToUtc(2026, 3, 26, 18, 0, 'Asia/Jerusalem');
    const resume = nextLocalTime(arrive, 6, 0, 'Asia/Jerusalem');
    expect(fmtTime(resume, 'Asia/Jerusalem')).toBe('06:00');
    expect(resume - arrive).toBe(11 * H);
  });
});

const plan = (over: Partial<Plan> = {}): Plan => ({
  departUtc: localToUtc(2026, 4, 10, 6, 0, 'Asia/Jerusalem'),
  speedKmh: 4, ascentMPerH: 600, restMinPerHour: 0, breaks: [], nights: [], ...over,
});

describe('חישוב זמנים', () => {
  it('ברירת המחדל: 4 קמ"ש ועוד שעה לכל 600 מ\' עלייה', () => {
    expect(segmentHours(8000, 600, 4, 600)).toBe(3);
    expect(segmentHours(4000, -500, 4, 600)).toBe(1); // ירידה אינה מוסיפה זמן
  });
  it('12 ק"מ עם 900 מ\' עלייה: 4.5 שעות, סיום ב-10:30', () => {
    const dist = [0, 6000, 12000];
    const ele = [100, 1000, 400];
    const tl = computeTimeline(dist, ele, plan(), 'Asia/Jerusalem');
    expect(tl.movingMs).toBe(4.5 * H);
    expect(fmtTime(tl.arrive[1], 'Asia/Jerusalem')).toBe('09:00');
    expect(fmtTime(tl.endUtc, 'Asia/Jerusalem')).toBe('10:30');
  });
  it('הפסקות: מנוחה לכל שעה והפסקה נקודתית', () => {
    const dist = [0, 4000, 8000];
    const ele = [0, 0, 0];
    const tl = computeTimeline(dist, ele, plan({ restMinPerHour: 10, breaks: [{ km: 4, min: 30 }] }), 'Asia/Jerusalem');
    // שעתיים הליכה + 20 דקות מנוחה + 30 דקות הפסקה
    expect(tl.endUtc - tl.arrive[0]).toBe(2 * H + 50 * 60000);
    expect(fmtTime(tl.arrive[1], 'Asia/Jerusalem')).toBe('07:10'); // הגעה לפני ההפסקה
    expect(tl.movingMs).toBe(2 * H);
    expect(tl.events).toHaveLength(1);
  });
  it('לינה: ממשיכים למחרת בשעה שנקבעה', () => {
    const dist = [0, 10000, 20000, 30000];
    const ele = [0, 0, 0, 0];
    const tl = computeTimeline(dist, ele, plan({ nights: [{ km: 20, resume: '05:30' }] }), 'Asia/Jerusalem');
    expect(fmtDayTime(tl.arrive[2], 'Asia/Jerusalem')).toBe('יום ו׳ 10.4 11:00');
    expect(fmtDayTime(tl.arrive[3], 'Asia/Jerusalem')).toBe('שבת 11.4 08:00');
    expect(tl.events[0].type).toBe('night');
  });
  it('הפסקה שמעבר לסוף המסלול אינה מופעלת', () => {
    const tl = computeTimeline([0, 4000], [0, 0], plan({ breaks: [{ km: 4, min: 60 }, { km: 99, min: 60 }] }), 'Asia/Jerusalem');
    expect(tl.endUtc - tl.arrive[0]).toBe(H);
    expect(tl.events).toHaveLength(0);
  });
  it('טיול שחוצה את המעבר לשעון קיץ: משך אמיתי נשמר, השעון קופץ', () => {
    const depart = localToUtc(2026, 3, 27, 0, 0, 'Asia/Jerusalem');
    const tl = computeTimeline([0, 16000], [0, 0], plan({ departUtc: depart }), 'Asia/Jerusalem');
    expect(tl.endUtc - depart).toBe(4 * H);
    expect(fmtTime(tl.endUtc, 'Asia/Jerusalem')).toBe('05:00');
  });
});

describe('כיול מטיול קודם', () => {
  // הקלטה סינתטית: 5 קמ"ש ועוד שעה לכל 500 מ' עלייה, עם עצירה של חצי שעה
  function record(speed: number, rate: number, climbing: boolean) {
    const dist: number[] = [];
    const ele: number[] = [];
    const time: number[] = [];
    let t = 0;
    for (let i = 0; i <= 400; i++) {
      const d = i * 50;
      const e = climbing ? 300 + 400 * Math.sin(d / 2500) : 300;
      if (i > 0) t += ((50 / 1000 / speed) + Math.max(0, e - ele[i - 1]) / rate) * H;
      if (i === 200) t += 0.5 * H;
      dist.push(d); ele.push(e); time.push(t);
    }
    return { dist, ele, time };
  }
  it('משחזר קצב הליכה וקצב טיפוס, ומתעלם מעצירה', () => {
    const r = record(5, 500, true);
    const c = calibrate(r.dist, r.ele, r.time)!;
    expect(c.speedKmh).toBeGreaterThan(4.7);
    expect(c.speedKmh).toBeLessThan(5.3);
    expect(c.ascentMPerH).toBeGreaterThan(430);
    expect(c.ascentMPerH).toBeLessThan(580);
  });
  it('מסלול מישורי: מכייל רק מהירות ומסביר', () => {
    const r = record(3.5, 600, false);
    const c = calibrate(r.dist, r.ele, r.time)!;
    expect(c.speedKmh).toBeCloseTo(3.5, 1);
    expect(c.ascentMPerH).toBe(600);
    expect(c.note).not.toBe('');
  });
  it('בלי חותמות זמן או הקלטה קצרה מדי: אין כיול', () => {
    const r = record(4, 600, true);
    expect(calibrate(r.dist, r.ele, r.time.map(() => null))).toBeNull();
    expect(calibrate(r.dist.slice(0, 20), r.ele.slice(0, 20), r.time.slice(0, 20))).toBeNull();
  });
});
