/** מדידת מרחק על המפה מנקודה לנקודה: מרחק בקו אווירי לכל קטע, סכום וכיוון. לוגיקה בלבד. */
import { haversine } from './geo';
import { bearing } from './nav';

export interface MeasureStats {
  /** אורך כל קטע, במטרים */
  legs: number[];
  totalM: number;
  /** כיוון הקטע האחרון, במעלות מהצפון; null כשיש פחות משתי נקודות */
  lastBearing: number | null;
  /** מרחק בקו ישר מהנקודה הראשונה לאחרונה */
  directM: number;
}

/** נקודות כ-[lat, lon] */
export function measureStats(pts: [number, number][]): MeasureStats {
  const legs: number[] = [];
  for (let i = 1; i < pts.length; i++) legs.push(haversine(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
  const n = pts.length;
  return {
    legs,
    totalM: legs.reduce((a, b) => a + b, 0),
    lastBearing: n >= 2 ? bearing(pts[n - 2][0], pts[n - 2][1], pts[n - 1][0], pts[n - 1][1]) : null,
    directM: n >= 2 ? haversine(pts[0][0], pts[0][1], pts[n - 1][0], pts[n - 1][1]) : 0,
  };
}
