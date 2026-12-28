export interface Thresholds {
  /** משבי רוח בקמ"ש: זהירות, אזהרה, סכנה */
  gust: [number, number, number];
  /** wind chill במעלות צלזיוס (ערכים יורדים) */
  windChill: [number, number, number];
  /** מדד אי-נוחות (עומס חום) */
  heat: [number, number, number];
  /** גשם במ"מ לשעה */
  rain: [number, number, number];
  /** שלג בס"מ לשעה */
  snow: [number, number, number];
  /** מדד UV */
  uv: [number, number, number];
  /** גשם חזוי באגן שמעל המסלול, במ"מ ב-24 השעות שלפני ההגעה */
  upstreamRain: [number, number, number];
  /** שטח היקוות מינימלי (קמ"ר) כדי שקטע מסלול ייחשב "בנחל" */
  wadiMinKm2: number;
  /** CAPE ב-J/kg: זהירות, אזהרה (רק כשיש משקעים בתחזית) */
  cape: [number, number];
  /** פערים בין מודלים שמעליהם "ודאות נמוכה" */
  spreadTemp: number;
  spreadGust: number;
  spreadRain: number;
  /** טווח תחזית בימים שמעליו "ודאות נמוכה" */
  lowConfDays: number;
}

export interface Settings {
  /** מקור הרדאר: auto (LibreWXR ואז RainViewer), librewxr או rainviewer */
  radarSource?: string;
  theme: 'auto' | 'light' | 'dark';
  speedKmh: number;
  ascentMPerH: number;
  restMinPerHour: number;
  stepKm: number;
  /** גובה מזערי בפסגה שממנו מחשבים רוח וטמפרטורה משכבות לחץ */
  peakLevelsMinEle: number;
  models: string[];
  /** שכבות המפה המוצגות */
  layers: { hillshade: boolean; contours: boolean; trails: boolean; slope?: boolean; snow?: boolean };
  /** ניווט: סף ההתראה על ירידה מהמסלול (מ'), צליל, מסך דלוק, הפעלת מיקום בפתיחה, וסיבוב המפה לכיוון ההליכה */
  nav: { offRouteM: number; sound: boolean; keepAwake: boolean; autoGps: boolean; headingUp: boolean; dark?: boolean; /** מכפיל לעובי קו המסלול במפת הניווט: 0.4 עד 2 */ routeWidth?: number };
  thresholds: Thresholds;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'auto',
  speedKmh: 4,
  ascentMPerH: 600,
  restMinPerHour: 0,
  stepKm: 2,
  peakLevelsMinEle: 1500,
  models: ['ecmwf_ifs025', 'gfs_seamless', 'icon_seamless'],
  layers: { hillshade: true, contours: true, trails: true },
  nav: { offRouteM: 50, sound: true, keepAwake: true, autoGps: false, headingUp: false },
  thresholds: {
    gust: [39, 50, 62],
    windChill: [-10, -28, -40],
    heat: [24, 26, 28],
    rain: [0.5, 2.5, 10],
    snow: [0.1, 1, 2.5],
    uv: [6, 8, 11],
    cape: [1000, 2500],
    upstreamRain: [0.5, 5, 20],
    wadiMinKm2: 3,
    spreadTemp: 5,
    spreadGust: 25,
    spreadRain: 2.5,
    lowConfDays: 5,
  },
};

export const MODEL_LABELS: Record<string, string> = {
  ecmwf_ifs025: 'ECMWF IFS',
  ecmwf_ifs: 'ECMWF IFS',
  gfs_seamless: 'NOAA GFS',
  ncep_gfs_seamless: 'NOAA GFS',
  icon_seamless: 'DWD ICON',
  dwd_icon_seamless: 'DWD ICON',
};

export const modelLabel = (m: string) => MODEL_LABELS[m] ?? m;

/** הסבר לכל סף: מאיפה נלקח. מוצג במסך ההגדרות. */
export const THRESHOLD_INFO: { key: keyof Thresholds; label: string; unit: string; source: string }[] = [
  {
    key: 'gust',
    label: 'משבי רוח',
    unit: 'קמ"ש',
    source:
      'סולם בופור: 39 קמ"ש = דרגה 6 (רוח חזקה), 50 = דרגה 7 (קשה ללכת נגד הרוח), 62 = דרגה 8 (סערה, ההליכה מופרעת מאוד).',
  },
  {
    key: 'windChill',
    label: 'קור מורגש (wind chill)',
    unit: '°C',
    source:
      'מדד wind chill של השירות המטאורולוגי הקנדי ו-NWS (נוסחת JAG/TI 2001). דרגות הסיכון של Environment Canada: מ-‎-10 סיכון בינוני, מ-‎-28 סיכון גבוה לכוויות קור, מ-‎-40 גבוה מאוד. הנוסחה תקפה רק מתחת ל-10°C וברוח מעל 4.8 קמ"ש.',
  },
  {
    key: 'heat',
    label: 'עומס חום (מדד אי-נוחות)',
    unit: '',
    source:
      'מדד אי-הנוחות של השירות המטאורולוגי: ממוצע הטמפרטורה היבשה והלחה. 24 = עומס בינוני, 26 = כבד, 28 = כבד מאוד. המדד מחושב בצל ואינו כולל קרינת שמש ישירה. הדרגות נלקחו מסיכום של מסמך השמ"ט ולא אומתו מול המקור.',
  },
  {
    key: 'rain',
    label: 'גשם',
    unit: 'מ"מ/שעה',
    source:
      'סיווג עוצמת גשם של WMO: מ-2.5 מ"מ/שעה גשם בינוני, מ-10 גשם חזק. הסף הראשון (0.5) נקבע באפליקציה כדי לסמן סלע רטוב, ואינו תקן.',
  },
  {
    key: 'snow',
    label: 'שלג',
    unit: 'ס"מ/שעה',
    source: 'NWS מגדיר שלג כבד מקצב של כ-2.5 ס"מ לשעה. שני הספים הנמוכים נקבעו באפליקציה ואינם תקן.',
  },
  {
    key: 'uv',
    label: 'קרינת UV',
    unit: 'מדד',
    source: 'מדד ה-UV העולמי של WHO: 6–7 גבוה, 8–10 גבוה מאוד, 11 ומעלה קיצוני.',
  },
  {
    key: 'upstreamRain',
    label: 'גשם במעלה האגן',
    unit: 'מ"מ ב-24 שעות',
    source:
      'אין סף רשמי שמעליו נחל שוטף: זה תלוי בעוצמת הגשם, בקרקע ובגודל האגן. הערכים נקבעו באפליקציה ומחמירים בכוונה, ונבדקים מול הנקודה והמודל הרטובים ביותר באגן. במדבר גם גשם מועט במעלה עלול להספיק. הבדיקה אינה מחליפה את אזהרות השירות המטאורולוגי.',
  },
  {
    key: 'cape',
    label: 'אי-יציבות (CAPE)',
    unit: 'J/kg',
    source:
      'NWS: מתחת ל-1000 אי-יציבות חלשה, 1000–2500 בינונית, מעל 2500 חזקה. NWS מדגיש שזה סולם יחסי למקום ולעונה. הסף נבדק רק כשיש משקעים בתחזית.',
  },
];

export const clampRouteWidth = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(2, Math.max(0.4, Math.round(v * 10) / 10)) : 1);

export function mergeSettings(saved: Partial<Settings> | null | undefined): Settings {
  const s = structuredClone(DEFAULT_SETTINGS);
  if (!saved) return s;
  Object.assign(s, saved);
  s.thresholds = { ...DEFAULT_SETTINGS.thresholds, ...(saved.thresholds ?? {}) };
  s.layers = { ...DEFAULT_SETTINGS.layers, ...(saved.layers ?? {}) };
  s.nav = { ...DEFAULT_SETTINGS.nav, ...(saved.nav ?? {}) };
  if (![30, 50, 100, 200].includes(s.nav.offRouteM)) s.nav.offRouteM = DEFAULT_SETTINGS.nav.offRouteM;
  s.nav.routeWidth = clampRouteWidth(s.nav.routeWidth);
  if (!Array.isArray(s.models) || s.models.length === 0) s.models = DEFAULT_SETTINGS.models.slice();
  return s;
}
