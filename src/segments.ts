import type { Derived } from './route';
import type { PointAssessment } from './assess';

export const LEVEL_COLORS = ['#1565c0', '#e0a800', '#e8590c', '#c1121f'];
export const MISSING_COLOR = '#6b7280';

/** מקטעי המסלול בין נקודות התחזית, כל אחד עם רמת הסיכון המחמירה של שני קצותיו */
export function riskSegments(d: Derived, points: PointAssessment[] | null): { fromM: number; toM: number; level: number }[] {
  if (!points || points.length < 2) return [{ fromM: 0, toM: d.totalM, level: -1 }];
  const out: { fromM: number; toM: number; level: number }[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    out.push({ fromM: a.distM, toM: b.distM, level: a.missing || b.missing ? -1 : Math.max(a.level, b.level) });
  }
  return out;
}

