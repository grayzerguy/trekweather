import { describe, expect, it } from 'vitest';
import { imsView, normalizeUrl, type AlertsData } from '../src/alerts';

const NOW = Date.UTC(2026, 11, 24, 10);
const item = (id: string, text: string) => ({ id, title: text, text, pub: null, link: '' });
const data = (over: Partial<AlertsData['ims']> = {}, feeds: AlertsData['ims']['feeds'] = []): AlertsData => ({
  now: NOW,
  ims: { lastOk: NOW - 5 * 60000, lastAttempt: NOW, error: null, link: '', credit: '', feeds, ...over },
  rtg: { status: 'blocked', detail: '', lastOk: null, lastAttempt: null, link: '', items: [] },
  push: { areas: [], types: [], pending: 0, lastDaily: '' },
});
const feed = (area: string, type: string, items = [] as ReturnType<typeof item>[], error: string | null = null) => ({ area, type, build: null, readAt: NOW, error, items });

describe('תצוגת אזהרות השמ"ט', () => {
  it('נקרא לאחרונה ובלי פריטים: ok, עם זמן הקריאה (לא "אין אזהרות" בלי זמן)', () => {
    const v = imsView(data({}, [feed('south', 'flood')]), NOW);
    expect(v).toMatchObject({ state: 'ok', asOf: NOW - 5 * 60000, active: [] });
  });
  it('מקור שלא נקרא 45 דקות, או מעולם: לא ok', () => {
    expect(imsView(data({ lastOk: NOW - 50 * 60000 }), NOW).state).toBe('stale');
    expect(imsView(data({ lastOk: null }), NOW).state).toBe('never');
  });
  it('ערוץ בתקלה: partial, עם שם הערוץ', () => {
    const v = imsView(data({ error: 'south/flood: HTTP 503' }, [feed('south', 'flood', [], 'HTTP 503'), feed('north', 'flood')]), NOW);
    expect(v.state).toBe('partial');
    expect(v.failedFeeds).toEqual(['שיטפונות, דרום']);
  });
  it('אותה אזהרה בכמה ערוצים מוצגת פעם אחת', () => {
    const a = item('x', 'אזהרה צהובה על רוחות');
    const v = imsView(data({}, [feed('center', 'storm', [a]), feed('north', 'storm', [a]), feed('country', 'general', [a]), feed('south', 'flood', [item('y', 'אזהרה כתומה על שיטפונות')])]), NOW);
    expect(v.active.length).toBe(2);
    expect(v.active[0].area).toBe('center,north');
  });
  it('כתובת השירות: רק https, בלי נתיב', () => {
    expect(normalizeUrl(' trekweather-alerts.example.workers.dev/alerts ')).toBe('https://trekweather-alerts.example.workers.dev');
    expect(normalizeUrl('http://x.workers.dev')).toBeNull();
    expect(normalizeUrl('https://evil.example')).toBeNull();
    expect(normalizeUrl('שלום')).toBeNull();
  });
});
