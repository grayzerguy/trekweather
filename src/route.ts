import type { ParsedGpx, Plan, Trip } from './types';
import type { Settings } from './settings';
import {
  ascentDescent, cumulativeDistance, fillElevation, findPeaks, interpAt, samplePoints, smoothElevation, thinIndices,
  type Peak, type Sample,
} from './geo';
import { computeTimeline, type Timeline } from './pace';
import { localParts, localToUtc } from './tz';
import tzlookup from 'tz-lookup';

/** ברירת מחדל ליציאה: מחר ב-06:00 בשעון המקומי של המסלול */
export function defaultDeparture(tz: string, now = Date.now()): number {
  const p = localParts(now + 86400000, tz);
  return localToUtc(p.y, p.mo, p.d, 6, 0, tz);
}

export function defaultPlan(settings: Settings, tz: string): Plan {
  return {
    departUtc: defaultDeparture(tz),
    speedKmh: settings.speedKmh,
    ascentMPerH: settings.ascentMPerH,
    restMinPerHour: settings.restMinPerHour,
    breaks: [],
    nights: [],
  };
}

/**
 * אזור הזמן של המסלול לפי נקודת ההתחלה. ביהודה ושומרון ובעזה מאגר אזורי הזמן מחזיר
 * Asia/Hebron או Asia/Gaza, שבהם מועדי שעון הקיץ שונים בכמה ימים בשנה משעון ישראל.
 * מטיילים מישראל פועלים לפי שעון ישראל, ולכן שני האזורים ממופים ל-Asia/Jerusalem.
 */
export function routeTimeZone(lat: number, lon: number): string {
  const tz = tzlookup(lat, lon);
  return tz === 'Asia/Hebron' || tz === 'Asia/Gaza' ? 'Asia/Jerusalem' : tz;
}

/** בונה טיול מ-GPX מפוענח: מדלל נקודות, קובע אזור זמן ושומר גבהים גולמיים */
export function tripFromGpx(gpx: ParsedGpx, settings: Settings): Trip {
  const lat0 = gpx.points.map((p) => p.lat);
  const lon0 = gpx.points.map((p) => p.lon);
  const keep = thinIndices(lat0, lon0);
  const lat = keep.map((i) => lat0[i]);
  const lon = keep.map((i) => lon0[i]);
  const ele = keep.map((i) => gpx.points[i].ele ?? NaN);
  const known = ele.filter(Number.isFinite).length;
  const warnings = gpx.warnings.slice();
  if (keep.length < gpx.points.length * 0.9) warnings.push(`המסלול דולל מ-${gpx.points.length.toLocaleString('he')} ל-${keep.length.toLocaleString('he')} נקודות.`);
  let tz = 'UTC';
  try {
    tz = routeTimeZone(lat[0], lon[0]);
  } catch {
    warnings.push('לא ניתן לקבוע את אזור הזמן של המסלול; השעות מוצגות ב-UTC.');
  }
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: gpx.name,
    createdAt: Date.now(),
    lat, lon, ele,
    eleSource: known === 0 ? 'none' : known < ele.length ? 'gpx-partial' : 'gpx',
    waypoints: gpx.waypoints,
    tz,
    plan: defaultPlan(settings, tz),
    forecast: null,
    warnings,
  };
}

export interface Derived {
  dist: number[];
  /** גובה מוחלק; אפסים כשאין נתוני גובה */
  ele: number[];
  hasEle: boolean;
  totalM: number;
  ascent: number;
  descent: number;
  maxEle: number;
  minEle: number;
  peaks: Peak[];
  samples: Sample[];
  timeline: Timeline;
  arriveAt: (distM: number) => number;
}

export function derive(trip: Trip, settings: Settings): Derived {
  const dist = cumulativeDistance(trip.lat, trip.lon);
  const filled = fillElevation(dist, trip.ele);
  const hasEle = filled != null;
  const ele = hasEle ? smoothElevation(dist, filled.ele) : new Array<number>(dist.length).fill(0);
  const { ascent, descent } = hasEle ? ascentDescent(ele) : { ascent: 0, descent: 0 };
  const peaks = hasEle ? findPeaks(ele) : [];
  const samples = samplePoints(dist, peaks, settings.stepKm * 1000);
  const timeline = computeTimeline(dist, ele, trip.plan, trip.tz);
  let maxEle = -Infinity;
  let minEle = Infinity;
  for (const e of ele) {
    if (e > maxEle) maxEle = e;
    if (e < minEle) minEle = e;
  }
  return {
    dist, ele, hasEle,
    totalM: dist[dist.length - 1] ?? 0,
    ascent, descent, maxEle, minEle, peaks, samples, timeline,
    arriveAt: (d: number) => interpAt(dist, timeline.arrive, d),
  };
}

/** נקודות לבקשת גבהים כשאין גובה ב-GPX: עד 400 נקודות במרווח אחיד */
export function elevationRequestIndices(n: number, max = 400): number[] {
  if (n <= max) return Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];
  for (let k = 0; k < max; k++) out.push(Math.round((k * (n - 1)) / (max - 1)));
  return Array.from(new Set(out));
}

/**
 * הופך את כיוון המסלול: הסוף נעשה התחלה. הפסקות ולינות עוברות למרחק המקביל מהקצה השני.
 * התחזית וכל בדיקה שנעשתה לפי שעות ההגעה נמחקות, כי השעות לאורך המסלול משתנות.
 */
export function reverseTrip(trip: Trip): Trip {
  const d = cumulativeDistance(trip.lat, trip.lon);
  const totalKm = (d[d.length - 1] ?? 0) / 1000;
  const flip = (km: number) => Math.max(0, Math.round((totalKm - km) * 100) / 100);
  return {
    ...trip,
    lat: trip.lat.slice().reverse(),
    lon: trip.lon.slice().reverse(),
    ele: trip.ele.slice().reverse(),
    plan: {
      ...trip.plan,
      breaks: trip.plan.breaks.map((b) => ({ ...b, km: flip(b.km) })).sort((a, b) => a.km - b.km),
      nights: trip.plan.nights.map((n) => ({ ...n, km: flip(n.km) })).sort((a, b) => a.km - b.km),
    },
    forecast: null, flood: null, lastCheck: null, prevCheck: null, pois: null, air: null, airError: undefined,
  };
}
