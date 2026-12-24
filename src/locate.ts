/** מיקום GPS ביחס למסלול */

export interface RouteFix {
  /** מרחק מהמסלול במטרים */
  offM: number;
  /** מרחק לאורך המסלול עד הנקודה הקרובה, במטרים */
  alongM: number;
  lat: number;
  lon: number;
}

const R = 6371008.8;
const rad = Math.PI / 180;

/**
 * הנקודה הקרובה ביותר על המסלול. כל מקטע מוטל למישור מקומי (קירוב שווה-מלבני),
 * מדויק דיו למקטעים של עשרות מטרים. hintAlongM מעדיף התאמה קרובה למיקום הקודם
 * כשהמסלול חוצה את עצמו או חוזר באותה דרך.
 */
export function nearestOnRoute(lat: number[], lon: number[], dist: number[], pLat: number, pLon: number, hintAlongM?: number): RouteFix | null {
  if (lat.length < 2) return null;
  const cos = Math.cos(pLat * rad);
  const px = pLon * rad * cos * R;
  const py = pLat * rad * R;
  let best: RouteFix | null = null;
  let bestScore = Infinity;
  for (let i = 0; i < lat.length - 1; i++) {
    const ax = lon[i] * rad * cos * R, ay = lat[i] * rad * R;
    const bx = lon[i + 1] * rad * cos * R, by = lat[i + 1] * rad * R;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
    const qx = ax + t * dx, qy = ay + t * dy;
    const off = Math.hypot(px - qx, py - qy);
    const along = dist[i] + t * (dist[i + 1] - dist[i]);
    // ענישה קלה על קפיצה רחוקה מהמיקום הקודם לאורך המסלול
    const score = off + (hintAlongM == null ? 0 : Math.min(60, Math.abs(along - hintAlongM) * 0.02));
    if (score < bestScore) {
      bestScore = score;
      best = { offM: off, alongM: along, lat: lat[i] + t * (lat[i + 1] - lat[i]), lon: lon[i] + t * (lon[i + 1] - lon[i]) };
    }
  }
  return best;
}

/**
 * שעת סיום מעודכנת: הזמן שנותר לפי התוכנית מהנקודה הנוכחית ועד הסוף (כולל הפסקות ולינות שנותרו),
 * מתחיל מעכשיו.
 */
export function updatedEnd(nowMs: number, alongM: number, arriveAt: (m: number) => number, plannedEndMs: number): number {
  return nowMs + Math.max(0, plannedEndMs - arriveAt(alongM));
}
