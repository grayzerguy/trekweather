/** הלוגיקה של שירות האזהרות, בלי תלות ב-Cloudflare: קריאת RSS, השוואה למצב הקודם, וניסוח ההודעות. */

export interface Item {
  id: string;
  title: string;
  text: string;
  /** אלפיות שנייה UTC, או null כשאין תאריך קריא */
  pub: number | null;
  link: string;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

/** טקסט נקי מתוך שדה RSS: פותח CDATA וישויות, מסיר תגיות HTML ומצמצם רווחים */
export function cleanText(raw: string): string {
  let s = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  s = decodeEntities(s);
  s = s.replace(/<[^>]*>/g, ' ');
  s = decodeEntities(s);
  return s.replace(/\s+/g, ' ').trim();
}

const tag = (xml: string, name: string): string | null => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return m ? m[1] : null;
};

export class FeedError extends Error {}

/** קורא RSS 2.0. ערוץ בלי פריטים הוא תשובה תקינה ("אין אזהרה בעדכון"); מסמך שאינו RSS הוא תקלה. */
export function parseRss(xml: string, maxItems = 20): { build: number | null; items: Item[] } {
  if (!/<rss[\s>]/i.test(xml) || !/<channel[\s>]/i.test(xml)) throw new FeedError('not an RSS document');
  const head = xml.split(/<item[\s>]/i)[0];
  const buildRaw = tag(head, 'lastBuildDate') ?? tag(head, 'pubDate');
  const build = buildRaw ? Date.parse(cleanText(buildRaw)) : NaN;
  const items: Item[] = [];
  const re = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) && items.length < maxItems) {
    const body = m[1];
    const title = cleanText(tag(body, 'title') ?? '');
    const text = cleanText(tag(body, 'description') ?? '').slice(0, 1500);
    const link = cleanText(tag(body, 'link') ?? '');
    const pubRaw = cleanText(tag(body, 'pubDate') ?? tag(body, 'guid') ?? '');
    const pub = Date.parse(pubRaw);
    const id = cleanText(tag(body, 'guid') ?? '') || `${title}|${pubRaw}`;
    if (!title && !text) continue;
    items.push({ id, title, text, pub: Number.isFinite(pub) ? pub : null, link: /^https:\/\//.test(link) ? link : '' });
  }
  return { build: Number.isFinite(build) ? build : null, items };
}

/** דרגת האזהרה לפי הצבע שמופיע בנוסח: 1 צהוב, 2 כתום, 3 אדום. 0 כשלא צוין צבע. */
export function alertLevel(text: string): 0 | 1 | 2 | 3 {
  if (/אדומ|אדום/.test(text)) return 3;
  if (/כתומ|כתום/.test(text)) return 2;
  if (/צהוב/.test(text)) return 1;
  return 0;
}

export type EventKind = 'new' | 'escalated' | 'extended' | 'updated' | 'cancelled';

export interface AlertEvent {
  kind: EventKind;
  item: Item;
}

const maxLevel = (items: Item[]) => items.reduce((l, i) => Math.max(l, alertLevel(i.title + ' ' + i.text)), 0);

/**
 * מה השתנה בערוץ אחד מאז הקריאה הקודמת.
 * אזהרה חדשה בערוץ ריק = חדשה. פריט חדש בערוץ שכבר הייתה בו אזהרה = החמרה (דרגה עלתה), הארכה (הנוסח אומר זאת) או עדכון.
 * ערוץ שהתרוקן = האזהרה הוסרה. פריט שכבר נראה אינו מדווח שוב.
 */
export function diffFeed(prev: Item[], now: Item[]): AlertEvent[] {
  const seen = new Set(prev.map((i) => i.id));
  const fresh = now.filter((i) => !seen.has(i.id));
  if (now.length === 0) return prev.length ? [{ kind: 'cancelled', item: prev[0] }] : [];
  if (prev.length === 0) return fresh.map((item) => ({ kind: 'new' as const, item }));
  const before = maxLevel(prev);
  return fresh.map((item) => {
    const txt = item.title + ' ' + item.text;
    const kind: EventKind = alertLevel(txt) > before && before > 0 ? 'escalated' : /הארכ|מוארכ|הוארכ/.test(txt) ? 'extended' : 'updated';
    return { kind, item };
  });
}

export const AREA_NAMES: Record<string, string> = { south: 'דרום', center: 'מרכז', north: 'צפון', country: 'כל הארץ' };
export const TYPE_NAMES: Record<string, string> = { flood: 'שיטפונות', storm: 'סערה', fire: 'סכנת שרפות', general: 'כללי', visibility: 'ראות', sea: 'ים' };
const KIND_NAMES: Record<EventKind, string> = { new: 'אזהרה חדשה', escalated: 'החמרה', extended: 'הארכה', updated: 'עדכון אזהרה', cancelled: 'אזהרה הוסרה' };

export const IMS_LINK = 'https://ims.gov.il/he/warnings';
export const IMS_CREDIT = 'מקור: השירות המטאורולוגי. השמ"ט אינו אחראי לשימוש במידע ואינו צד לפרסום זה.';
export const RTG_LINK = 'https://www.parks.org.il/category/newsflash/';

/**
 * מפתח למניעת כפילויות. השמ"ט מפרסם לעתים אותה אזהרה בכמה ערוצים (למשל "סערה, דרום" ו"כללי, כל הארץ"), עם מזהה וכותרת שונים ואותו נוסח.
 * לכן אזהרה מזוהה לפי הנוסח שלה בלבד, שכולל את שעת העדכון: אותו נוסח נשלח פעם אחת. ביטול מזוהה בנפרד, לפי הערוץ.
 */
export function dedupeKey(area: string, type: string, ev: AlertEvent): string {
  const text = (ev.item.text || ev.item.title).replace(/\s+/g, ' ').trim().slice(0, 300);
  return ev.kind === 'cancelled' ? `cancelled|${area}/${type}|${text}` : `alert|${text}`;
}

export interface Push {
  title: string;
  message: string;
  click: string;
  priority: 1 | 2 | 3 | 4 | 5;
  tags: string[];
}

export function alertPush(area: string, type: string, ev: AlertEvent): Push {
  const where = `${TYPE_NAMES[type] ?? type}, ${AREA_NAMES[area] ?? area}`;
  const level = alertLevel(ev.item.title + ' ' + ev.item.text);
  if (ev.kind === 'cancelled') {
    return { title: `אזהרה הוסרה: ${where}`, message: `האזהרה אינה מופיעה עוד בעדכון של השירות המטאורולוגי. זה אינו אישור שהשטח בטוח. ${IMS_CREDIT}`, click: IMS_LINK, priority: 3, tags: ['information_source'] };
  }
  return {
    title: `${KIND_NAMES[ev.kind]}: ${where}`,
    message: `${ev.item.title}\n${ev.item.text.slice(0, 600)}\n${IMS_CREDIT}`.trim(),
    click: IMS_LINK,
    priority: type === 'flood' || level >= 2 || ev.kind === 'escalated' ? 5 : 4,
    tags: [type === 'flood' ? 'ocean' : 'warning'],
  };
}

/** הוראות robots.txt לכל הסוכנים ("*"): האם מותר לקרוא את הנתיב */
export function robotsAllows(robots: string, path: string): boolean {
  let applies = false, sawAgent = false;
  let best = { len: -1, allow: true };
  for (const line of robots.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2];
    if (key === 'user-agent') {
      if (!sawAgent) applies = false;
      sawAgent = true;
      if (val === '*') applies = true;
    } else {
      sawAgent = false;
      if (!applies || (key !== 'disallow' && key !== 'allow') || !val) continue;
      const rule = new RegExp('^' + val.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
      if (rule.test(path) && val.length > best.len) best = { len: val.length, allow: key === 'allow' };
    }
  }
  return best.allow;
}

/** התאריך המקומי בישראל (YYYY-MM-DD) והשעה */
export function israelClock(ms: number): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
}

export const STALE_MS = 2 * 3600000;

/** האם להודיע על מקור שלא נקרא שעתיים, או על חזרתו. מחזיר את מצב ההודעה החדש. */
export function staleTransition(lastOk: number | null, firstAttempt: number | null, notifiedAt: number | null, now: number): { push: 'stale' | 'recovered' | null; notifiedAt: number | null } {
  const since = lastOk ?? firstAttempt;
  const stale = since != null && now - since > STALE_MS;
  if (stale && notifiedAt == null) return { push: 'stale', notifiedAt: now };
  if (!stale && notifiedAt != null && lastOk != null && lastOk > notifiedAt) return { push: 'recovered', notifiedAt: null };
  return { push: null, notifiedAt };
}
