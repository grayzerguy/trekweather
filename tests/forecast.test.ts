import { describe, expect, it } from 'vitest';
import { buildForecastUrl, fetchForecast, ForecastError, parseHourly, SURFACE_VARS, type FetchPoint } from '../src/openmeteo';
import { assess, assessPoint, bucketHourly, interpHourly, summarize } from '../src/assess';
import { DEFAULT_SETTINGS } from '../src/settings';
import { localToUtc } from '../src/tz';
import type { Forecast, ForecastPoint } from '../src/types';

const TH = DEFAULT_SETTINGS.thresholds;
const MODELS = DEFAULT_SETTINGS.models;
const T0 = Date.UTC(2026, 6, 10, 0) / 1000;
const hours = (n: number) => Array.from({ length: n }, (_, i) => T0 + i * 3600);
const flat = (n: number, v: number | null) => new Array<number | null>(n).fill(v);

/** נקודת תחזית עם ערכים קבועים לכל מודל; over מחליף משתנים לפי מודל */
function point(over: Record<string, Record<string, (number | null)[]>> = {}, base: Partial<ForecastPoint> = {}): ForecastPoint {
  const n = 48;
  const data: ForecastPoint['data'] = {};
  for (const m of MODELS) {
    data[m] = {
      temperature_2m: flat(n, 18), relative_humidity_2m: flat(n, 40), wet_bulb_temperature_2m: flat(n, 11),
      precipitation: flat(n, 0), snowfall: flat(n, 0), precipitation_probability: flat(n, 5),
      wind_speed_10m: flat(n, 10), wind_gusts_10m: flat(n, 20), wind_direction_10m: flat(n, 300),
      uv_index: flat(n, 3), cape: flat(n, 50), weather_code: flat(n, 1), freezing_level_height: flat(n, 3800),
      ...(over[m] ?? {}),
    };
  }
  return { distM: 0, lat: 31.5, lon: 35.3, ele: 300, isPeak: false, times: hours(n), data, ...base };
}
const at = (h: number) => (T0 + h * 3600) * 1000;
const fetched = T0 * 1000 - 6 * 3600000;

describe('פענוח תשובת Open-Meteo', () => {
  it('מפתחות עם סיומת מודל, כולל משתנים ששמם מתחיל זהה', () => {
    const r = parseHourly(
      {
        time: [1, 2],
        temperature_2m_ecmwf_ifs025: [1, 2],
        precipitation_gfs_seamless: [0, 0.4],
        precipitation_probability_gfs_seamless: [10, 60],
        wind_gusts_10m_icon_seamless: [30, null],
        uv_index_ecmwf_ifs025: [null, 'x'],
        unknown_thing: [1, 2],
      },
      SURFACE_VARS, MODELS,
    );
    expect(r.ecmwf_ifs025.temperature_2m).toEqual([1, 2]);
    expect(r.gfs_seamless.precipitation).toEqual([0, 0.4]);
    expect(r.gfs_seamless.precipitation_probability).toEqual([10, 60]);
    expect(r.icon_seamless.wind_gusts_10m).toEqual([30, null]);
    expect(r.ecmwf_ifs025.uv_index).toEqual([null, null]);
    expect(Object.keys(r).sort()).toEqual(['ecmwf_ifs025', 'gfs_seamless', 'icon_seamless']);
  });
  it('מודל יחיד: המפתחות בלי סיומת', () => {
    const r = parseHourly({ time: [1], temperature_2m: [7] }, SURFACE_VARS, ['gfs_seamless']);
    expect(r.gfs_seamless.temperature_2m).toEqual([7]);
  });
  it('שם מודל שהשרת מחזיר בצורה אחרת עדיין מתפרק נכון', () => {
    const r = parseHourly({ temperature_2m_ncep_gfs_seamless: [3] }, SURFACE_VARS, MODELS);
    expect(r.ncep_gfs_seamless.temperature_2m).toEqual([3]);
  });
  it('רמות לחץ: 500hPa אינו מתבלבל עם 50hPa', () => {
    const vars = ['temperature_500hPa', 'temperature_50hPa', 'geopotential_height_500hPa'];
    const r = parseHourly({ temperature_500hPa_gfs_seamless: [-20], temperature_50hPa_gfs_seamless: [-60], geopotential_height_500hPa_gfs_seamless: [5600] }, vars, MODELS);
    expect(r.gfs_seamless.temperature_500hPa).toEqual([-20]);
    expect(r.gfs_seamless.temperature_50hPa).toEqual([-60]);
  });
  it('כתובת הבקשה: גובה לכל נקודה, זמן ב-UNIX ו-GMT', () => {
    const pts: FetchPoint[] = [{ distM: 0, lat: 43.3499, lon: 42.4453, ele: 5642.3, isPeak: true }, { distM: 2000, lat: 43.33, lon: 42.45, ele: 5100, isPeak: false }];
    const u = buildForecastUrl(pts, ['temperature_2m'], MODELS, Date.UTC(2026, 6, 10, 3), Date.UTC(2026, 6, 11, 20));
    expect(u).toContain('latitude=43.34990,43.33000');
    expect(u).toContain('elevation=5642,5100');
    expect(u).toContain('models=ecmwf_ifs025,gfs_seamless,icon_seamless');
    expect(u).toContain('start_date=2026-07-10&end_date=2026-07-11');
    expect(u).toContain('timeformat=unixtime');
  });
});

describe('ערך בשעת ההגעה', () => {
  const times = [T0, T0 + 3600, T0 + 7200];
  it('אינטרפולציה בין שעות', () => {
    expect(interpHourly(times, [10, 20, 40], T0 + 1800)).toBe(15);
    expect(interpHourly(times, [10, 20, 40], T0 + 3600)).toBe(20);
    expect(interpHourly(times, [10, 20, 40], T0 + 7200)).toBe(40);
  });
  it('מחוץ לטווח או בלי נתונים: null ולא ערך קצה', () => {
    expect(interpHourly(times, [10, 20, 40], T0 - 60)).toBeNull();
    expect(interpHourly(times, [10, 20, 40], T0 + 7201)).toBeNull();
    expect(interpHourly(times, undefined, T0)).toBeNull();
    expect(interpHourly(times, [null, null, 5], T0 + 600)).toBeNull();
  });
  it('ערך חסר בצד אחד: נלקח השכן רק כשהוא קרוב', () => {
    expect(interpHourly(times, [10, null, 40], T0 + 600)).toBe(10);
    expect(interpHourly(times, [10, null, 40], T0 + 3000)).toBeNull();
  });
  it('משקעים: הסכום של השעה שמסתיימת אחרי ההגעה', () => {
    expect(bucketHourly(times, [0, 3, 9], T0 + 600)).toBe(3);
    expect(bucketHourly(times, [0, 3, 9], T0 + 3600)).toBe(3);
    expect(bucketHourly(times, [0, 3, 9], T0 + 3601)).toBe(9);
  });
});

describe('הערכת סיכון', () => {
  it('יום רגיל: בלי חריגות ובלי "בטוח"', () => {
    const a = assessPoint(point(), at(9), fetched, TH);
    expect(a.level).toBe(0);
    expect(a.hazards).toEqual([]);
    expect(a.lowConf).toBe(false);
    const s = summarize([a], 'Asia/Jerusalem');
    expect(s).toContain('לא נמצאו חריגות');
    expect(s).toContain('תחזית ולא הבטחה');
    expect(s).not.toContain('בטוח');
  });
  it('הסיכון נקבע לפי המודל המחמיר', () => {
    const a = assessPoint(point({ gfs_seamless: { wind_gusts_10m: flat(48, 70) } }), at(9), fetched, TH);
    expect(a.gust.max).toBe(70);
    expect(a.gust.median).toBe(20);
    expect(a.level).toBe(3);
    expect(a.hazards[0].type).toBe('gust');
    expect(a.lowConf).toBe(true);
    expect(a.lowConfReasons.join()).toContain('משבים');
  });
  it('wind chill: מינוס 16 עם רוח 45 קמ"ש היא אזהרה', () => {
    const cold = Object.fromEntries(MODELS.map((m) => [m, { temperature_2m: flat(48, -16), wind_speed_10m: flat(48, 45), wind_gusts_10m: flat(48, 35) }]));
    const a = assessPoint(point(cold), at(9), fetched, TH);
    expect(Math.round(a.windChill.min!)).toBe(-29);
    expect(a.hazards.find((h) => h.type === 'cold')!.level).toBe(2);
  });
  it('עומס חום: 36 מעלות עם טמפרטורה לחה 24 נותנים מדד 30, סכנה', () => {
    const hot = Object.fromEntries(MODELS.map((m) => [m, { temperature_2m: flat(48, 36), wet_bulb_temperature_2m: flat(48, 24) }]));
    const a = assessPoint(point(hot), at(13), fetched, TH);
    expect(a.heat.max).toBe(30);
    expect(a.hazards.find((h) => h.type === 'heat')!.level).toBe(3);
  });
  it('עומס חום כשאין טמפרטורה לחה: מחושב מלחות', () => {
    const hot = Object.fromEntries(MODELS.map((m) => [m, { temperature_2m: flat(48, 34), wet_bulb_temperature_2m: flat(48, null), relative_humidity_2m: flat(48, 50) }]));
    const a = assessPoint(point(hot), at(13), fetched, TH);
    expect(a.heat.max).toBeGreaterThan(29);
    expect(a.heat.max).toBeLessThan(31);
  });
  it('סופת רעמים: מודל אחד הוא אזהרה, שניים הם סכנה', () => {
    const code = flat(48, 1); code[9] = 95;
    const one = assessPoint(point({ icon_seamless: { weather_code: code } }), at(9), fetched, TH);
    expect(one.hazards[0]).toMatchObject({ type: 'thunder', level: 2 });
    const two = assessPoint(point({ icon_seamless: { weather_code: code }, gfs_seamless: { weather_code: code } }), at(8.5), fetched, TH);
    expect(two.hazards[0]).toMatchObject({ type: 'thunder', level: 3 });
    expect(two.thunderModels.length).toBe(2);
  });
  it('CAPE גבוה נספר רק כשיש משקעים בתחזית', () => {
    const dry = assessPoint(point({ gfs_seamless: { cape: flat(48, 3000) } }), at(9), fetched, TH);
    expect(dry.hazards.some((h) => h.type === 'thunder')).toBe(false);
    const wet = assessPoint(point({ gfs_seamless: { cape: flat(48, 3000), precipitation: flat(48, 1) } }), at(9), fetched, TH);
    expect(wet.hazards.find((h) => h.type === 'thunder')!.level).toBe(2);
  });
  it('שלג אינו נספר גם כגשם', () => {
    const snowy = Object.fromEntries(MODELS.map((m) => [m, { precipitation: flat(48, 2.1), snowfall: flat(48, 3), temperature_2m: flat(48, -4) }]));
    const a = assessPoint(point(snowy), at(9), fetched, TH);
    expect(a.hazards.find((h) => h.type === 'snow')!.level).toBe(3);
    expect(a.hazards.some((h) => h.type === 'rain')).toBe(false);
  });
  it('טווח מעל 5 ימים: ודאות נמוכה', () => {
    const a = assessPoint(point(), at(9), at(9) - 6 * 86400000, TH);
    expect(a.lowConf).toBe(true);
    expect(a.lowConfReasons[0]).toContain('6 ימים');
  });
  it('פער טמפרטורה גדול בין המודלים: ודאות נמוכה', () => {
    const a = assessPoint(point({ icon_seamless: { temperature_2m: flat(48, 26) } }), at(9), fetched, TH);
    expect(a.lowConf).toBe(true);
  });
  it('מודל שלא מחזיר משתנה (למשל UV ב-ECMWF) אינו נספר ואינו מומצא', () => {
    const a = assessPoint(point({ ecmwf_ifs025: { uv_index: flat(48, null), freezing_level_height: flat(48, null) } }), at(9), fetched, TH);
    expect(a.uv.n).toBe(2);
    expect(a.uv.byModel.ecmwf_ifs025).toBeNull();
    expect(a.freezing.n).toBe(2);
  });
  it('שעת הגעה מחוץ לטווח התחזית: חסר, לא "תקין"', () => {
    const a = assessPoint(point(), at(200), fetched, TH);
    expect(a.missing).toBe(true);
    expect(a.temp.median).toBeNull();
    expect(summarize([a], 'Asia/Jerusalem')).toContain('אין נתוני תחזית');
  });
  it('תחזית חלקית מצוינת במשפט הסיכום', () => {
    const s = summarize([assessPoint(point(), at(9), fetched, TH), assessPoint(point(), at(300), fetched, TH)], 'Asia/Jerusalem');
    expect(s).toContain('לחלק מהמסלול אין נתוני תחזית');
  });
});

describe('משפט הסיכום: מה, איפה ומתי', () => {
  it('רוח חזקה בקטע אחד של המסלול', () => {
    const windy = Object.fromEntries(MODELS.map((m) => [m, { wind_gusts_10m: flat(48, 72) }]));
    const forecast: Forecast = {
      fetchedAt: fetched, models: MODELS, modelRuns: {},
      points: [point({}, { distM: 0 }), point({}, { distM: 2000 }), point(windy, { distM: 12000 }), point(windy, { distM: 14000 }), point({}, { distM: 16000 })],
    };
    const depart = localToUtc(2026, 7, 10, 6, 0, 'Asia/Jerusalem');
    const a = assess(forecast, (d) => depart + (d / 4000) * 3600000, TH, 'Asia/Jerusalem');
    expect(a.level).toBe(3);
    expect(a.summary).toBe('סכנה: משבי רוח עד 72 קמ"ש בק"מ 12–14, יום ו׳ 10.7 בין 09:00 ל-09:30.');
  });
  it('נקודה בודדת, ובעיה נוספת מוזכרת', () => {
    const code = flat(48, 1); code[6] = 96;
    const storm = Object.fromEntries(MODELS.map((m) => [m, { weather_code: code, precipitation: flat(48, 4) }]));
    const forecast: Forecast = { fetchedAt: fetched, models: MODELS, modelRuns: {}, points: [point({}, { distM: 0 }), point(storm, { distM: 9000 })] };
    const depart = Date.UTC(2026, 6, 10, 3);
    const a = assess(forecast, (d) => depart + (d / 4000) * 3600000, TH, 'UTC');
    expect(a.summary).toBe('סכנה: סיכון לסופת רעמים בק"מ 9, יום ו׳ 10.7 בסביבות 05:15. בנוסף: גשם.');
  });
});

describe('אלברוס (43.35, 42.44, 5,642 מ\'): השוואת מודלים ורוח בפסגה', () => {
  const n = 48;
  const elbrus = point(
    {
      ecmwf_ifs025: { temperature_2m: flat(n, -19), wind_speed_10m: flat(n, 45), wind_gusts_10m: flat(n, 70), uv_index: flat(n, null), freezing_level_height: flat(n, null) },
      gfs_seamless: { temperature_2m: flat(n, -22), wind_speed_10m: flat(n, 52), wind_gusts_10m: flat(n, 85), freezing_level_height: flat(n, 3400), uv_index: flat(n, 9) },
      icon_seamless: { temperature_2m: flat(n, -17), wind_speed_10m: flat(n, 38), wind_gusts_10m: flat(n, 58), freezing_level_height: flat(n, 3650), uv_index: flat(n, 10) },
    },
    { lat: 43.35, lon: 42.44, ele: 5642, isPeak: true, levels: [600, 500, 400, 300] },
  );
  const lv = (gph: number[], temp: number[], ws: number[], wd: number[]) => {
    const o: Record<string, (number | null)[]> = {};
    [600, 500, 400, 300].forEach((l, i) => {
      o[`geopotential_height_${l}hPa`] = flat(n, gph[i]);
      o[`temperature_${l}hPa`] = flat(n, temp[i]);
      o[`wind_speed_${l}hPa`] = flat(n, ws[i]);
      o[`wind_direction_${l}hPa`] = flat(n, wd[i]);
    });
    return o;
  };
  elbrus.levelData = {
    ecmwf_ifs025: lv([4300, 5700, 7300, 9300], [-9, -19, -31, -45], [40, 62, 95, 130], [270, 275, 280, 285]),
    gfs_seamless: lv([4280, 5640, 7250, 9250], [-10, -21, -33, -47], [48, 78, 110, 140], [265, 270, 275, 280]),
    icon_seamless: lv([4320, 5720, 7330, 9320], [-8, -18, -30, -44], [36, 55, 88, 125], [280, 285, 290, 290]),
  };
  const a = assessPoint(elbrus, at(8), fetched, TH);

  it('שלושת המודלים מוצגים זה לצד זה', () => {
    expect(a.temp.byModel).toEqual({ ecmwf_ifs025: -19, gfs_seamless: -22, icon_seamless: -17 });
    expect(a.temp.median).toBe(-19);
    expect(a.gust.byModel.gfs_seamless).toBe(85);
    expect(a.freezing.byModel.ecmwf_ifs025).toBeNull();
    expect(a.freezing.median).toBe(3525);
  });
  it('רוח וטמפרטורה בגובה הפסגה מאינטרפולציה לפי geopotential height', () => {
    // ECMWF: הפסגה 58 מ' מתחת לרמת 500 hPa, בין 600 ל-500
    const f = (5642 - 4300) / (5700 - 4300);
    expect(a.summit!.ecmwf_ifs025!.between).toEqual([600, 500]);
    expect(a.summit!.ecmwf_ifs025!.windSpeed).toBeCloseTo(40 + f * 22, 6);
    expect(a.summit!.ecmwf_ifs025!.temp).toBeCloseTo(-9 + f * -10, 6);
    // GFS: הפסגה 2 מ' מעל רמת 500 hPa, בין 500 ל-400
    expect(a.summit!.gfs_seamless!.between).toEqual([500, 400]);
    expect(a.summit!.gfs_seamless!.windSpeed).toBeCloseTo(78 + (2 / 1610) * 32, 6);
    expect(a.summitWind!.n).toBe(3);
    expect(Math.round(a.summitWind!.max!)).toBe(78);
    expect(Math.round(a.summitWind!.min!)).toBe(54);
  });
  it('סכנה בגלל רוח וקור, וודאות נמוכה בגלל הפער במשבים', () => {
    expect(a.level).toBe(3);
    expect(a.hazards.find((h) => h.type === 'gust')!.value).toBe(85);
    const cold = a.hazards.find((h) => h.type === 'cold')!;
    expect(cold.value).toBeLessThan(-36);
    expect(cold.level).toBeGreaterThanOrEqual(2);
    expect(a.lowConf).toBe(true);
  });
});

describe('משיכת התחזית ומקור שנופל', () => {
  const pts: FetchPoint[] = [
    { distM: 0, lat: 43.3, lon: 42.5, ele: 3800, isPeak: false },
    { distM: 6000, lat: 43.35, lon: 42.44, ele: 5642, isPeak: true },
  ];
  const now = Date.UTC(2026, 6, 9, 12);
  const opt = { models: MODELS, startMs: Date.UTC(2026, 6, 10, 2), endMs: Date.UTC(2026, 6, 10, 14), peakLevelsMinEle: 1500, now };
  const hourly = (vars: string[]) => {
    const h: Record<string, unknown> = { time: hours(24) };
    for (const v of vars) for (const m of MODELS) h[`${v}_${m}`] = flat(24, 1);
    return h;
  };
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

  it('בקשה אחת לכל הנקודות, בקשת רמות לחץ לפסגה, וזמני ריצת מודלים', async () => {
    const urls: string[] = [];
    const f = await fetchForecast(pts, {
      ...opt,
      fetchFn: (u) => {
        urls.push(u);
        if (u.includes('meta.json')) return json({ last_run_initialisation_time: 1783555200 });
        if (u.includes('hPa')) return json({ hourly: hourly(['temperature_500hPa', 'geopotential_height_500hPa']) });
        return json([{ hourly: hourly(SURFACE_VARS) }, { hourly: hourly(SURFACE_VARS) }]);
      },
    });
    expect(urls.filter((u) => u.includes('/v1/forecast')).length).toBe(2);
    expect(urls[1]).toContain('geopotential_height_500hPa');
    expect(urls[1]).toContain('latitude=43.35000&');
    expect(f.points.length).toBe(2);
    expect(f.points[1].levels).toEqual([600, 500, 400, 300]);
    expect(f.points[0].levels).toBeUndefined();
    expect(f.models.sort()).toEqual(MODELS.slice().sort());
    expect(f.modelRuns.gfs_seamless).toBe(1783555200);
    expect(f.fetchedAt).toBe(now);
  });
  it('אין רשת: שגיאה ברורה, לא תחזית ריקה', async () => {
    await expect(fetchForecast(pts, { ...opt, fetchFn: () => Promise.reject(new TypeError('Failed to fetch')) })).rejects.toMatchObject({ kind: 'network' });
  });
  it('מכסה מוצתה (429)', async () => {
    await expect(fetchForecast(pts, { ...opt, fetchFn: () => json({ error: true, reason: 'Daily API request limit exceeded.' }, 429) })).rejects.toMatchObject({ kind: 'rate' });
  });
  it('שגיאת API מועברת עם הסיבה', async () => {
    const p = fetchForecast(pts, { ...opt, fetchFn: () => json({ error: true, reason: 'Invalid model' }, 400) });
    await expect(p).rejects.toBeInstanceOf(ForecastError);
    await expect(p).rejects.toThrow(/Invalid model/);
  });
  it('תשובה שאינה JSON או חסרת נתונים שעתיים', async () => {
    await expect(fetchForecast(pts, { ...opt, fetchFn: () => Promise.resolve(new Response('<html>502</html>', { status: 200 })) })).rejects.toMatchObject({ kind: 'api' });
    await expect(fetchForecast(pts, { ...opt, fetchFn: () => json([{}, {}]) })).rejects.toThrow(/חסרים נתונים שעתיים/);
  });
  it('רמות הלחץ נכשלו: התחזית בגובה הקרקע נשמרת והפסגה בלי ערכים', async () => {
    const f = await fetchForecast(pts, {
      ...opt,
      fetchFn: (u) => (u.includes('hPa') ? json({ error: true, reason: 'x' }, 500) : u.includes('meta.json') ? json({}, 404) : json([{ hourly: hourly(SURFACE_VARS) }, { hourly: hourly(SURFACE_VARS) }])),
    });
    expect(f.points[1].levelData).toBeUndefined();
    expect(f.modelRuns.gfs_seamless).toBeNull();
  });
  it('טיול מעבר לטווח התחזית או בעבר', async () => {
    const far = { ...opt, startMs: now + 20 * 86400000, endMs: now + 21 * 86400000, fetchFn: () => json({}) };
    await expect(fetchForecast(pts, far)).rejects.toMatchObject({ kind: 'range' });
    const past = { ...opt, startMs: now - 5 * 86400000, endMs: now - 4 * 86400000, fetchFn: () => json({}) };
    await expect(fetchForecast(pts, past)).rejects.toMatchObject({ kind: 'range' });
  });
});
