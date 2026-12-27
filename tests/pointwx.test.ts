import { describe, expect, it } from 'vitest';
import { fetchPointWx, wxTimes } from '../src/pointwx';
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
    }
    const fetchFn = async () => new Response(JSON.stringify({ latitude: 32.9, longitude: 35.7, elevation: 300, hourly }), { status: 200 });
    const w = await fetchPointWx(32.9, 35.7, 300, DEFAULT_SETTINGS, now, fetchFn as any);
    expect(w.tz).toBe('Asia/Jerusalem');
    expect(w.rows[0].missing).toBe(false);
    expect(w.rows[0].temp.median).toBe(12);
    expect(w.rows.at(-1)!.missing).toBe(true); // אחרי 29 שעות אין נתונים בתשובה
  });
  it('fails loudly when the source fails', async () => {
    const fetchFn = async () => new Response('{}', { status: 500 });
    await expect(fetchPointWx(32.9, 35.7, null, DEFAULT_SETTINGS, Date.now(), fetchFn as any)).rejects.toThrow();
  });
});
