import type { ParsedGpx, Pt, Waypoint } from './types';

export class GpxError extends Error {}

/** גודל מרבי של קובץ GPX בתווים (כ-60MB). מעבר לכך הדפדפן בטלפון עלול לקרוס. */
export const MAX_GPX_CHARS = 60_000_000;

function num(v: string | null | undefined): number {
  if (v == null) return NaN;
  const t = v.trim();
  if (t === '') return NaN;
  return Number(t);
}

function childText(el: Element, name: string): string | null {
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
    if (c.localName === name) return c.textContent;
  }
  return null;
}

function readPoint(el: Element): Pt | null {
  const lat = num(el.getAttribute('lat'));
  const lon = num(el.getAttribute('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const e = num(childText(el, 'ele'));
  const tText = childText(el, 'time');
  const t = tText ? Date.parse(tText.trim()) : NaN;
  return {
    lat,
    lon,
    ele: Number.isFinite(e) && e > -500 && e < 9500 ? e : null,
    time: Number.isFinite(t) ? t : null,
  };
}

/**
 * קריאה בטוחה של GPX: דוחה DOCTYPE ו-ENTITY (מונע XXE ו"מיליארד צחוקים"),
 * אינה טוענת משאבים חיצוניים, ומתעלמת מכל מה שאינו track, route או waypoint.
 */
export function parseGpx(text: string, fallbackName = 'מסלול'): ParsedGpx {
  if (text.length > MAX_GPX_CHARS) throw new GpxError('הקובץ גדול מדי (מעל 60MB). נסה לפשט את המסלול לפני הטעינה.');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (/<!DOCTYPE/i.test(text) || /<!ENTITY/i.test(text)) {
    throw new GpxError('הקובץ מכיל הגדרות DOCTYPE או ENTITY ולכן נדחה מטעמי בטיחות.');
  }
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(text, 'application/xml');
  } catch {
    throw new GpxError('לא ניתן לקרוא את הקובץ: ה-XML פגום.');
  }
  const root = doc.documentElement;
  if (!root || doc.getElementsByTagName('parsererror').length > 0 || root.localName === 'parsererror') {
    throw new GpxError('הקובץ פגום: ה-XML אינו תקין (ייתכן שההורדה נקטעה).');
  }
  if (root.localName !== 'gpx') throw new GpxError('זה אינו קובץ GPX (חסר אלמנט gpx).');

  const warnings: string[] = [];
  const points: Pt[] = [];
  const segmentStarts: number[] = [];
  let invalid = 0;
  let source: 'trk' | 'rte' = 'trk';
  let name = '';

  const collect = (els: HTMLCollectionOf<Element>) => {
    const start = points.length;
    for (let i = 0; i < els.length; i++) {
      const p = readPoint(els[i]);
      if (p) points.push(p);
      else invalid++;
    }
    if (points.length > start) segmentStarts.push(start);
  };

  const trks = doc.getElementsByTagNameNS('*', 'trk');
  for (let t = 0; t < trks.length; t++) {
    if (!name) name = (childText(trks[t], 'name') ?? '').trim();
    const segs = trks[t].getElementsByTagNameNS('*', 'trkseg');
    for (let s = 0; s < segs.length; s++) collect(segs[s].getElementsByTagNameNS('*', 'trkpt'));
  }
  if (points.length < 2) {
    points.length = 0;
    segmentStarts.length = 0;
    source = 'rte';
    const rtes = doc.getElementsByTagNameNS('*', 'rte');
    for (let r = 0; r < rtes.length; r++) {
      if (!name) name = (childText(rtes[r], 'name') ?? '').trim();
      collect(rtes[r].getElementsByTagNameNS('*', 'rtept'));
    }
  }
  if (points.length < 2) throw new GpxError('לא נמצא בקובץ מסלול (track או route) עם שתי נקודות לפחות.');

  const waypoints: Waypoint[] = [];
  const wpts = doc.getElementsByTagNameNS('*', 'wpt');
  for (let i = 0; i < wpts.length && waypoints.length < 500; i++) {
    const p = readPoint(wpts[i]);
    if (!p) continue;
    waypoints.push({ lat: p.lat, lon: p.lon, ele: p.ele, name: (childText(wpts[i], 'name') ?? '').trim().slice(0, 80) });
  }

  if (!name) {
    const meta = doc.getElementsByTagNameNS('*', 'metadata')[0];
    if (meta) name = (childText(meta, 'name') ?? '').trim();
  }
  if (invalid > 0) warnings.push(`${invalid} נקודות עם קואורדינטות לא תקינות הושמטו.`);
  if (segmentStarts.length > 1) warnings.push(`המסלול מורכב מ-${segmentStarts.length} מקטעים שחוברו ברצף.`);
  const withEle = points.reduce((n, p) => n + (p.ele != null ? 1 : 0), 0);
  if (withEle === 0) warnings.push('בקובץ אין נתוני גובה.');
  else if (withEle < points.length) warnings.push(`ב-${points.length - withEle} נקודות חסר גובה והוא הושלם באינטרפולציה.`);

  return {
    name: (name || fallbackName).slice(0, 80),
    points,
    segmentStarts,
    waypoints,
    source,
    hasTime: points.some((p) => p.time != null),
    warnings,
  };
}
