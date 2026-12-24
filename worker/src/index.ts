/**
 * TrekWeather alerts: Cloudflare Worker שקורא כל 10 דקות את אזהרות השירות המטאורולוגי ואת מבזקי רשות הטבע והגנים,
 * שולח פוש דרך ntfy כשמשהו משתנה, ומגיש לאפליקציה את המצב האחרון.
 * אין כאן מיקומים של המשתמש. הסודות (NTFY_TOPIC, APP_KEY) מוזנים בלוח הבקרה ואינם ב-repo.
 */
import { alertPush, AREA_NAMES, diffFeed, FeedError, IMS_CREDIT, IMS_LINK, israelClock, parseRss, robotsAllows, RTG_LINK, staleTransition, TYPE_NAMES, type Item, type Push } from './logic';

interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}
interface Env {
  STATE: KV;
  NTFY_TOPIC?: string;
  APP_KEY?: string;
  NTFY_SERVER?: string;
  /** אזורים וסוגים שעליהם נשלח פוש, מופרדים בפסיק */
  PUSH_AREAS?: string;
  PUSH_TYPES?: string;
  ALLOWED_ORIGIN?: string;
  CONTACT_URL?: string;
  DAILY_TEST_HOUR?: string;
}

const IMS = 'https://ims.gov.il';
const IMS_INDEX = IMS + '/he/rss_data';
const RTG = 'https://www.parks.org.il';
const RTG_FEED_PATH = '/category/newsflash/feed/';
const RTG_INTERVAL_MS = 30 * 60000;
const DAY_MS = 86400000;

interface Feed { path: string; stamp: string; items: Item[]; build: number | null; readAt: number | null; error: string | null }
type RtgStatus = 'unknown' | 'ok' | 'blocked' | 'disallowed' | 'no-feed' | 'error';
interface State {
  v: 1;
  firstRun: number;
  ims: { lastOk: number | null; lastAttempt: number | null; error: string | null; feeds: Record<string, Feed> };
  rtg: { status: RtgStatus; detail: string; lastOk: number | null; lastAttempt: number | null; robotsAt: number | null; allowed: boolean | null; items: Item[]; notifiedStatus: RtgStatus | null };
  stale: { ims: number | null; rtg: number | null };
  lastDaily: string;
  outbox: Push[];
  /** מפתחות של אזהרות שכבר נשלחו, כדי שאזהרה שמופיעה בכמה ערוצים תישלח פעם אחת */
  recent: string[];
}

const fresh = (now: number): State => ({
  v: 1, firstRun: now,
  ims: { lastOk: null, lastAttempt: null, error: null, feeds: {} },
  rtg: { status: 'unknown', detail: '', lastOk: null, lastAttempt: null, robotsAt: null, allowed: null, items: [], notifiedStatus: null },
  stale: { ims: null, rtg: null }, lastDaily: '', outbox: [], recent: [],
});

async function load(env: Env, now: number): Promise<State> {
  try {
    const s = JSON.parse((await env.STATE.get('state')) ?? 'null');
    if (s?.v === 1) return { ...s, recent: s.recent ?? [] };
  } catch { /* מצב פגום: מתחילים מחדש */ }
  return fresh(now);
}

const list = (v: string | undefined, def: string) => (v ?? def).split(',').map((s) => s.trim()).filter(Boolean);
const ua = (env: Env) => `TrekWeather-alerts/1.0 (personal non-commercial hiking app; ${env.CONTACT_URL ?? 'no contact set'})`;

async function get(url: string, env: Env, accept: string): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    return await fetch(url, { headers: { 'User-Agent': ua(env), Accept: accept, 'Cache-Control': 'no-cache' }, signal: ctl.signal, redirect: 'follow' });
  } finally {
    clearTimeout(timer);
  }
}

type Queue = (p: Push, dedupKey?: string) => void;

async function readIms(s: State, env: Env, now: number, queue: Queue): Promise<void> {
  s.ims.lastAttempt = now;
  const pushAreas = list(env.PUSH_AREAS, 'south,center,north,country');
  const pushTypes = list(env.PUSH_TYPES, 'flood,storm,general');
  let index: any;
  try {
    const res = await get(`${IMS_INDEX}?t=${now}`, env, 'application/json');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    index = (await res.json() as any)?.data?.alert;
    if (!index || typeof index !== 'object') throw new Error('no alert section in index');
  } catch (e) {
    s.ims.error = 'index: ' + (e as Error).message;
    return;
  }
  const errors: string[] = [];
  const jobs: Promise<void>[] = [];
  for (const [area, types] of Object.entries(index as Record<string, Record<string, any>>)) {
    if (!(area in AREA_NAMES)) continue;
    for (const [type, meta] of Object.entries(types ?? {})) {
      const path = String(meta?.file_path ?? '');
      if (!(type in TYPE_NAMES) || !/^\/sites\/default\/files\/ims_data\/rss\/alert\/[\w.-]+\.xml$/.test(path)) continue;
      const key = `${area}/${type}`;
      const stamp = String(meta?.datetime ?? '');
      const prev = s.ims.feeds[key];
      // הקובץ לא השתנה מאז הקריאה המוצלחת האחרונה: אין צורך למשוך אותו שוב
      if (prev && !prev.error && prev.stamp === stamp && prev.path === path) { prev.readAt = now; continue; }
      jobs.push((async () => {
        try {
          const res = await get(`${IMS}${path}?t=${now}`, env, 'application/rss+xml, application/xml');
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const parsed = parseRss(await res.text());
          const first = !prev;
          const events = first ? [] : diffFeed(prev.items, parsed.items);
          s.ims.feeds[key] = { path, stamp, items: parsed.items, build: parsed.build, readAt: now, error: null };
          if (pushAreas.includes(area) && pushTypes.includes(type)) {
            // בהפעלה הראשונה מדווחים על מה שכבר בתוקף כ"אזהרה חדשה", פעם אחת
            const evs = first ? parsed.items.map((item) => ({ kind: 'new' as const, item })) : events;
            for (const ev of evs) queue(alertPush(area, type, ev), `${ev.kind}|${ev.item.id}|${ev.item.text.slice(0, 120)}`);
          }
        } catch (e) {
          const msg = e instanceof FeedError ? 'bad feed' : (e as Error).message;
          errors.push(`${key}: ${msg}`);
          // כישלון קריאה אינו "אין אזהרה": הפריטים הקודמים נשמרים והערוץ מסומן בתקלה
          if (prev) prev.error = msg; else s.ims.feeds[key] = { path, stamp: '', items: [], build: null, readAt: null, error: msg };
        }
      })());
    }
  }
  await Promise.all(jobs);
  if (Object.keys(s.ims.feeds).length === 0) errors.push('index listed no alert feeds');
  s.ims.error = errors.length ? errors.slice(0, 4).join('; ') : null;
  if (!errors.length) s.ims.lastOk = now;
}

async function readRtg(s: State, env: Env, now: number, queue: Queue): Promise<void> {
  const r = s.rtg;
  if (r.lastAttempt != null && now - r.lastAttempt < RTG_INTERVAL_MS - 60000) return;
  r.lastAttempt = now;
  try {
    // robots.txt פעם ביום. אתר שחוסם אותנו או אוסר את הנתיב: לא קוראים ולא עוקפים.
    if (r.robotsAt == null || now - r.robotsAt > DAY_MS) {
      const rb = await get(RTG + '/robots.txt', env, 'text/plain');
      r.robotsAt = now;
      if (rb.status === 401 || rb.status === 403 || rb.status === 429) { r.allowed = null; r.status = 'blocked'; r.detail = 'robots.txt: HTTP ' + rb.status; return; }
      r.allowed = rb.ok ? robotsAllows(await rb.text(), RTG_FEED_PATH) : true;
    }
    if (r.status === 'blocked') return; // נבדק שוב רק עם robots.txt של מחר
    if (r.allowed === false) { r.status = 'disallowed'; r.detail = 'robots.txt disallows the feed'; return; }
    const res = await get(RTG + RTG_FEED_PATH, env, 'application/rss+xml, application/xml');
    if (res.status === 401 || res.status === 403 || res.status === 429) { r.status = 'blocked'; r.detail = 'feed: HTTP ' + res.status; return; }
    if (res.status === 404) { r.status = 'no-feed'; r.detail = 'no RSS feed at ' + RTG_FEED_PATH; return; }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const parsed = parseRss(await res.text(), 15);
    const known = new Set(r.items.map((i) => i.id));
    const firstRead = r.lastOk == null;
    if (!firstRead) {
      for (const item of parsed.items.filter((i) => !known.has(i.id)).slice(0, 5)) {
        queue({ title: 'מבזק חדש: רשות הטבע והגנים', message: `${item.title}\nמקור: רשות הטבע והגנים. לפרטים ולבירור: מוקד *3639.`, click: item.link || RTG_LINK, priority: 4, tags: ['national_park'] });
      }
    }
    // שומרים גם מזהים ישנים, כדי שמבזק שירד מהעמוד וחזר לא ידווח פעמיים
    const merged = [...parsed.items, ...r.items.filter((i) => !parsed.items.some((p) => p.id === i.id))].slice(0, 60);
    r.items = merged.map((i, idx) => (idx < parsed.items.length ? i : { ...i, text: '' }));
    r.status = 'ok'; r.detail = ''; r.lastOk = now;
  } catch (e) {
    r.status = 'error';
    r.detail = (e as Error).message;
  } finally {
    const unreadable = r.status === 'blocked' || r.status === 'disallowed' || r.status === 'no-feed';
    if (unreadable && r.notifiedStatus !== r.status) {
      queue({ title: 'מבזקי רט"ג אינם נקראים אוטומטית', message: `האתר של רשות הטבע והגנים אינו מאפשר קריאה אוטומטית (${r.detail}). לא יגיעו התראות על סגירות. בדוק ידנית לפני יציאה, או במוקד *3639.`, click: RTG_LINK, priority: 3, tags: ['no_entry_sign'] });
    }
    if (unreadable || r.status === 'ok') r.notifiedStatus = r.status;
  }
}

async function send(env: Env, p: Push): Promise<boolean> {
  if (!env.NTFY_TOPIC) return false;
  try {
    const res = await fetch(env.NTFY_SERVER ?? 'https://ntfy.sh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: env.NTFY_TOPIC, title: p.title, message: p.message.slice(0, 3500), click: p.click, priority: p.priority, tags: p.tags }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function run(env: Env, now: number): Promise<State> {
  const s = await load(env, now);
  const queue: Queue = (p, key) => {
    if (key) {
      if (s.recent.includes(key)) return;
      s.recent = [key, ...s.recent].slice(0, 60);
    }
    if (s.outbox.length < 40) s.outbox.push(p);
  };
  await Promise.all([readIms(s, env, now, queue), readRtg(s, env, now, queue)]);

  // מקור שלא נקרא שעתיים, וחזרה לפעולה
  const sources: ['ims' | 'rtg', string, number | null, boolean][] = [
    ['ims', 'אזהרות השירות המטאורולוגי', s.ims.lastOk, true],
    ['rtg', 'מבזקי רשות הטבע והגנים', s.rtg.lastOk, s.rtg.status === 'ok' || s.rtg.status === 'error'],
  ];
  for (const [key, name, lastOk, watched] of sources) {
    if (!watched) { s.stale[key] = null; continue; }
    const t = staleTransition(lastOk, s.firstRun, s.stale[key], now);
    s.stale[key] = t.notifiedAt;
    if (t.push === 'stale') queue({ title: `תקלה: ${name} לא נקראו שעתיים`, message: 'ייתכן שיש אזהרות שלא הגיעו אליך. בדוק ידנית באתר המקור. מוקד רט"ג: *3639.', click: key === 'ims' ? IMS_LINK : RTG_LINK, priority: 4, tags: ['rotating_light'] });
    if (t.push === 'recovered') queue({ title: `חזר לפעול: ${name}`, message: 'המקור נקרא שוב בהצלחה.', click: key === 'ims' ? IMS_LINK : RTG_LINK, priority: 2, tags: ['white_check_mark'] });
  }

  // פוש בדיקה יומי: אם הוא לא הגיע, ההתראות אינן פועלות
  const clock = israelClock(now);
  if (clock.hour >= Number(env.DAILY_TEST_HOUR ?? '7') && s.lastDaily !== clock.date) {
    s.lastDaily = clock.date;
    const active = Object.values(s.ims.feeds).reduce((n, f) => n + f.items.length, 0);
    queue({ title: 'TrekWeather: בדיקה יומית', message: `ההתראות פועלות. שמ"ט: ${s.ims.error ? 'תקלה בקריאה' : `נקרא, ${active} אזהרות בעדכון`}. רט"ג: ${s.rtg.status === 'ok' ? 'נקרא' : 'לא נקרא אוטומטית'}.`, click: IMS_LINK, priority: 2, tags: ['white_check_mark'] });
  }

  // שליחה. מה שנכשל נשאר בתור לריצה הבאה, כדי שאזהרה לא תלך לאיבוד וגם לא תישלח פעמיים.
  const left: Push[] = [];
  for (const p of s.outbox.slice(0, 12)) if (!(await send(env, p))) left.push(p);
  s.outbox = [...left, ...s.outbox.slice(12)];
  await env.STATE.put('state', JSON.stringify(s));
  return s;
}

function cors(env: Env, req: Request): Record<string, string> {
  const allowed = list(env.ALLOWED_ORIGIN, '');
  const origin = req.headers.get('Origin') ?? '';
  return {
    'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0] ?? 'null',
    'Access-Control-Allow-Headers': 'Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function authorized(env: Env, req: Request): boolean {
  const given = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const key = env.APP_KEY ?? '';
  if (!key || given.length !== key.length) return false;
  let diff = 0;
  for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

export default {
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(run(env, Date.now()));
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const headers = { ...cors(env, req), 'Cache-Control': 'no-store' };
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (url.pathname === '/') return new Response('trekweather-alerts', { headers });
    if (!env.APP_KEY || !env.NTFY_TOPIC) return json({ error: 'not-configured', missing: [!env.APP_KEY && 'APP_KEY', !env.NTFY_TOPIC && 'NTFY_TOPIC'].filter(Boolean) }, 503);
    if (!authorized(env, req)) return json({ error: 'unauthorized' }, 401);
    const now = Date.now();
    if (url.pathname === '/alerts' && req.method === 'GET') {
      const s = await load(env, now);
      return json({
        now,
        ims: {
          lastOk: s.ims.lastOk, lastAttempt: s.ims.lastAttempt, error: s.ims.error, link: IMS_LINK, credit: IMS_CREDIT,
          feeds: Object.entries(s.ims.feeds).map(([key, f]) => ({ area: key.split('/')[0], type: key.split('/')[1], build: f.build, readAt: f.readAt, error: f.error, items: f.items })),
        },
        rtg: { status: s.rtg.status, detail: s.rtg.detail, lastOk: s.rtg.lastOk, lastAttempt: s.rtg.lastAttempt, link: RTG_LINK, items: s.rtg.items.filter((i) => i.text !== '' || i.title).slice(0, 15) },
        push: { areas: list(env.PUSH_AREAS, 'south,center,north,country'), types: list(env.PUSH_TYPES, 'flood,storm,general'), pending: s.outbox.length, lastDaily: s.lastDaily },
      });
    }
    if (url.pathname === '/test' && req.method === 'POST') {
      const ok = await send(env, { title: 'TrekWeather: פוש בדיקה', message: 'אם קיבלת את ההודעה הזו, ההתראות מחוברות לטלפון.', click: IMS_LINK, priority: 3, tags: ['white_check_mark'] });
      return json({ sent: ok }, ok ? 200 : 502);
    }
    return json({ error: 'not-found' }, 404);
  },
};
