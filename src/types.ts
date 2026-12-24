/** נקודת מסלול. time באלפיות שנייה (UTC) או null. */
export interface Pt {
  lat: number;
  lon: number;
  ele: number | null;
  time: number | null;
}

export interface Waypoint {
  lat: number;
  lon: number;
  ele: number | null;
  name: string;
}

export interface ParsedGpx {
  name: string;
  points: Pt[];
  /** אינדקס ההתחלה של כל מקטע בתוך points */
  segmentStarts: number[];
  waypoints: Waypoint[];
  source: 'trk' | 'rte';
  hasTime: boolean;
  warnings: string[];
}

export interface Plan {
  /** שעת יציאה ב-UTC (אלפיות שנייה) */
  departUtc: number;
  speedKmh: number;
  ascentMPerH: number;
  /** דקות מנוחה לכל שעת הליכה */
  restMinPerHour: number;
  breaks: { km: number; min: number }[];
  /** לינה: בק"מ הנתון עוצרים וממשיכים בשעה המקומית resume (HH:MM) */
  nights: { km: number; resume: string }[];
}

export type ElevationSource = 'gpx' | 'gpx-partial' | 'copernicus' | 'none';

export interface Trip {
  id: string;
  name: string;
  /** תיקייה ברשימת הטיולים; ריק או חסר = בלי תיקייה */
  folder?: string;
  createdAt: number;
  lat: number[];
  lon: number[];
  /** גובה גולמי; NaN כשחסר */
  ele: number[];
  eleSource: ElevationSource;
  waypoints: Waypoint[];
  tz: string;
  plan: Plan;
  forecast: Forecast | null;
  /** בדיקת גשם במעלה האגן האחרונה, אם בוצעה */
  flood?: import('./flood').FloodCheck | null;
  /** שתי הבדיקות האחרונות של התחזית, להצגת "מה השתנה" */
  lastCheck?: import('./planning').Snapshot | null;
  prevCheck?: import('./planning').Snapshot | null;
  /** נקודות מים, מחסה ומילוט מ-OpenStreetMap */
  pois?: import('./poi').RoutePois | null;
  air?: import('./airq').AirQuality | null;
  airError?: string;
  warnings: string[];
}

export type ModelSeries = Record<string, (number | null)[]>;

export interface ForecastPoint {
  /** מרחק לאורך המסלול במטרים */
  distM: number;
  lat: number;
  lon: number;
  ele: number;
  isPeak: boolean;
  /** זמנים בשניות UTC */
  times: number[];
  /** model -> variable -> ערכים שעתיים */
  data: Record<string, ModelSeries>;
  /** רמות לחץ, רק לפסגות: model -> variable -> ערכים */
  levels?: number[];
  levelData?: Record<string, ModelSeries>;
}

export interface Forecast {
  fetchedAt: number;
  models: string[];
  /** זמן אתחול ריצת המודל בשניות UTC, אם התקבל */
  modelRuns: Record<string, number | null>;
  points: ForecastPoint[];
}
