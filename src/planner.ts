/** טיוטת מסלול שמתוכנן על המפה: נקודות עיגון ומקטעים ביניהן. לוגיקה בלבד. */
import { distM } from './router';
import type { ParsedGpx } from './types';

export interface Anchor { lat: number; lon: number; snapped: boolean }
/** legs[i] מחבר את anchors[i] ל-anchors[i+1]; קואורדינטות [lon, lat] */
export interface Draft { anchors: Anchor[]; legs: [number, number][][] }

export const emptyDraft = (): Draft => ({ anchors: [], legs: [] });

export function addPoint(d: Draft, anchor: Anchor, leg: [number, number][] | null): Draft {
  if (d.anchors.length === 0) return { anchors: [anchor], legs: [] };
  const prev = d.anchors[d.anchors.length - 1];
  return { anchors: [...d.anchors, anchor], legs: [...d.legs, leg ?? [[prev.lon, prev.lat], [anchor.lon, anchor.lat]]] };
}

export function undo(d: Draft): Draft {
  return d.anchors.length <= 1 ? emptyDraft() : { anchors: d.anchors.slice(0, -1), legs: d.legs.slice(0, -1) };
}

export function draftCoords(d: Draft): [number, number][] {
  const out: [number, number][] = [];
  for (const leg of d.legs) for (const c of leg) {
    const last = out[out.length - 1];
    if (!last || last[0] !== c[0] || last[1] !== c[1]) out.push(c);
  }
  return out;
}

export function draftLength(d: Draft): number {
  const c = draftCoords(d);
  let m = 0;
  for (let i = 1; i < c.length; i++) m += distM(c[i - 1][1], c[i - 1][0], c[i][1], c[i][0]);
  return m;
}

/** מוסיף נקודות ביניים כך שהמרווח לא יעלה על maxM: קו ישר ארוך צריך נקודות לגבהים ולתחזית */
export function densify(coords: [number, number][], maxM = 50): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < coords.length; i++) {
    if (i > 0) {
      const a = coords[i - 1], b = coords[i];
      const n = Math.ceil(distM(a[1], a[0], b[1], b[0]) / maxM);
      for (let k = 1; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    }
    out.push(coords[i]);
  }
  return out;
}

export const PLANNED_WARNING = 'המסלול תוכנן על המפה לפי נתוני OpenStreetMap, שאינם מאומתים. שביל שמופיע במפה אינו מבטיח שאפשר לעבור בו בשטח.';
export const FREE_WARNING = 'חלק מהמסלול צויר בקו ישר ולא לאורך שביל. האורך, העלייה וזמן ההליכה שם הם הערכה גסה.';

export function draftToGpx(d: Draft, name: string): ParsedGpx {
  const hasFree = d.anchors.some((a, i) => i > 0 && (!a.snapped || !d.anchors[i - 1].snapped)) || d.legs.some((l) => l.length === 2 && distM(l[0][1], l[0][0], l[1][1], l[1][0]) > 300);
  return {
    name,
    points: densify(draftCoords(d)).map(([lon, lat]) => ({ lat, lon, ele: null, time: null })),
    segmentStarts: [0],
    waypoints: [],
    source: 'rte',
    hasTime: false,
    warnings: hasFree ? [PLANNED_WARNING, FREE_WARNING] : [PLANNED_WARNING],
  };
}
