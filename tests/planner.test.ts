import { describe, expect, it } from 'vitest';
import { addPoint, densify, draftCoords, draftLength, draftToGpx, emptyDraft, undo, FREE_WARNING, PLANNED_WARNING } from '../src/planner';
import { distM } from '../src/router';

const A = { lat: 31.46, lon: 35.38, snapped: true }, B = { lat: 31.47, lon: 35.38, snapped: true }, C = { lat: 31.47, lon: 35.39, snapped: false };

describe('טיוטת מסלול מתוכנן', () => {
  it('הוספה, חיבור מקטעים בלי כפילויות, אורך וביטול', () => {
    let d = addPoint(emptyDraft(), A, null);
    expect(draftCoords(d)).toEqual([]);
    d = addPoint(d, B, [[35.38, 31.46], [35.381, 31.465], [35.38, 31.47]]);
    d = addPoint(d, C, null); // קו ישר
    expect(draftCoords(d)).toEqual([[35.38, 31.46], [35.381, 31.465], [35.38, 31.47], [35.39, 31.47]]);
    expect(draftLength(d)).toBeGreaterThan(distM(A.lat, A.lon, B.lat, B.lon) + 900);
    d = undo(d);
    expect(d.anchors.length).toBe(2);
    expect(undo(undo(d)).anchors.length).toBe(0);
  });
  it('קו ישר ארוך מקבל נקודות ביניים', () => {
    const c = densify([[35.38, 31.46], [35.38, 31.47]]); // 1,112 מ'
    expect(c.length).toBe(24);
    for (let i = 1; i < c.length; i++) expect(distM(c[i - 1][1], c[i - 1][0], c[i][1], c[i][0])).toBeLessThanOrEqual(50.5);
  });
  it('המסלול שנשמר: בלי גבהים, עם אזהרות מתאימות', () => {
    let d = addPoint(addPoint(emptyDraft(), A, null), B, [[35.38, 31.46], [35.381, 31.465], [35.38, 31.47]]);
    let g = draftToGpx(d, 'בדיקה');
    expect(g.warnings).toEqual([PLANNED_WARNING]);
    expect(g.points.every((p) => p.ele == null)).toBe(true);
    expect(g.points.length).toBeGreaterThan(20);
    g = draftToGpx(addPoint(d, C, null), 'בדיקה');
    expect(g.warnings).toEqual([PLANNED_WARNING, FREE_WARNING]);
  });
});
