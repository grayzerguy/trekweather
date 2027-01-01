import { describe, expect, it } from 'vitest';
import { EDIT_NOTE, navActiveValue, resumeNavId, spliceTrip } from '../src/routeedit';
import type { Trip } from '../src/types';

// קו ישר צפונה: כל 0.001 מעלה כ-111 מ'
const trip = (): Trip => ({
  id: 't1', name: 'בדיקה', createdAt: 1, lat: [31, 31.001, 31.002, 31.003, 31.004], lon: [35, 35, 35, 35, 35], ele: [100, 110, 120, 130, 140], eleSource: 'gpx',
  waypoints: [], tz: 'Asia/Jerusalem', warnings: [],
  plan: { departUtc: 0, speedKmh: 4, ascentMPerH: 600, restMinPerHour: 0, breaks: [{ km: 0.1, min: 10 }, { km: 0.4, min: 10 }], nights: [{ km: 0.3, resume: '06:00' }] },
  forecast: { fetchedAt: 5, models: ['a'], modelRuns: {}, points: [{ distM: 0 }, { distM: 200 }, { distM: 400 }] as any },
});

describe('spliceTrip', () => {
  it('שומר את ההתחלה עד החיתוך ומחליף את ההמשך', () => {
    const t = spliceTrip(trip(), 222.4, [{ lat: 31.002, lon: 35.001, ele: 125 }, { lat: 31.002, lon: 35.002, ele: NaN }])!;
    expect(t.lat.slice(0, 3)).toEqual([31, 31.001, 31.002]);
    expect(t.lat).toHaveLength(5);
    expect(t.lon[4]).toBe(35.002);
    expect(t.id).toBe('t1');
    expect(t.eleSource).toBe('gpx-partial');
    expect(t.warnings).toContain(EDIT_NOTE);
  });
  it('חיתוך באמצע מקטע מוסיף נקודת חיתוך עם גובה מאינטרפולציה', () => {
    const t = spliceTrip(trip(), 166.8, [{ lat: 31.0015, lon: 35.002, ele: 50 }])!;
    expect(t.lat).toHaveLength(4);
    expect(t.lat[2]).toBeCloseTo(31.0015, 4);
    expect(t.ele[2]).toBeCloseTo(115, 0);
    expect(t.eleSource).toBe('gpx');
  });
  it('הפסקות, לינות ותחזית שמעבר לחיתוך נמחקות', () => {
    const t = spliceTrip(trip(), 222.4, [{ lat: 31.002, lon: 35.002, ele: 1 }])!;
    expect(t.plan.breaks).toEqual([{ km: 0.1, min: 10 }]);
    expect(t.plan.nights).toEqual([]);
    expect(t.forecast!.points.map((p) => p.distM)).toEqual([0, 200]);
    expect(t.flood).toBeNull();
  });
  it('הארכה מסוף המסלול שומרת הכול', () => {
    const t = spliceTrip(trip(), 1e9, [{ lat: 31.005, lon: 35, ele: 150 }])!;
    expect(t.lat).toHaveLength(6);
    expect(t.plan.breaks).toHaveLength(2);
    expect(t.forecast!.points).toHaveLength(3);
  });
  it('לא מוסיף את אותה הערה פעמיים, ולא מחזיר מסלול של נקודה אחת', () => {
    const once = spliceTrip(trip(), 300, [{ lat: 31.01, lon: 35, ele: 1 }])!;
    expect(spliceTrip(once, 300, [{ lat: 31.02, lon: 35, ele: 1 }])!.warnings.filter((w) => w === EDIT_NOTE)).toHaveLength(1);
    expect(spliceTrip(trip(), 0, [{ lat: 31, lon: 35, ele: 1 }])).toBeNull();
    expect(spliceTrip(trip(), 100, [])).toBeNull();
  });
});

describe('חזרה לניווט אחרי שהדף נסגר', () => {
  it('מחזיר את הטיול רק אם נשמר ב-12 השעות האחרונות', () => {
    const now = 1_800_000_000_000;
    expect(resumeNavId(navActiveValue('abc-1', now - 3600000), now)).toBe('abc-1');
    expect(resumeNavId(navActiveValue('abc-1', now - 13 * 3600000), now)).toBeNull();
    expect(resumeNavId(navActiveValue('abc-1', now + 5000), now)).toBeNull();
    expect(resumeNavId('זבל', now)).toBeNull();
    expect(resumeNavId(null, now)).toBeNull();
  });
});
