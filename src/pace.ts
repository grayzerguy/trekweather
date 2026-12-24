import type { Plan } from './types';
import { nextLocalTime } from './tz';

export const DEFAULT_SPEED_KMH = 4;
export const DEFAULT_ASCENT_M_PER_H = 600;

export interface TimelineEvent {
  type: 'break' | 'night';
  km: number;
  startUtc: number;
  endUtc: number;
}

export interface Timeline {
  /** שעת הגעה (UTC, אלפיות שנייה) לכל נקודה */
  arrive: number[];
  movingMs: number;
  endUtc: number;
  events: TimelineEvent[];
}

/** זמן הליכה בשעות למקטע: מרחק חלקי קצב ועוד עלייה חלקי קצב טיפוס (כלל בסגנון נייסמית') */
export function segmentHours(distM: number, climbM: number, speedKmh: number, ascentMPerH: number): number {
  return distM / 1000 / speedKmh + Math.max(0, climbM) / ascentMPerH;
}

/**
 * מחשב שעת הגעה לכל נקודה. הפסקות ולינות מופעלות בנקודה הראשונה שנמצאת בק"מ שלהן או אחריו;
 * שעת ההגעה לנקודה היא לפני ההפסקה. לינה מסתיימת במופע הבא של השעה המקומית שנקבעה.
 */
export function computeTimeline(dist: number[], ele: number[], plan: Plan, tz: string): Timeline {
  const n = dist.length;
  const arrive = new Array<number>(n);
  const events: TimelineEvent[] = [];
  const pending = [
    ...plan.breaks.map((b) => ({ type: 'break' as const, km: b.km, min: b.min, resume: '' })),
    ...plan.nights.map((x) => ({ type: 'night' as const, km: x.km, min: 0, resume: x.resume })),
  ]
    .filter((e) => Number.isFinite(e.km) && e.km >= 0)
    .sort((a, b) => a.km - b.km);
  const restFactor = 1 + Math.max(0, plan.restMinPerHour) / 60;
  let t = plan.departUtc;
  let moving = 0;
  let next = 0;
  const total = n ? dist[n - 1] : 0;

  for (let i = 0; i < n; i++) {
    if (i > 0) {
      const h = segmentHours(dist[i] - dist[i - 1], ele[i] - ele[i - 1], plan.speedKmh, plan.ascentMPerH);
      const ms = h * 3600000;
      moving += ms;
      t += ms * restFactor;
    }
    arrive[i] = t;
    while (next < pending.length && pending[next].km * 1000 <= dist[i] + 1e-6 && pending[next].km * 1000 < total) {
      const e = pending[next++];
      const start = t;
      if (e.type === 'break') t += Math.max(0, e.min) * 60000;
      else {
        const [hh, mm] = e.resume.split(':').map(Number);
        if (Number.isFinite(hh)) t = nextLocalTime(t, hh, mm || 0, tz);
      }
      events.push({ type: e.type, km: e.km, startUtc: start, endUtc: t });
    }
  }
  return { arrive, movingMs: moving, endUtc: n ? arrive[n - 1] : plan.departUtc, events };
}

export interface Calibration {
  speedKmh: number;
  ascentMPerH: number;
  chunks: number;
  km: number;
  note: string;
}

/**
 * כיול קצב מטיול קודם עם חותמות זמן. מחלק את ההקלטה לקטעים של כ-300 מ', משמיט עצירות
 * (מתחת ל-1 קמ"ש) ונסיעה (מעל 12 קמ"ש), ומתאים בריבועים פחותים: זמן = מרחק/קצב + עלייה/קצב טיפוס.
 */
export function calibrate(dist: number[], ele: number[], time: (number | null)[]): Calibration | null {
  const d: number[] = [];
  const a: number[] = [];
  const t: number[] = [];
  let start = -1;
  let climb = 0;
  for (let i = 0; i < dist.length; i++) {
    if (time[i] == null) {
      start = -1;
      continue;
    }
    if (start < 0) {
      start = i;
      climb = 0;
      continue;
    }
    climb += Math.max(0, ele[i] - ele[i - 1]);
    const dd = dist[i] - dist[start];
    if (dd >= 300) {
      const hours = ((time[i] as number) - (time[start] as number)) / 3600000;
      const kmh = hours > 0 ? dd / 1000 / hours : Infinity;
      if (kmh >= 1 && kmh <= 12) {
        d.push(dd / 1000);
        a.push(climb);
        t.push(hours);
      }
      start = i;
      climb = 0;
    }
  }
  const km = d.reduce((s, x) => s + x, 0);
  if (d.length < 10 || km < 3) return null;
  let sdd = 0, saa = 0, sda = 0, sdt = 0, sat = 0;
  for (let i = 0; i < d.length; i++) {
    sdd += d[i] * d[i];
    saa += a[i] * a[i];
    sda += d[i] * a[i];
    sdt += d[i] * t[i];
    sat += a[i] * t[i];
  }
  const det = sdd * saa - sda * sda;
  let b1 = NaN;
  let b2 = NaN;
  if (det > 1e-9) {
    b1 = (sdt * saa - sat * sda) / det;
    b2 = (sat * sdd - sdt * sda) / det;
  }
  const rate = 1 / b2;
  if (!(b1 > 0) || !(b2 > 0) || rate < 150 || rate > 2000) {
    // אין מספיק עלייה בהקלטה כדי להפריד בין שני המקדמים: מקבעים את קצב הטיפוס ומתאימים רק מהירות
    let num = 0;
    for (let i = 0; i < d.length; i++) num += (t[i] - a[i] / DEFAULT_ASCENT_M_PER_H) * d[i];
    const b = num / sdd;
    if (!(b > 0)) return null;
    return {
      speedKmh: Math.round((1 / b) * 10) / 10,
      ascentMPerH: DEFAULT_ASCENT_M_PER_H,
      chunks: d.length,
      km,
      note: 'בהקלטה אין מספיק עלייה כדי לכייל קצב טיפוס, ולכן כויל רק קצב ההליכה.',
    };
  }
  return { speedKmh: Math.round((1 / b1) * 10) / 10, ascentMPerH: Math.round(rate / 10) * 10, chunks: d.length, km, note: '' };
}
