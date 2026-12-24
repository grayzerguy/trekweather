const cache = new Map<string, Intl.DateTimeFormat>();

function fmt(tz: string): Intl.DateTimeFormat {
  let f = cache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    cache.set(tz, f);
  }
  return f;
}

export interface LocalParts {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  /** 0 = יום ראשון */
  wd: number;
}

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** רכיבי השעון המקומי באזור הזמן tz עבור רגע נתון */
export function localParts(utcMs: number, tz: string): LocalParts {
  const o: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(new Date(utcMs))) o[p.type] = p.value;
  return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second, wd: WD.indexOf(o.weekday) };
}

/** ההיסט מ-UTC באלפיות שנייה (חיובי ממזרח לגריניץ') ברגע נתון */
export function tzOffsetMs(utcMs: number, tz: string): number {
  const p = localParts(utcMs, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(utcMs / 1000) * 1000;
}

/**
 * המרת שעון מקומי ל-UTC, כולל שעון קיץ. שעה שאינה קיימת (במעבר לשעון קיץ) נדחית קדימה;
 * שעה שמופיעה פעמיים (במעבר לשעון חורף) מתפרשת כמופע הראשון.
 */
export function localToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  // שני ההיסטים האפשריים סביב הרגע: יום לפני ויום אחרי. ברוב הימים הם זהים.
  const c1 = wall - tzOffsetMs(wall - 86400000, tz);
  const c2 = wall - tzOffsetMs(wall + 86400000, tz);
  if (c1 === c2) return c1;
  const matches = (t: number) => {
    const p = localParts(t, tz);
    return p.d === d && p.h === h && p.mi === mi;
  };
  const ok1 = matches(c1);
  const ok2 = matches(c2);
  if (ok1 && ok2) return Math.min(c1, c2);
  if (ok1) return c1;
  if (ok2) return c2;
  return Math.max(c1, c2);
}

/** המופע הבא של השעה המקומית hh:mm אחרי afterMs */
export function nextLocalTime(afterMs: number, hh: number, mm: number, tz: string): number {
  const p = localParts(afterMs, tz);
  let t = localToUtc(p.y, p.mo, p.d, hh, mm, tz);
  if (t <= afterMs) {
    const next = new Date(Date.UTC(p.y, p.mo - 1, p.d + 1));
    t = localToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), hh, mm, tz);
  }
  return t;
}

const pad = (n: number) => String(n).padStart(2, '0');
const DAYS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'שבת'];

export function fmtTime(utcMs: number, tz: string): string {
  const p = localParts(utcMs, tz);
  return `${pad(p.h)}:${pad(p.mi)}`;
}

export function fmtDay(utcMs: number, tz: string): string {
  const p = localParts(utcMs, tz);
  return `${p.wd === 6 ? '' : 'יום '}${DAYS[p.wd]} ${p.d}.${p.mo}`;
}

export function fmtDayTime(utcMs: number, tz: string): string {
  return `${fmtDay(utcMs, tz)} ${fmtTime(utcMs, tz)}`;
}

/** ערכים לשדות input מסוג date ו-time */
export function inputValues(utcMs: number, tz: string): { date: string; time: string } {
  const p = localParts(utcMs, tz);
  return { date: `${p.y}-${pad(p.mo)}-${pad(p.d)}`, time: `${pad(p.h)}:${pad(p.mi)}` };
}

export function fromInputs(date: string, time: string, tz: string): number {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  return localToUtc(y, mo, d, h || 0, mi || 0, tz);
}

/** משך בשעות ודקות, למשל "5:40 שע׳" */
export function fmtDuration(ms: number): string {
  const m = Math.round(ms / 60000);
  return `${Math.floor(m / 60)}:${pad(m % 60)} שע׳`;
}

/** גיל נתונים בעברית, למשל "לפני 3 שעות" */
export function fmtAge(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 2) return 'עכשיו';
  if (m < 90) return `לפני ${m} דקות`;
  const h = Math.round(m / 60);
  if (h < 48) return `לפני ${h} שעות`;
  return `לפני ${Math.round(h / 24)} ימים`;
}
