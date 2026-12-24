import { describe, expect, it } from 'vitest';
import { probeUrl, rainFraction, tileAt, cloudUrl, dirName, parseWind } from '../src/radar';
import { coverageUrl, isStale, loadRadar, parseIndex, RadarError, tileUrl } from '../src/radar';

const NOW = 1798120500000;
const lw = (lastAgoMin = 3) => ({ host: 'https://api.librewxr.net', radar: {
  past: [0, 1, 2].map((i) => { const t = NOW / 1000 - lastAgoMin * 60 - (2 - i) * 600; return { time: t, path: `/v2/radar/${Math.round(t)}` }; }),
  nowcast: [1, 2].map((i) => { const t = NOW / 1000 - lastAgoMin * 60 + i * 600; return { time: t, path: `/v2/radar/${Math.round(t)}` }; }) } });
const rv = () => ({ host: 'https://tilecache.rainviewer.com', radar: { past: [{ time: NOW / 1000 - 300, path: '/v2/radar/30d8a303d1c1' }], nowcast: [] } });
const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });

describe('רדאר', () => {
  it('קריאת האינדקס: תמונות עבר, תחזית מסומנת, וכתובות אריחים', () => {
    const d = parseIndex(lw(), 'librewxr', NOW);
    expect(d.frames.length).toBe(5);
    expect(d.latest).toBe(2);
    expect(d.frames.map((f) => f.nowcast)).toEqual([false, false, false, true, true]);
    expect(tileUrl(d, d.frames[2])).toMatch(/^https:\/\/api\.librewxr\.net\/v2\/radar\/\d+\/256\/\{z\}\/\{x\}\/\{y\}\/2\/1_1\.png$/);
    expect(coverageUrl('rainviewer')).toBe('https://tilecache.rainviewer.com/v2/coverage/0/256/{z}/{x}/{y}/0/0_0.png');
    expect(isStale(d, NOW)).toBe(false);
    expect(isStale(d, NOW + 40 * 60000)).toBe(true);
  });
  it('אריח הבדיקה סביב נקודה, וחלק הפיקסלים עם גשם', () => {
    expect(tileAt(31.5, 35, 7)).toEqual({ x: 76, y: 52 });
    const d = parseIndex(lw(), 'librewxr', NOW);
    expect(probeUrl(d, d.frames[2], 31.5, 35)).toMatch(/\/256\/7\/76\/52\/2\/1_1\.png$/);
    expect(rainFraction(new Uint8Array([0, 0, 0, 0, 9, 9, 9, 255, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(0.25);
    expect(rainFraction(new Uint8Array(16))).toBe(0);
  });
  it('תמונות לוויין של עננים, וכיוון הרוח', () => {
    const d = parseIndex({ ...lw(), satellite: { infrared: [{ time: NOW / 1000 - 7200, path: '/v2/satellite/1798113300' }, { time: NOW / 1000 - 3600, path: '/v2/satellite/1798116900' }, { time: 5, path: '/evil' }] } }, 'librewxr', NOW);
    expect(d.clouds.length).toBe(2);
    expect(cloudUrl(d, d.clouds[1])).toBe('https://api.librewxr.net/v2/satellite/1798116900/256/{z}/{x}/{y}/0/0_0.png');
    expect(parseIndex(lw(), 'librewxr', NOW).clouds).toEqual([]);
    expect([0, 44, 90, 200, 270, 350].map(dirName)).toEqual(['צפון', 'צפון-מזרח', 'מזרח', 'דרום', 'מערב', 'צפון']);
    const w = parseWind({ hourly: { time: [NOW / 1000 - 1800, NOW / 1000 + 1800 - 60], wind_speed_10m: [10, 12], wind_direction_10m: [300, 310], wind_speed_700hPa: [40, 45], wind_direction_700hPa: [260, 270] } }, NOW);
    expect(w.aloft).toEqual({ speed: 45, from: 270 });
    expect(w.surface).toEqual({ speed: 12, from: 310 });
    expect(parseWind({ hourly: { time: [NOW / 1000], wind_speed_10m: [5], wind_direction_10m: [90] } }, NOW).aloft).toBeNull();
  });
  it('שרת אריחים לא צפוי, נתיב חשוד או מבנה שגוי נדחים', () => {
    expect(() => parseIndex({ ...lw(), host: 'https://evil.example' }, 'librewxr', NOW)).toThrow(RadarError);
    expect(() => parseIndex({ host: 'https://api.librewxr.net', radar: { past: [{ time: 1, path: '/v2/radar/../../x' }] } }, 'librewxr', NOW)).toThrow(/אין כרגע תמונות/);
    expect(() => parseIndex({ radar: {} }, 'rainviewer', NOW)).toThrow(RadarError);
  });
  it('מקור ראשי תקין: בלי מעבר לגיבוי', async () => {
    const calls: string[] = [];
    const d = await loadRadar(['librewxr', 'rainviewer'], async (u) => { calls.push(u); return ok(lw()); }, () => NOW);
    expect(d.provider).toBe('librewxr');
    expect(d.fallbackReason).toBe('');
    expect(calls.length).toBe(1);
  });
  it('מקור ראשי נופל או ישן: מעבר לגיבוי, עם הסיבה', async () => {
    let d = await loadRadar(['librewxr', 'rainviewer'], async (u) => (u.includes('librewxr') ? new Response('x', { status: 503 }) : ok(rv())), () => NOW);
    expect(d.provider).toBe('rainviewer');
    expect(d.fallbackReason).toMatch(/LibreWXR החזיר שגיאה \(HTTP 503\)/);
    d = await loadRadar(['librewxr', 'rainviewer'], async (u) => (u.includes('librewxr') ? ok(lw(90)) : ok(rv())), () => NOW);
    expect(d.provider).toBe('rainviewer');
    expect(d.fallbackReason).toMatch(/ישנה/);
  });
  it('שניהם נופלים: תקלה. רק תמונה ישנה זמינה: מוחזרת, ומסומנת ישנה', async () => {
    await expect(loadRadar(['librewxr', 'rainviewer'], async () => { throw new Error('net'); }, () => NOW)).rejects.toThrow(/אין חיבור ל-LibreWXR\. אין חיבור ל-RainViewer\./);
    const d = await loadRadar(['librewxr', 'rainviewer'], async (u) => (u.includes('librewxr') ? ok(lw(90)) : new Response('x', { status: 500 })), () => NOW);
    expect(d.provider).toBe('librewxr');
    expect(isStale(d, NOW)).toBe(true);
  });
});
