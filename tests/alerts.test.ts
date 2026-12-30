// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { alertLevel, alertPush, cleanText, diffFeed, FeedError, israelClock, parseRss, robotsAllows, staleTransition, type Item } from '../worker/src/logic';
import worker from '../worker/src/index';

const fx = (n: string) => readFileSync(resolve(__dirname, 'fixtures', n), 'utf8');
const item = (id: string, text: string): Item => ({ id, title: text, text, pub: null, link: '' });

describe('קריאת RSS של השירות המטאורולוגי', () => {
  it('ערוץ אמיתי עם אזהרה: עברית מפוענחת, HTML מוסר', () => {
    const r = parseRss(fx('ims-general.xml'));
    expect(r.items.length).toBe(1);
    expect(r.items[0].title).toMatch(/^רוחות עודכן ב-24\/12/);
    expect(r.items[0].text).toMatch(/אזהרה צהובה על רוחות חזקות/);
    expect(r.items[0].text).not.toMatch(/[<>]|&#/);
    expect(r.items[0].pub).toBe(Date.UTC(2026, 11, 24, 7, 33));
    expect(r.build).toBe(Date.UTC(2026, 11, 24, 8, 0));
    expect(alertLevel(r.items[0].text)).toBe(1);
  });
  it('ערוץ ריק הוא תשובה תקינה בלי פריטים', () => {
    expect(parseRss(fx('ims-empty.xml')).items).toEqual([]);
  });
  it('דף שגיאה או HTML אינו "אין אזהרות" אלא תקלה', () => {
    expect(() => parseRss('<html><body>503 Service Unavailable</body></html>')).toThrow(FeedError);
    expect(() => parseRss('')).toThrow(FeedError);
  });
  it('CDATA וישויות', () => {
    expect(cleanText('<![CDATA[<b>סגור</b> &amp; חסום]]>')).toBe('סגור & חסום');
  });
});

describe('מה השתנה בערוץ', () => {
  const yellow = item('a', 'אזהרה צהובה על שיטפונות');
  it('חדשה, כפילות, החמרה, הארכה, עדכון וביטול', () => {
    expect(diffFeed([], [yellow]).map((e) => e.kind)).toEqual(['new']);
    expect(diffFeed([yellow], [yellow])).toEqual([]);
    expect(diffFeed([yellow], [item('b', 'אזהרה כתומה על שיטפונות')]).map((e) => e.kind)).toEqual(['escalated']);
    expect(diffFeed([yellow], [item('c', 'הארכת אזהרה צהובה על שיטפונות עד 20:00')]).map((e) => e.kind)).toEqual(['extended']);
    expect(diffFeed([yellow], [item('d', 'עדכון: אזהרה צהובה על שיטפונות')]).map((e) => e.kind)).toEqual(['updated']);
    expect(diffFeed([yellow], []).map((e) => e.kind)).toEqual(['cancelled']);
    expect(diffFeed([], [])).toEqual([]);
  });
  it('נוסח הפוש: מקור, קרדיט, וביטול שאינו "בטוח"', () => {
    const p = alertPush('south', 'flood', { kind: 'new', item: yellow });
    expect(p.title).toBe('אזהרה חדשה: שיטפונות, דרום');
    expect(p.message).toMatch(/מקור: השירות המטאורולוגי/);
    expect(p.priority).toBe(5);
    const c = alertPush('south', 'flood', { kind: 'cancelled', item: yellow });
    expect(c.message).toMatch(/אינו אישור שהשטח בטוח/);
  });
});

describe('כלים', () => {
  it('robots.txt', () => {
    const r = 'User-agent: *\nDisallow: /wp-admin/\nAllow: /wp-admin/admin-ajax.php\n\nUser-agent: BadBot\nDisallow: /';
    expect(robotsAllows(r, '/category/newsflash/feed/')).toBe(true);
    expect(robotsAllows(r, '/wp-admin/x')).toBe(false);
    expect(robotsAllows(r, '/wp-admin/admin-ajax.php')).toBe(true);
    expect(robotsAllows('User-agent: *\nDisallow: /', '/category/newsflash/feed/')).toBe(false);
    expect(robotsAllows('User-agent: *\nDisallow: /*/feed/', '/category/newsflash/feed/')).toBe(false);
  });
  it('שעון ישראל, כולל שעון קיץ', () => {
    expect(israelClock(Date.UTC(2026, 11, 24, 5, 30))).toEqual({ date: '2026-12-24', hour: 7 });
    expect(israelClock(Date.UTC(2026, 6, 1, 21, 30))).toEqual({ date: '2026-07-02', hour: 0 });
  });
  it('מקור שלא נקרא שעתיים: הודעה אחת, ואחת על החזרה', () => {
    const t0 = 1e12, H = 3600000;
    expect(staleTransition(t0, t0, null, t0 + H).push).toBeNull();
    const s = staleTransition(t0, t0, null, t0 + 2.1 * H);
    expect(s.push).toBe('stale');
    expect(staleTransition(t0, t0, s.notifiedAt, t0 + 3 * H).push).toBeNull();
    expect(staleTransition(t0 + 3.5 * H, t0, s.notifiedAt, t0 + 3.5 * H)).toEqual({ push: 'recovered', notifiedAt: null });
    // מקור שמעולם לא נקרא: הספירה מתחילה מההפעלה הראשונה
    expect(staleTransition(null, t0, null, t0 + 2.5 * H).push).toBe('stale');
  });
});

// ה-Worker כולו, מול רשת מדומה
describe('Worker: ריצה מתוזמנת', () => {
  const T0 = Date.UTC(2026, 11, 24, 3, 0); // 05:00 בישראל, לפני הבדיקה היומית
  let kv: Map<string, string>, pushes: any[], feeds: Record<string, string | number>, stamp: Record<string, string>, rtg: { robots: number | string; feed: number | string }, ntfyOk: boolean, calls: string[];
  const env = () => ({
    STATE: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => void kv.set(k, v) },
    NTFY_TOPIC: 'secret-topic', APP_KEY: 'k'.repeat(32), ALLOWED_ORIGIN: 'https://grayzerguy.github.io', CONTACT_URL: 'https://example.org', PUSH_AREAS: 'south,country', PUSH_TYPES: 'flood,general',
  });
  const empty = fx('ims-empty.xml');
  const feedXml = (id: string, text: string) => `<rss version="2.0"><channel><title>x</title><lastBuildDate>Thu, 24 Dec 2026 08:00:00 GMT</lastBuildDate><item><guid>${id}</guid><title>${text}</title><description>&lt;p&gt;${text}&lt;/p&gt;</description></item></channel></rss>`;
  const tick = async (ms: number) => {
    vi.setSystemTime(ms);
    let p: Promise<unknown> = Promise.resolve();
    await worker.scheduled(null, env(), { waitUntil: (x) => (p = x) });
    await p;
  };
  const body = (v: number | string) => (typeof v === 'number' ? new Response('nope', { status: v }) : new Response(v));

  beforeEach(() => {
    vi.useFakeTimers();
    kv = new Map(); pushes = []; calls = []; ntfyOk = true;
    feeds = { 'south/flood': empty, 'country/general': empty, 'north/flood': empty };
    stamp = { 'south/flood': '1', 'country/general': '1', 'north/flood': '1' };
    rtg = { robots: 403, feed: 403 };
    vi.stubGlobal('fetch', async (input: any, init?: any) => {
      const url = String(input);
      calls.push(url.replace(/\?t=\d+/, ''));
      if (url.startsWith('https://ntfy.sh')) { if (!ntfyOk) return new Response('', { status: 500 }); pushes.push(JSON.parse(init.body)); return new Response('{}'); }
      if (url.includes('/he/rss_data')) {
        const alert: any = {};
        for (const k of Object.keys(feeds)) { const [a, t] = k.split('/'); (alert[a] ??= {})[t] = { file_path: `/sites/default/files/ims_data/rss/alert/rssAlert_${t}_${a}_he.xml`, datetime: stamp[k] }; }
        return new Response(JSON.stringify({ data: { alert } }));
      }
      const m = /rssAlert_(\w+?)_(\w+?)_he\.xml/.exec(url);
      if (m) return body(feeds[`${m[2]}/${m[1]}`]);
      if (url.endsWith('/robots.txt')) return body(rtg.robots);
      if (url.includes('/category/newsflash/feed/')) return body(rtg.feed);
      return new Response('', { status: 404 });
    });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const set = (k: string, xml: string | number) => { feeds[k] = xml; stamp[k] = String(Number(stamp[k]) + 1); };
  const titles = () => pushes.map((p) => p.title).filter((t) => !t.includes('בדיקה יומית'));

  it('אזהרה חדשה נשלחת פעם אחת, לאזור שנבחר בלבד, ואחריה החמרה וביטול', async () => {
    await tick(T0);
    expect(titles()).toEqual(['מבזקי רט"ג אינם נקראים אוטומטית']);
    pushes.length = 0;
    set('south/flood', feedXml('a1', 'אזהרה צהובה על שיטפונות במדבר יהודה'));
    set('north/flood', feedXml('n1', 'אזהרה צהובה על שיטפונות בגליל'));
    await tick(T0 + 600000);
    expect(titles()).toEqual(['אזהרה חדשה: שיטפונות, דרום']);
    expect(pushes[0].topic).toBe('secret-topic');
    expect(pushes[0].message).toMatch(/מדבר יהודה[\s\S]*מקור: השירות המטאורולוגי/);
    await tick(T0 + 1200000);
    await tick(T0 + 1800000);
    expect(pushes.length).toBe(1); // בלי כפילויות
    set('south/flood', feedXml('a2', 'אזהרה אדומה על שיטפונות במדבר יהודה'));
    await tick(T0 + 2400000);
    set('south/flood', empty);
    await tick(T0 + 3000000);
    expect(titles().slice(1)).toEqual(['החמרה: שיטפונות, דרום', 'אזהרה הוסרה: שיטפונות, דרום']);
  });

  it('אותה אזהרה בשני ערוצים, עם מזהה שונה ובריצות שונות, נשלחת פעם אחת; אזהרה אחרת כן נשלחת', async () => {
    feeds['south/general'] = empty; stamp['south/general'] = '1';
    set('country/general', feedXml('g0', 'אזהרה צהובה על רוחות חזקות'));
    await tick(T0);
    pushes.length = 0;
    const T = 'עדכון: אזהרה צהובה על סופות רעמים וברקים בדרום מישור החוף ב-30/12 מ-06 עד 10';
    set('south/general', feedXml('s1', T));
    await tick(T0 + 600000);
    expect(titles()).toEqual(['אזהרה חדשה: כללי, דרום']);
    set('country/general', feedXml('g1', T + '  '));
    await tick(T0 + 1800000);
    expect(titles()).toEqual(['אזהרה חדשה: כללי, דרום']);
    set('country/general', feedXml('g2', 'עדכון: אזהרה כתומה על סופות רעמים וברקים בדרום מישור החוף'));
    await tick(T0 + 2400000);
    expect(titles().length).toBe(2);
  });
  it('קובץ שלא השתנה אינו נמשך שוב', async () => {
    await tick(T0);
    calls.length = 0;
    await tick(T0 + 600000);
    expect(calls.filter((c) => c.includes('rssAlert'))).toEqual([]);
    expect(calls.filter((c) => c.includes('rss_data')).length).toBe(1);
  });

  it('תקלה בקריאה אינה מבטלת אזהרה, ואחרי שעתיים נשלחת הודעת תקלה אחת', async () => {
    set('south/flood', feedXml('a1', 'אזהרה צהובה על שיטפונות'));
    await tick(T0);
    pushes.length = 0;
    set('south/flood', 503);
    for (let i = 1; i <= 14; i++) await tick(T0 + i * 600000);
    expect(titles()).toEqual(['תקלה: אזהרות השירות המטאורולוגי לא נקראו שעתיים']);
    const s = JSON.parse(kv.get('state')!);
    expect(s.ims.feeds['south/flood'].items.length).toBe(1);
    expect(s.ims.feeds['south/flood'].error).toBe('HTTP 503');
    set('south/flood', feedXml('a1', 'אזהרה צהובה על שיטפונות'));
    await tick(T0 + 15 * 600000);
    expect(titles()).toEqual(['תקלה: אזהרות השירות המטאורולוגי לא נקראו שעתיים', 'חזר לפעול: אזהרות השירות המטאורולוגי']);
  });

  it('פוש שנכשל נשמר ונשלח בריצה הבאה, פעם אחת', async () => {
    await tick(T0);
    pushes.length = 0;
    ntfyOk = false;
    set('south/flood', feedXml('a1', 'אזהרה צהובה על שיטפונות'));
    await tick(T0 + 600000);
    expect(pushes.length).toBe(0);
    ntfyOk = true;
    await tick(T0 + 1200000);
    await tick(T0 + 1800000);
    expect(titles()).toEqual(['אזהרה חדשה: שיטפונות, דרום']);
  });

  it('רט"ג חסום: לא נקרא הפיד, אין ניסיונות חוזרים באותו יום, והודעה אחת', async () => {
    for (let i = 0; i < 8; i++) await tick(T0 + i * 600000);
    expect(calls.filter((c) => c.includes('parks.org.il'))).toEqual(['https://www.parks.org.il/robots.txt']);
    expect(titles().filter((t) => t.includes('רט"ג'))).toEqual(['מבזקי רט"ג אינם נקראים אוטומטית']);
    expect(JSON.parse(kv.get('state')!).rtg.status).toBe('blocked');
  });

  it('רט"ג פתוח: לכל היותר קריאה אחת ב-30 דקות, ומבזק חדש נשלח פעם אחת', async () => {
    rtg = { robots: 'User-agent: *\nDisallow: /wp-admin/', feed: feedXml('f1', 'שמורת עין גדי סגורה') };
    await tick(T0);
    expect(pushes.length).toBe(0); // מה שכבר היה בעמוד בהפעלה אינו "מבזק חדש"
    rtg.feed = `<rss version="2.0"><channel><item><guid>f2</guid><title>נחל דרגה סגור עקב שיטפונות</title><link>https://www.parks.org.il/x</link></item><item><guid>f1</guid><title>שמורת עין גדי סגורה</title></item></channel></rss>`;
    for (let i = 1; i <= 6; i++) await tick(T0 + i * 600000);
    expect(calls.filter((c) => c.includes('newsflash')).length).toBe(3); // 0, 30 ו-60 דקות
    expect(pushes.map((p) => p.message.split('\n')[0])).toEqual(['נחל דרגה סגור עקב שיטפונות']);
  });

  it('בדיקה יומית פעם ביום, אחרי 07:00 בישראל', async () => {
    await tick(T0);
    await tick(T0 + 2 * 3600000 + 600000);
    await tick(T0 + 3 * 3600000);
    expect(pushes.filter((p) => p.title.includes('בדיקה יומית')).length).toBe(1);
  });

  it('נקודת הקצה לאפליקציה: דורשת מפתח, מחזירה מצב עם תקלות גלויות', async () => {
    set('south/flood', feedXml('a1', 'אזהרה צהובה על שיטפונות'));
    await tick(T0);
    const call = (path: string, key?: string, method = 'GET') => worker.fetch(new Request('https://w.example' + path, { method, headers: { Origin: 'https://grayzerguy.github.io', ...(key ? { Authorization: 'Bearer ' + key } : {}) } }), env());
    expect((await call('/alerts')).status).toBe(401);
    expect((await call('/alerts', 'wrong')).status).toBe(401);
    const res = await call('/alerts', 'k'.repeat(32));
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://grayzerguy.github.io');
    const j: any = await res.json();
    expect(j.ims.feeds.find((f: any) => f.area === 'south' && f.type === 'flood').items[0].title).toMatch(/צהובה/);
    expect(j.rtg.status).toBe('blocked');
    expect(JSON.stringify(j)).not.toContain('secret-topic');
    expect((await call('/alerts', undefined, 'OPTIONS')).status).toBe(204);
    const noKey = await worker.fetch(new Request('https://w.example/alerts'), { ...env(), APP_KEY: undefined } as any);
    expect(noKey.status).toBe(503);
  });
});
