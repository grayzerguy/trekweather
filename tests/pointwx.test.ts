import { describe, expect, it } from 'vitest';
import { addSaved, buildWx, fetchPointWx, medianOf, nearestSaved, renderPointWx, wxTimes, type SavedWx } from '../src/pointwx';
import { DEFAULT_SETTINGS } from '../src/settings';

describe('point weather', () => {
  it('lists now and then every 3 round hours for 48 hours', () => {
    const now = Date.UTC(2026, 11, 27, 10, 20);
    const t = wxTimes(now);
    expect(t[0]).toBe(now);
    expect(new Date(t[1]).toISOString()).toBe('2026-12-27T12:00:00.000Z');
    expect(t[2] - t[1]).toBe(3 * 3600000);
    expect(t.at(-1)! <= now + 48 * 3600000).toBe(true);
    // שעה עגולה שקרובה מדי ל"עכשיו" מדולגת
    expect(new Date(wxTimes(Date.UTC(2026, 11, 27, 11, 45))[1]).toISOString()).toBe('2026-12-27T15:00:00.000Z');
  });
  it('builds rows from an Open-Meteo reply and marks hours without data as missing', async () => {
    const now = Date.UTC(2026, 11, 27, 10, 0);
    const time = Array.from({ length: 30 }, (_, i) => now / 1000 - 3600 + i * 3600);
    const hourly: Record<string, unknown> = { time };
    for (const m of DEFAULT_SETTINGS.models) {
      hourly[`temperature_2m_${m}`] = time.map(() => 12);
      hourly[`wind_speed_10m_${m}`] = time.map(() => 20);
      hourly[`wind_gusts_10m_${m}`] = time.map(() => 35);
      hourly[`precipitation_${m}`] = time.map(() => 0);
      hourly[`cloud_cover_${m}`] = time.map(() => (m.startsWith('gfs') ? 80 : 20));
    }
    const fetchFn = async () => new Response(JSON.stringify({ latitude: 32.9, longitude: 35.7, elevation: 300, hourly }), { status: 200 });
    const r = await fetchPointWx(32.9, 35.7, 300, DEFAULT_SETTINGS, now, fetchFn as any, 'המיקום שלי');
    const w = r.wx;
    expect(r.save.label).toBe('המיקום שלי');
    expect(w.clouds.gfs_seamless[0]).toBe(80);
    expect(w.clouds.icon_seamless[0]).toBe(20);
    expect(medianOf(Object.values(w.clouds).map((c) => c[0]))).toBe(20);
    expect(medianOf([null, undefined])).toBeNull();
    // התצוגה: מצב חציון עם שורת עננות, ומצב השוואה עם שורה לכל מודל
    const el = renderPointWx(w, 'בדיקה', now);
    expect(el.textContent).toContain('עננות %');
    (Array.from(el.querySelectorAll('button')).find((b) => b.textContent === 'השוואת מודלים') as HTMLButtonElement).click();
    const ths = Array.from(el.querySelectorAll('.wx-strip th')).map((t) => t.textContent);
    expect(ths.filter((t) => t!.includes('GFS'))).toHaveLength(5);
    expect(ths.some((t) => t!.includes('עננות') && t!.includes('ECMWF'))).toBe(true);
    // אותה תחזית, נקראת מהשמורה 6 שעות אחר כך: 'עכשיו' מתקדם, והגיל נשאר לפי שעת המשיכה
    const later = buildWx(r.save, DEFAULT_SETTINGS.thresholds, now + 6 * 3600000, { reason: 'אין רשת.', offM: 0 });
    expect(later.rows[0].arriveUtc).toBe(now + 6 * 3600000);
    expect(later.rows[0].missing).toBe(false);
    expect(later.forecast.fetchedAt).toBe(r.save.forecast.fetchedAt);
    // אחרי שהשמורה כבר לא מכסה את השעות הקרובות, כל השורות חסרות ולא מומצא נתון
    expect(buildWx(r.save, DEFAULT_SETTINGS.thresholds, now + 40 * 3600000).rows.every((x) => x.missing)).toBe(true);
    expect(w.tz).toBe('Asia/Jerusalem');
    expect(w.rows[0].missing).toBe(false);
    expect(w.rows[0].temp.median).toBe(12);
    expect(w.rows.at(-1)!.missing).toBe(true); // אחרי 29 שעות אין נתונים בתשובה
  });
  it('fails loudly when the source fails', async () => {
    const fetchFn = async () => new Response('{}', { status: 500 });
    await expect(fetchPointWx(32.9, 35.7, null, DEFAULT_SETTINGS, Date.now(), fetchFn as any)).rejects.toThrow();
  });
  it('keeps one saved forecast per point, newest first, and finds the nearest one in range', () => {
    const mk = (lat: number, lon: number, label = ''): SavedWx => ({ lat, lon, ele: null, tz: 'Asia/Jerusalem', forecast: { fetchedAt: 1, models: [], modelRuns: {}, points: [] }, label });
    let list = addSaved([], mk(32.9, 35.7, 'a'));
    list = addSaved(list, mk(32.5, 35.2, 'b'));
    list = addSaved(list, mk(32.9005, 35.7, 'a2')); // כ-55 מ' מהראשונה: מחליפה אותה
    expect(list.map((x) => x.label)).toEqual(['a2', 'b']);
    for (let i = 0; i < 20; i++) list = addSaved(list, mk(30 + i * 0.1, 35));
    expect(list).toHaveLength(12);
    const two = [mk(32.9, 35.7, 'near'), mk(32.5, 35.2, 'far')];
    expect(nearestSaved(two, 32.91, 35.7)!.item.label).toBe('near');
    expect(nearestSaved(two, 32.91, 35.7)!.offM).toBeGreaterThan(1000);
    expect(nearestSaved(two, 33.5, 35.7)).toBeNull();
  });
});

import { tempColor, wxKind } from '../src/pointwx';
describe('hourly strip helpers', () => {
  it('maps WMO codes to icons, with night variants only for clear skies', () => {
    expect(wxKind(0, false)).toBe('sun'); expect(wxKind(0, true)).toBe('moon');
    expect(wxKind(3, true)).toBe('cloud'); expect(wxKind(63, false)).toBe('rain'); expect(wxKind(2, true)).toBe('partly-night'); expect(wxKind(53, false)).toBe('drizzle');
    expect(wxKind(73, false)).toBe('snow'); expect(wxKind(96, true)).toBe('storm'); expect(wxKind(null, false)).toBeNull();
  });
  it('colours temperature from blue (cold) to red (hot)', () => {
    const hue = (t: number) => Number(/hsl\((\d+)/.exec(tempColor(t))![1]);
    expect(hue(-10)).toBeGreaterThan(200); expect(hue(40)).toBeLessThan(20); expect(hue(5)).toBeGreaterThan(hue(25));
    expect(tempColor(null)).toBe('transparent');
  });
});
