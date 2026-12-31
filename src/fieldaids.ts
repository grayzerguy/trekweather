/** עזרי שטח שעובדים בלי רשת: כיוון ומרחק לנקודת החזרה, וכמה אור יום נשאר. חישוב בלבד, בלי מסך. */
import { angleDiff, bearing, compassName, distM } from './nav';
import { dayLight } from './planning';

export interface HomePoint { lat: number; lon: number; name: string; at: number }

export function validHome(v: unknown): HomePoint | null {
  const p = v as HomePoint | null;
  return p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180 && typeof p.name === 'string' && Number.isFinite(p.at) ? p : null;
}

export interface HomeGuide {
  distM: number;
  /** כיוון מצפן אל הנקודה, 0 עד 360 */
  bearing: number;
  compass: string;
  /** סטייה מכיוון ההליכה או המצפן: שלילי משמאל, חיובי מימין. null כשהכיוון שלך אינו ידוע. */
  turn: number | null;
  arrived: boolean;
}

export function homeGuide(lat: number, lon: number, home: Pick<HomePoint, 'lat' | 'lon'>, heading: number | null): HomeGuide {
  const d = distM(lat, lon, home.lat, home.lon);
  const b = (bearing(lat, lon, home.lat, home.lon) + 360) % 360;
  return { distM: d, bearing: b, compass: compassName(b), turn: heading == null || d < 15 ? null : angleDiff(b, heading), arrived: d < 30 };
}

/** הוראה מילולית לפי הסטייה */
export function turnText(turn: number | null): string {
  if (turn == null) return '';
  const a = Math.abs(turn);
  if (a <= 15) return 'ישר קדימה';
  if (a >= 150) return 'מאחוריך';
  return `${a < 60 ? 'מעט ' : ''}${turn < 0 ? 'שמאלה' : 'ימינה'}`;
}

export interface LightLeft {
  /** 'day' עד השקיעה, 'dusk' בין השקיעה לחושך, 'night' אחרי החושך ועד עלות השחר */
  state: 'day' | 'dusk' | 'night';
  sunset: number | null;
  /** סוף הדמדומים האזרחיים: מכאן חשוך להליכה בלי פנס */
  dark: number | null;
  /** דקות עד החושך; 0 בלילה; null כשהשמש אינה שוקעת היום (קווי רוחב גבוהים) */
  minToDark: number | null;
  minToSunset: number | null;
}

export function lightLeft(lat: number, lon: number, now: number): LightLeft {
  const dl = dayLight(lat, lon, now);
  if (dl.sunset == null || dl.dusk == null || dl.dawn == null) return { state: 'day', sunset: dl.sunset, dark: dl.dusk, minToDark: null, minToSunset: null };
  if (now >= dl.dusk || now < dl.dawn) return { state: 'night', sunset: dl.sunset, dark: dl.dusk, minToDark: 0, minToSunset: 0 };
  const min = (t: number) => Math.max(0, Math.round((t - now) / 60000));
  return { state: now >= dl.sunset ? 'dusk' : 'day', sunset: dl.sunset, dark: dl.dusk, minToDark: min(dl.dusk), minToSunset: min(dl.sunset) };
}

/**
 * רמת דחיפות: 0 רגיל, 1 שים לב, 2 דחוף.
 * עם זמן הליכה שנותר: דחוף כשהוא ארוך מהאור שנותר, שים לב כשהמרווח קטן מחצי שעה.
 * בלי מסלול: שים לב משעה לפני החושך, דחוף מחצי שעה.
 */
export function lightLevel(l: LightLeft, walkLeftMin: number | null): 0 | 1 | 2 {
  if (l.minToDark == null) return 0;
  if (l.state === 'night') return 2;
  if (walkLeftMin != null && walkLeftMin > 1) {
    if (walkLeftMin > l.minToDark) return 2;
    if (walkLeftMin > l.minToDark - 30) return 1;
    return 0;
  }
  return l.minToDark <= 30 ? 2 : l.minToDark <= 60 ? 1 : 0;
}

export const hm = (min: number) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, '0')}`;
