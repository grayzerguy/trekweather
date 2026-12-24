/** לוגיקת ניווט: זיהוי ירידה מהמסלול, הקלטת מסלול, כיוון, ומה שנותר עד הסוף. בלי תלות בדפדפן. */

const R = 6371008.8;
const rad = Math.PI / 180;

export function distM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** כיוון מנקודה לנקודה, במעלות מהצפון עם כיוון השעון */
export function bearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const y = Math.sin((lon2 - lon1) * rad) * Math.cos(lat2 * rad);
  const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos((lon2 - lon1) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

/** ההפרש הקצר בין שני כיוונים, בין -180 ל-180 */
export const angleDiff = (a: number, b: number) => ((a - b + 540) % 360) - 180;

/** החלקת כיוון: מתקדם חלקית לעבר הקריאה החדשה, בדרך הקצרה סביב המעגל */
export function smoothAngle(prev: number | null, next: number, weight = 0.3): number {
  if (prev == null) return (next + 360) % 360;
  return (prev + angleDiff(next, prev) * weight + 360) % 360;
}

const WINDS = ['צפון', 'צפון-מזרח', 'מזרח', 'דרום-מזרח', 'דרום', 'דרום-מערב', 'מערב', 'צפון-מערב'];
export const compassName = (deg: number) => WINDS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

// ---------- ירידה מהמסלול ----------

export interface OffRouteOptions {
  /** מרחק מהמסלול שמעליו מתריעים, במטרים */
  thresholdM: number;
  /** כמה קריאות רצופות מחוץ למסלול נדרשות לפני התראה */
  confirmFixes: number;
  /** קריאה בדיוק גרוע מזה אינה משנה את המצב */
  maxAccuracyM: number;
  /** התראה חוזרת כל עוד נשארים בחוץ */
  repeatMs: number;
}
export const OFF_ROUTE_DEFAULTS: OffRouteOptions = { thresholdM: 50, confirmFixes: 3, maxAccuracyM: 60, repeatMs: 120000 };

export type OffRouteEvent = 'left' | 'still-off' | 'returned' | null;

/**
 * מצב "מחוץ למסלול" עם היסטרזיס, כדי שרעש GPS לא יפעיל ויכבה את ההתראה:
 * יוצאים רק אחרי כמה קריאות רצופות שבהן המרחק גדול מהסף וגם משני מרווחי דיוק,
 * וחוזרים רק כשהמרחק יורד מתחת ל-60% מהסף.
 */
export class OffRouteMonitor {
  off = false;
  private streak = 0;
  private lastAlert = 0;
  constructor(private opts: OffRouteOptions = OFF_ROUTE_DEFAULTS) {}
  update(offM: number, accuracyM: number, nowMs: number): OffRouteEvent {
    const o = this.opts;
    if (!Number.isFinite(offM) || !(accuracyM <= o.maxAccuracyM)) return null;
    if (!this.off) {
      this.streak = offM > Math.max(o.thresholdM, 2 * accuracyM) ? this.streak + 1 : 0;
      if (this.streak >= o.confirmFixes) {
        this.off = true;
        this.streak = 0;
        this.lastAlert = nowMs;
        return 'left';
      }
      return null;
    }
    if (offM < o.thresholdM * 0.6) {
      this.off = false;
      this.streak = 0;
      return 'returned';
    }
    if (nowMs - this.lastAlert >= o.repeatMs) {
      this.lastAlert = nowMs;
      return 'still-off';
    }
    return null;
  }
}

// ---------- הקלטת מסלול ----------

export interface Track {
  id: string;
  /** הטיול שלאורכו הוקלט, אם היה */
  tripId: string | null;
  name: string;
  startedAt: number;
  /** null כל עוד ההקלטה פעילה */
  endedAt: number | null;
  lat: number[];
  lon: number[];
  /** גובה GPS במטרים, או null כשהמכשיר לא מסר */
  ele: (number | null)[];
  t: number[];
}

export interface GpsFix {
  lat: number;
  lon: number;
  accuracyM: number;
  ele: number | null;
  at: number;
}

/** קפיצת מיקום חשודה: מעל JUMP_MIN_M מטרים (אחרי ניכוי אי-הדיוק) במהירות שמעל JUMP_MAX_SPEED_MS. ספים של האפליקציה, לא תקן. */
export const JUMP_MIN_M = 300;
export const JUMP_MAX_SPEED_MS = 45; // כ-160 קמ"ש: נסיעה ברכב לא מפעילה אזהרה
export const JUMP_CONFIRM_FIXES = 5;
export const JUMP_MAX_ACCURACY_M = 100;

export interface JumpResult {
  /** הקריאה הנוכחית חשודה: אין להקליט אותה ואין להסיק ממנה ירידה מהמסלול */
  suspect: boolean;
  /** קפיצה חדשה שזוהתה בקריאה הזו */
  jump: { distM: number; dtS: number } | null;
}

/**
 * מזהה קפיצות מיקום שאי אפשר לעבור ברגל או ברכב (שיבוש או הטעיית GPS, או קליטה גרועה).
 * אחרי קפיצה המיקום החדש חשוד עד שמתקבלות JUMP_CONFIRM_FIXES קריאות רצופות שמתיישבות איתו,
 * או עד שהמיקום חוזר לסביבה הקודמת. אי אפשר לדעת איזה מהמיקומים נכון; רק שהמעבר ביניהם לא סביר.
 */
export class JumpDetector {
  private last: GpsFix | null = null;
  private pending: { fix: GpsFix; count: number } | null = null;
  private static jumped(a: GpsFix, b: GpsFix): { distM: number; dtS: number } | null {
    const raw = distM(a.lat, a.lon, b.lat, b.lon);
    const slack = Math.min(200, a.accuracyM || 0) + Math.min(200, b.accuracyM || 0);
    const d = raw - slack;
    const dtS = Math.max(1, (b.at - a.at) / 1000);
    return d > JUMP_MIN_M && d / dtS > JUMP_MAX_SPEED_MS ? { distM: raw, dtS } : null;
  }
  update(f: GpsFix): JumpResult {
    // קריאה גסה (למשל מאנטנה סלולרית, לפני שה-GPS ננעל) אינה ראיה לכלום: לא משווים אליה ולא ממנה
    if (!(f.accuracyM <= JUMP_MAX_ACCURACY_M)) return { suspect: this.pending != null, jump: null };
    if (!this.last) { this.last = f; return { suspect: false, jump: null }; }
    if (!this.pending) {
      const j = JumpDetector.jumped(this.last, f);
      if (!j) { this.last = f; return { suspect: false, jump: null }; }
      this.pending = { fix: f, count: 1 };
      return { suspect: true, jump: j };
    }
    // חזרה לסביבת המיקום שלפני הקפיצה: הקפיצה הייתה תקלה חולפת
    if (!JumpDetector.jumped(this.last, f)) { this.pending = null; this.last = f; return { suspect: false, jump: null }; }
    const j2 = JumpDetector.jumped(this.pending.fix, f);
    if (j2) { this.pending = { fix: f, count: 1 }; return { suspect: true, jump: j2 }; }
    this.pending = { fix: f, count: this.pending.count + 1 };
    if (this.pending.count >= JUMP_CONFIRM_FIXES) { this.last = f; this.pending = null; return { suspect: false, jump: null }; }
    return { suspect: true, jump: null };
  }
}

export const TRACK_MIN_STEP_M = 8;
export const TRACK_MAX_ACCURACY_M = 35;

/** מוסיף קריאה להקלטה אם היא מדויקת מספיק ורחוקה מספיק מהנקודה הקודמת. מחזיר האם נוספה. */
export function addFix(track: Track, f: GpsFix): boolean {
  if (!(f.accuracyM <= TRACK_MAX_ACCURACY_M)) return false;
  const n = track.lat.length;
  if (n > 0) {
    if (f.at <= track.t[n - 1]) return false;
    // צעד מינימלי שגדל עם אי-הדיוק, כדי שעמידה במקום לא תצבור מרחק מדומה
    if (distM(track.lat[n - 1], track.lon[n - 1], f.lat, f.lon) < Math.max(TRACK_MIN_STEP_M, f.accuracyM * 0.6)) return false;
  }
  track.lat.push(f.lat);
  track.lon.push(f.lon);
  track.ele.push(f.ele != null && Number.isFinite(f.ele) ? Math.round(f.ele * 10) / 10 : null);
  track.t.push(f.at);
  return true;
}

export interface TrackStats {
  distanceM: number;
  /** זמן כולל מהנקודה הראשונה לאחרונה */
  elapsedMs: number;
  /** זמן בתנועה: בלי מרווחים שבהם המהירות נמוכה מ-1 קמ"ש */
  movingMs: number;
  /** עלייה מצטברת מגובה GPS, עם סף של 10 מ' נגד רעש. null כשאין מספיק נתוני גובה. */
  ascentM: number | null;
  points: number;
}

export function trackStats(track: Track): TrackStats {
  const n = track.lat.length;
  let distanceM = 0, movingMs = 0;
  for (let i = 1; i < n; i++) {
    const step = distM(track.lat[i - 1], track.lon[i - 1], track.lat[i], track.lon[i]);
    const dt = track.t[i] - track.t[i - 1];
    distanceM += step;
    if (dt > 0 && step / (dt / 3600000) >= 1000) movingMs += dt;
  }
  let ascent = 0, ref: number | null = null, withEle = 0;
  for (const e of track.ele) {
    if (e == null) continue;
    withEle++;
    if (ref == null) ref = e;
    else if (e - ref >= 10) { ascent += e - ref; ref = e; }
    else if (ref - e >= 10) ref = e;
  }
  return { distanceM, elapsedMs: n > 1 ? track.t[n - 1] - track.t[0] : 0, movingMs, ascentM: withEle >= Math.max(2, n * 0.8) ? Math.round(ascent) : null, points: n };
}

const xml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]!)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

/** GPX 1.1 עם חותמות זמן, כך שאפשר לכייל ממנו קצב */
export function trackToGpx(track: Track): string {
  const pts = track.lat.map((lat, i) =>
    `<trkpt lat="${lat.toFixed(6)}" lon="${track.lon[i].toFixed(6)}">${track.ele[i] != null ? `<ele>${track.ele[i]}</ele>` : ''}<time>${new Date(track.t[i]).toISOString()}</time></trkpt>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="TrekWeather" xmlns="http://www.topografix.com/GPX/1/1">\n<metadata><time>${new Date(track.startedAt).toISOString()}</time></metadata>\n<trk><name>${xml(track.name)}</name><trkseg>\n${pts.join('\n')}\n</trkseg></trk>\n</gpx>\n`;
}

// ---------- מה נותר ----------

/** מרחק ועלייה שנותרו מהנקודה הנוכחית ועד סוף המסלול */
export function remaining(dist: number[], ele: number[], hasEle: boolean, alongM: number): { distM: number; ascentM: number | null } {
  const total = dist[dist.length - 1] ?? 0;
  const left = Math.max(0, total - alongM);
  if (!hasEle) return { distM: left, ascentM: null };
  let ascent = 0;
  for (let i = 1; i < dist.length; i++) {
    if (dist[i] <= alongM) continue;
    const from = dist[i - 1] >= alongM ? ele[i - 1] : ele[i - 1] + ((ele[i] - ele[i - 1]) * (alongM - dist[i - 1])) / (dist[i] - dist[i - 1] || 1);
    if (ele[i] > from) ascent += ele[i] - from;
  }
  return { distM: left, ascentM: Math.round(ascent) };
}

/** מהירות ממוצעת בקמ"ש על פני חלון הזמן האחרון, מקריאות GPS. null כשאין מספיק נתונים. */
export function recentSpeedKmh(fixes: GpsFix[], windowMs = 60000): number | null {
  if (fixes.length < 2) return null;
  const last = fixes[fixes.length - 1];
  let i = fixes.length - 1;
  while (i > 0 && last.at - fixes[i - 1].at <= windowMs) i--;
  const first = fixes[i];
  const dt = last.at - first.at;
  if (dt < 10000) return null;
  let m = 0;
  for (let k = i + 1; k < fixes.length; k++) m += distM(fixes[k - 1].lat, fixes[k - 1].lon, fixes[k].lat, fixes[k].lon);
  // תזוזה קטנה ממרווח הדיוק היא רעש ולא הליכה
  if (m < Math.max(last.accuracyM, first.accuracyM)) return 0;
  return m / 1000 / (dt / 3600000);
}
