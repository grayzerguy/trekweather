/** שיתוף, תוכנית טיול לאיש קשר, קישור Windy ומספרי חירום. לוגיקה בלבד, בלי רשת. */

export const coords = (lat: number, lon: number) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
export const mapsLink = (lat: number, lon: number) => `https://www.google.com/maps?q=${lat.toFixed(5)},${lon.toFixed(5)}`;
/** קישור ל-Windy.com במיקום נתון. קישור רגיל בלבד, בלי API. */
export const windyUrl = (lat: number, lon: number) => `https://www.windy.com/?${lat.toFixed(3)},${lon.toFixed(3)},10`;
export const whatsappHref = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;
export const smsHref = (text: string) => `sms:?&body=${encodeURIComponent(text)}`;

export interface EmergencyNumber { n: string; label: string }
export interface EmergencyInfo {
  country: string;
  numbers: EmergencyNumber[];
  /** הגוף הרשמי שמפרסם את המספרים */
  source: string;
  /** true רק כשהשורה נבדקה מול המקור הרשמי. בגרסה הזו אף שורה לא נבדקה כך. */
  verified: boolean;
  known: boolean;
}

const row = (country: string, source: string, ...nums: [string, string][]): EmergencyInfo => ({ country, source, numbers: nums.map(([n, label]) => ({ n, label })), verified: false, known: true });
const EU112 = row('אירופה', 'הנציבות האירופית (מספר החירום האירופי 112)', ['112', 'חירום כללי']);
const NA911 = (c: string) => row(c, c === 'קנדה' ? 'ממשלת קנדה' : 'ממשלת ארה"ב (911.gov)', ['911', 'חירום כללי']);

const BY_TZ: Record<string, EmergencyInfo> = {
  'Asia/Jerusalem': row('ישראל', 'משטרת ישראל, מגן דוד אדום, כבאות והצלה', ['100', 'משטרה (גם חילוץ)'], ['101', 'מגן דוד אדום'], ['102', 'כבאות והצלה']),
  'Europe/London': row('בריטניה', 'ממשלת בריטניה', ['999', 'חירום כללי'], ['112', 'חירום כללי']),
  'Europe/Zurich': row('שווייץ', 'הרשויות הפדרליות של שווייץ, Rega', ['112', 'חירום כללי'], ['144', 'אמבולנס'], ['1414', 'חילוץ אווירי Rega']),
  'Asia/Tokyo': row('יפן', 'ממשלת יפן', ['110', 'משטרה'], ['119', 'אמבולנס וכבאות']),
  'Asia/Amman': row('ירדן', 'ממשלת ירדן', ['911', 'חירום כללי']),
  'Africa/Cairo': row('מצרים', 'ממשלת מצרים', ['122', 'משטרה'], ['123', 'אמבולנס']),
  'Asia/Tbilisi': row('גאורגיה', 'ממשלת גאורגיה', ['112', 'חירום כללי']),
  'Asia/Kolkata': row('הודו', 'ממשלת הודו', ['112', 'חירום כללי']),
  'Asia/Kathmandu': row('נפאל', 'ממשלת נפאל', ['100', 'משטרה'], ['102', 'אמבולנס']),
  'Pacific/Auckland': row('ניו זילנד', 'ממשלת ניו זילנד', ['111', 'חירום כללי']),
};
for (const z of ['Asia/Hebron', 'Asia/Gaza']) BY_TZ[z] = BY_TZ['Asia/Jerusalem'];
for (const z of ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Phoenix', 'America/Anchorage', 'America/Boise', 'America/Detroit', 'Pacific/Honolulu']) BY_TZ[z] = NA911('ארה"ב');
for (const z of ['America/Toronto', 'America/Vancouver', 'America/Edmonton', 'America/Winnipeg', 'America/Halifax', 'America/St_Johns', 'America/Regina', 'America/Whitehorse']) BY_TZ[z] = NA911('קנדה');

/** 112 מוגדר בתקן GSM כמספר חירום, ורוב הרשתות הסלולריות מפנות אותו למוקד המקומי. לא בכל מדינה. */
export const GENERIC_112: EmergencyInfo = { country: 'מדינה לא מזוהה', source: 'תקן GSM: 112 כמספר חירום ברשתות סלולריות', numbers: [{ n: '112', label: 'חירום ברוב הרשתות הסלולריות' }], verified: false, known: false };

export function emergencyFor(tz: string | null): EmergencyInfo {
  if (!tz) return GENERIC_112;
  if (BY_TZ[tz]) return BY_TZ[tz];
  if (tz.startsWith('Australia/')) return row('אוסטרליה', 'ממשלת אוסטרליה', ['000', 'חירום כללי'], ['112', 'חירום מטלפון נייד']);
  if (tz.startsWith('Europe/')) return EU112;
  return GENERIC_112;
}

export interface ShareInput {
  name: string;
  tz: string;
  departUtc: number;
  endUtc: number;
  lengthM: number;
  ascentM: number | null;
  /** משפט הסיכום של התחזית וגיל הנתונים, או null כשאין תחזית */
  forecast: { summary: string; fetchedAt: number } | null;
  /** שורת אזהרת גשם במעלה האגן, אם יש */
  flood: string | null;
  start: [number, number];
  end: [number, number];
  fmtDayTime: (t: number) => string;
  fmtTime: (t: number) => string;
}

export interface ShareParts { forecast: boolean; flood: boolean; coords: boolean }

const head = (s: ShareInput) => [
  `יציאה: ${s.fmtDayTime(s.departUtc)}`,
  `סיום צפוי: ${s.fmtDayTime(s.endUtc)} (שעון המסלול)`,
  `אורך: ${(s.lengthM / 1000).toFixed(1)} ק"מ${s.ascentM != null ? `, עלייה ${Math.round(s.ascentM)} מ'` : ''}`,
];
const where = (s: ShareInput) => [`התחלה: ${coords(...s.start)} ${mapsLink(...s.start)}`, `סיום: ${coords(...s.end)} ${mapsLink(...s.end)}`];

/** סיכום קצר לשיתוף. כולל רק את החלקים שהמשתמש בחר. */
export function shareText(s: ShareInput, parts: ShareParts): string {
  const lines = [`טיול: ${s.name}`, ...head(s)];
  if (parts.forecast) lines.push(s.forecast ? `תחזית (Open-Meteo, נמשכה ${s.fmtDayTime(s.forecast.fetchedAt)}): ${s.forecast.summary}` : 'תחזית: לא נבדקה.');
  if (parts.flood && s.flood) lines.push(s.flood);
  if (parts.coords) lines.push(...where(s));
  return lines.join('\n');
}

/** תוכנית טיול לאיש קשר: מתי לדאוג ולמי להתקשר */
export function contactPlan(s: ShareInput, marginH: number, withCoords: boolean, em: EmergencyInfo): string {
  const alarm = s.endUtc + marginH * 3600000;
  const lines = [`תוכנית טיול: ${s.name}`, ...head(s)];
  if (withCoords) lines.push(...where(s));
  const call = em.numbers[0];
  lines.push('', `אם לא יצרתי קשר עד ${s.fmtDayTime(alarm)}, נסה להתקשר אליי.`,
    `אם אין מענה, התקשר ל-${call.n} (${call.label}${em.known ? `, ${em.country}` : ''}) ומסור את הפרטים האלה.`);
  return lines.join('\n');
}

export function sosText(lat: number, lon: number, accM: number | null, timeText: string): string {
  return `חירום. המיקום שלי: ${coords(lat, lon)}${accM != null ? ` (דיוק ±${Math.round(accM)} מ')` : ''}, נכון ל-${timeText}. ${mapsLink(lat, lon)}`;
}

// ---------- הגעה לנקודת ההתחלה ----------

/** קישורי ניווט ברכב לנקודה, באפליקציות הניווט הנפוצות. הקישור פותח את האפליקציה אם היא מותקנת, אחרת את האתר שלה. */
export function driveLinks(lat: number, lon: number): { waze: string; google: string; apple: string } {
  const ll = `${lat.toFixed(5)},${lon.toFixed(5)}`;
  return {
    waze: `https://waze.com/ul?ll=${ll}&navigate=yes`,
    google: `https://www.google.com/maps/dir/?api=1&destination=${ll}&travelmode=driving`,
    apple: `https://maps.apple.com/?daddr=${ll}&dirflg=d`,
  };
}

/** הודעה למשתתפים: איפה נפגשים, מתי יוצאים, וקישורי ניווט לנקודת ההתחלה */
export function startPointText(s: ShareInput, withTime: boolean): string {
  const [lat, lon] = s.start;
  const l = driveLinks(lat, lon);
  return [
    `${s.name}: נקודת ההתחלה`,
    ...(withTime ? [`יציאה למסלול: ${s.fmtDayTime(s.departUtc)} (שעון המסלול)`] : []),
    `קואורדינטות: ${lat.toFixed(5)}, ${lon.toFixed(5)}`,
    '',
    `Waze: ${l.waze}`,
    `Google Maps: ${l.google}`,
    `Apple Maps: ${l.apple}`,
    '',
    'הנקודה היא תחילת המסלול עצמו. ייתכן שהחניה או סוף הכביש נמצאים במרחק ממנה.',
  ].join('\n');
}

// ---------- ייצוא המסלול לשעון ----------

const gx = (t: string) => t.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]!)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

/** שם קובץ בטוח: אותיות לטיניות וספרות בלבד, כי חלק מאפליקציות השעונים נכשלות בשמות קבצים בעברית */
export function gpxFileName(name: string): string {
  const ascii = name.normalize('NFKD').replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 40);
  return `${ascii || 'trekweather-route'}.gpx`;
}

/**
 * המסלול המתוכנן כקובץ GPX 1.1 תקני: מקטע track אחד עם גבהים ובלי חותמות זמן,
 * כדי שאפליקציות השעונים (Garmin Connect, COROS) יקראו אותו כמסלול לניווט ולא כפעילות שבוצעה.
 */
/** נקודת ציון לקובץ השעון. sym הוא שם סמל בסגנון Garmin; אפליקציה שלא מכירה אותו מתעלמת ממנו. */
export interface GpxWpt { lat: number; lon: number; ele?: number | null; name: string; desc?: string; sym?: string }

/** מספר נקודות הציון המרבי בקובץ: שעונים מגבילים את מספר הנקודות במסלול */
export const GPX_WPT_MAX = 100;

export function routeGpx(name: string, lat: number[], lon: number[], ele: (number | null)[] | null, wpts: GpxWpt[] = []): string {
  // מסלול מעגלי: באייפון, Garmin Connect דווח כמסרב לייבא קובץ שנקודת הסיום שלו זהה לנקודת ההתחלה.
  // לכן הנקודה האחרונה מוזזת במיליונית מעלה (כ-11 ס"מ) צפונה. אין לזה השפעה על הניווט.
  const n = lat.length;
  const closed = n > 2 && lat[n - 1].toFixed(6) === lat[0].toFixed(6) && lon[n - 1].toFixed(6) === lon[0].toFixed(6);
  const pts = lat.map((la0, i) => {
    const la = closed && i === n - 1 ? la0 + 0.000001 * (la0 < 89.9 ? 1 : -1) : la0;
    const e = ele?.[i];
    return `<trkpt lat="${la.toFixed(6)}" lon="${lon[i].toFixed(6)}">${e != null && Number.isFinite(e) ? `<ele>${e.toFixed(1)}</ele>` : ''}</trkpt>`;
  });
  // לפי תקן GPX 1.1 נקודות הציון באות לפני ה-track
  const w = wpts.slice(0, GPX_WPT_MAX).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)).map((p) =>
    `<wpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${p.ele != null && Number.isFinite(p.ele) ? `<ele>${p.ele.toFixed(1)}</ele>` : ''}<name>${gx(p.name.slice(0, 60))}</name>${p.desc ? `<desc>${gx(p.desc.slice(0, 200))}</desc>` : ''}${p.sym ? `<sym>${gx(p.sym)}</sym>` : ''}</wpt>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="TrekWeather" xmlns="http://www.topografix.com/GPX/1/1">\n<metadata><name>${gx(name)}</name></metadata>\n${w.length ? w.join('\n') + '\n' : ''}<trk><name>${gx(name)}</name><type>hiking</type><trkseg>\n${pts.join('\n')}\n</trkseg></trk>\n</gpx>\n`;
}
