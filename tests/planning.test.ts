import { describe, expect, it } from 'vitest';
import { avalancheService, darkSections, dayLight, forecastChanges, gearList, isDark, moonAt, rankDepartures, snapshot, stormStart, turnaround } from '../src/planning';
import { assess } from '../src/assess';
import { DEFAULT_SETTINGS } from '../src/settings';
import { localToUtc } from '../src/tz';
import type { Forecast, Plan } from '../src/types';

const TZ = 'Asia/Jerusalem';
const TH = DEFAULT_SETTINGS.thresholds;
const H = 3600000;
// עין גדי, 26.12.2026
const LAT = 31.46, LON = 35.39;
const at = (h: number, m = 0, day = 26) => localToUtc(2026, 12, day, h, m, TZ);

describe('אור וחושך', () => {
  it('זריחה ושקיעה בעין גדי בסוף דצמבר, בדיוק של כמה דקות', () => {
    const d = dayLight(LAT, LON, at(12));
    // לוחות שמש לירושלים/ים המלח ב-26.12: זריחה בסביבות 06:36, שקיעה בסביבות 16:42
    expect(Math.abs(d.sunrise! - at(6, 36))).toBeLessThan(6 * 60000);
    expect(Math.abs(d.sunset! - at(16, 42))).toBeLessThan(6 * 60000);
    expect(d.dusk! - d.sunset!).toBeGreaterThan(20 * 60000);
    expect(d.dusk! - d.sunset!).toBeLessThan(32 * 60000);
  });
  it('אותו יום מקומי גם כששואלים מוקדם בבוקר או מאוחר בערב', () => {
    expect(dayLight(LAT, LON, at(5)).sunset).toBe(dayLight(LAT, LON, at(18)).sunset);
  });
  it('אזור זמן רחוק: קטמנדו', () => {
    const t = localToUtc(2026, 10, 10, 12, 0, 'Asia/Kathmandu');
    const d = dayLight(27.7, 85.3, t);
    expect(d.sunrise!).toBeLessThan(t);
    expect(d.sunset!).toBeGreaterThan(t);
    expect(d.sunset! - d.sunrise!).toBeGreaterThan(11 * H);
  });
  it('שמש חצות: אין שקיעה', () => {
    const d = dayLight(69.6, 18.9, Date.UTC(2026, 5, 21, 12));
    expect(d.sunset).toBeNull();
    expect(isDark(69.6, 18.9, Date.UTC(2026, 5, 21, 23))).toBe(false);
  });
  it('חושך לפי דמדומים אזרחיים', () => {
    expect(isDark(LAT, LON, at(12))).toBe(false);
    expect(isDark(LAT, LON, at(16, 50))).toBe(false); // דמדומים
    expect(isDark(LAT, LON, at(17, 30))).toBe(true);
  });
  it('ירח: 24.12.2026 ירח מלא, 9.12.2026 מולד', () => {
    expect(moonAt(LAT, LON, at(22, 0, 24)).fraction).toBeGreaterThan(0.97);
    expect(moonAt(LAT, LON, at(22, 0, 9)).fraction).toBeLessThan(0.03);
  });
  it('קטעים בחושך לאורך מסלול שמסתיים בערב', () => {
    const n = 21;
    const dist = Array.from({ length: n }, (_, i) => i * 1000);
    const lat = dist.map((m) => LAT + m / 111195), lon = dist.map(() => LON);
    const arrive = dist.map((_, i) => at(13) + i * 15 * 60000); // 13:00 עד 18:00
    const s = darkSections(dist, lat, lon, arrive);
    expect(s.length).toBe(1);
    expect(s[0].toM).toBe(20000);
    // יציאה לפני השחר: קטע קצר בתחילת המסלול, עם משך
    const early = darkSections(dist, lat, lon, dist.map((_, i) => at(5, 45) + i * 15 * 60000));
    expect(early.length).toBe(1);
    expect(early[0].fromM).toBe(0);
    expect(early[0].toT - early[0].fromT).toBeGreaterThan(10 * 60000);
    expect(s[0].fromM).toBeGreaterThanOrEqual(16000);
    expect(s[0].fromM).toBeLessThanOrEqual(18000);
    expect(darkSections(dist, lat, lon, dist.map((_, i) => at(8) + i * 15 * 60000))).toEqual([]);
  });
});

const plan = (over: Partial<Plan> = {}): Plan => ({ departUtc: at(8), speedKmh: 4, ascentMPerH: 600, restMinPerHour: 0, breaks: [], nights: [], ...over });

describe('שעת אל-חזור', () => {
  // 16 ק"מ במישור, 4 קמ"ש: 4 שעות, 08:00 עד 12:00
  const dist = Array.from({ length: 17 }, (_, i) => i * 1000);
  const flat = dist.map(() => 100);
  const arrive = dist.map((_, i) => at(8) + i * 15 * 60000);
  it('מסלול מישורי: נקודת האמצע היא נקודת האל-חזור, והשעות האחרונות נכונות', () => {
    const t = turnaround(dist, flat, arrive, plan(), at(16))!;
    expect(t.marginMs).toBe(4 * H);
    expect(t.commitM).toBe(8000);
    // ברבע הדרך (ק"מ 4): שעה חזרה. אפשר להיות שם עד 15:00
    expect(t.marks[0]).toMatchObject({ distM: 4000, latestT: at(15), via: 'back' });
    // בשלושת רבעי הדרך: שעה קדימה
    expect(t.marks[2]).toMatchObject({ distM: 12000, latestT: at(15), via: 'forward' });
  });
  it('עלייה תלולה: החזרה (בירידה) מהירה יותר, ונקודת האל-חזור מתאחרת', () => {
    const up = dist.map((_, i) => 100 + i * 150); // 2,400 מ' עלייה
    const arr = [at(8)];
    for (let i = 1; i < dist.length; i++) arr.push(arr[i - 1] + (0.25 + 150 / 600) * H);
    const t = turnaround(dist, up, arr, plan(), at(18))!;
    expect(t.commitM).toBeGreaterThan(9000);
    expect(t.marks[1].via).toBe('back');
  });
  it('טיול עם לינה: לא מחושב', () => {
    expect(turnaround(dist, flat, arrive, plan({ nights: [{ km: 8, resume: '07:00' }] }), at(16))).toBeNull();
  });
});

function forecast(rain: (tSec: number, distM: number) => number, hours = 96, start = at(0, 0, 25)): Forecast {
  const times = Array.from({ length: hours }, (_, i) => start / 1000 + i * 3600);
  const mk = (distM: number) => ({
    distM, lat: LAT, lon: LON, ele: 100, isPeak: false, times,
    data: { m1: { temperature_2m: times.map(() => 18), relative_humidity_2m: times.map(() => 40), wet_bulb_temperature_2m: times.map(() => 11), wind_speed_10m: times.map(() => 10), wind_gusts_10m: times.map(() => 20), precipitation: times.map((t) => rain(t, distM)), snowfall: times.map(() => 0), uv_index: times.map(() => 3), cape: times.map(() => 0), weather_code: times.map(() => 1), freezing_level_height: times.map(() => 3500), precipitation_probability: times.map(() => 0) } },
  });
  return { fetchedAt: at(6, 0, 25), models: ['m1'], modelRuns: {}, points: [mk(0), mk(8000), mk(16000)] };
}

describe('סופה ודירוג שעות יציאה', () => {
  const dist = Array.from({ length: 17 }, (_, i) => i * 1000);
  const lat = dist.map((m) => LAT + m / 111195), lon = dist.map(() => LON);
  const arrive = dist.map((_, i) => at(8) + i * 15 * 60000);
  const arriveAt = (m: number) => at(8) + (m / 1000) * 15 * 60000;
  // גשם חזק ב-26.12 בין 10:00 ל-13:00
  const f = forecast((t) => (t * 1000 > at(10) && t * 1000 <= at(13) ? 6 : 0));
  it('תחילת הסופה', () => {
    const s = stormStart(f, TH, at(8), at(16))!;
    expect(s.t).toBe(at(11)); // הערך בשעה 11:00 הוא הגשם של 10:00-11:00
    expect(stormStart(forecast(() => 0), TH, at(8), at(16))).toBeNull();
  });
  it('יציאה שמסיימת לפני הגשם או אחריו מדורגת מעל יציאה לתוך הגשם, ויציאה שמסתיימת בחושך נענשת', () => {
    const cands = [at(5), at(8), at(14), at(8, 0, 27)];
    const r = rankDepartures(f, TH, TZ, at(8), arriveAt, at(12), { dist, lat, lon, arrive }, cands);
    const by = (t: number) => r.find((o) => o.departUtc === t)!;
    expect(by(at(8)).level).toBeGreaterThanOrEqual(2);
    expect(by(at(8, 0, 27)).level).toBe(0);
    expect(r[0].departUtc).toBe(at(8, 0, 27)); // מחר, יבש ובאור
    expect(by(at(14)).darkMin).toBeGreaterThan(30);
    expect(by(at(14)).reasons.join()).toMatch(/חושך/);
    expect(by(at(8, 0, 27)).score!).toBeLessThan(by(at(14)).score!);
    expect(by(at(14)).score!).toBeLessThan(by(at(8)).score!);
    expect(by(at(5)).darkMin).toBeGreaterThan(0); // יציאה לפני עלות השחר
  });
  it('מועד מחוץ לטווח התחזית: בלי ציון, ובסוף הדירוג', () => {
    const r = rankDepartures(f, TH, TZ, at(8), arriveAt, at(12), { dist, lat, lon, arrive }, [at(8, 0, 31), at(8, 0, 27)]);
    expect(r[1].score).toBeNull();
    expect(r[1].reasons[0]).toMatch(/אין נתוני תחזית/);
  });
  it('ציוד: גשם, חושך ונחל', () => {
    const a = assess(f, arriveAt, TH, TZ);
    const g = gearList(a.points, { hours: 4, darkMin: 20, beforeDuskMin: -20, maxEle: 300, upstreamRain: true }).map((x) => x.item).join('|');
    expect(g).toMatch(/מים: לפחות 2 ליטר/);
    expect(g).toMatch(/מעיל גשם/);
    expect(g).toMatch(/פנס ראש וסוללות/);
    expect(g).toMatch(/מסלול חלופי מחוץ לנחל/);
    const dry = gearList(assess(forecast(() => 0), arriveAt, TH, TZ).points, { hours: 4, darkMin: 0, beforeDuskMin: 240, maxEle: 300, upstreamRain: false }).map((x) => x.item).join('|');
    expect(dry).not.toMatch(/גשם|פנס|נחל/);
  });
  it('מה השתנה בתחזית', () => {
    const before = snapshot(assess(forecast(() => 0), arriveAt, TH, TZ), at(6, 0, 25), at(8));
    const after = snapshot(assess(f, arriveAt, TH, TZ), at(18, 0, 25), at(8));
    const c = forecastChanges(before, after);
    expect(c.comparable).toBe(true);
    expect(c.lines.join(' ')).toMatch(/רמת הסיכון הכוללת עלתה/);
    expect(c.lines.join(' ')).toMatch(/גשם: שינוי של עד \+6\.0/);
    expect(forecastChanges(before, before).lines).toEqual([]);
    expect(forecastChanges(before, { ...after, departUtc: at(9) }).comparable).toBe(false);
  });
});

describe('תחזית מפולות רשמית', () => {
  it('לפי אזור, ובלי המצאות היכן שאין', () => {
    expect(avalancheService(45.83, 6.86)?.url).toMatch(/avalanches\.org/); // מון בלאן
    expect(avalancheService(51.1, -115.6)?.url).toMatch(/avalanche\.ca/); // באנף
    expect(avalancheService(39.6, -106.0)?.url).toMatch(/avalanche\.org/); // קולורדו
    expect(avalancheService(43.35, 42.44)).toBeNull(); // אלברוס
    expect(avalancheService(31.46, 35.39)).toBeNull();
  });
});
