/**
 * מחשבון מים וכרטיסי חירום. כל מספר וכל הנחיה כאן לקוחים ממקור רשמי שנקרא, עם קרדיט וקישור.
 * אין כאן הנחיות רפואיות בניסוח שלנו: במקום שלא נקרא מקור רשמי, הכרטיס מכיל רק מספר חירום וקישור.
 */

export const WATER_SOURCE = {
  name: 'משרד החינוך, אגף הבטיחות: "ניהול משק מים במסע בטיול בתנאי עומס חום"',
  url: 'https://meyda.education.gov.il/files/Bitachon/emergency/Water-management-in-heat-stress-trip-for-tour-guides.pdf',
};

/** מדרגות משך הפעילות שבטבלאות המסמך (שעות) */
export const WATER_BANDS = [1, 2, 4, 6, 8, 10];
/** ליטר לאדם לשעת פעילות, כולל הגיבוי הקבוצתי: כך יוצא הסך בטבלאות לכל הגילים */
export const WATER_RATE = { normal: 1, heavy: 1.25 };

export interface WaterPlan {
  /** מדרגת השעות מהטבלה שלפיה חושב, או null כשהמשך ארוך מהטבלה */
  bandH: number | null;
  /** true = עומס חום כבד, false = רגיל, null = אין תחזית ולכן לא ידוע */
  heavy: boolean | null;
  normalL: number;
  heavyL: number;
  /** הכמות לפי מצב החום הידוע; null כשהחום לא ידוע */
  litres: number | null;
  beyondTable: boolean;
}

/**
 * כמות מים לאדם לפי טבלאות משרד החינוך. לא ממציאים מעבר לטבלה: מעל 10 שעות מוחזרת שורת 10 השעות עם beyondTable.
 * heatMax = מדד אי-הנוחות המרבי החזוי במסלול, heavyFrom = הסף ל"עומס חום כבד" מההגדרות.
 */
export function waterPlan(hours: number, heatMax: number | null, heavyFrom: number): WaterPlan | null {
  if (!Number.isFinite(hours) || hours <= 0) return null;
  const band = WATER_BANDS.find((b) => hours <= b + 1e-9) ?? null;
  const b = band ?? WATER_BANDS[WATER_BANDS.length - 1];
  const heavy = heatMax == null || !Number.isFinite(heatMax) ? null : heatMax >= heavyFrom;
  const normalL = b * WATER_RATE.normal;
  const heavyL = b * WATER_RATE.heavy;
  return { bandH: band, heavy, normalL, heavyL, litres: heavy == null ? null : heavy ? heavyL : normalL, beyondTable: band == null };
}

export const litresText = (l: number) => `${Number.isInteger(l) ? l : l.toFixed(2).replace(/0$/, '')} ליטר`;

export interface AidSource { name: string; url: string }
export interface AidCard {
  id: string;
  title: string;
  /** מספר החירום בישראל לכרטיס הזה */
  call: { n: string; label: string };
  /** ציטוטים קצרים, מילה במילה, מהמקור */
  quotes: string[];
  /** שורה שלנו שאינה הנחיה: מה יש ומה אין בכרטיס */
  note: string | null;
  source: AidSource;
  /** מסמכים נוספים של אותו גוף שמהם נלקחו חלק מהציטוטים */
  extra?: AidSource[];
}

const MOE_HEAT: AidSource = { name: 'משרד החינוך: כרטיס מידע "טיולים בעומס חום כבד"', url: 'https://meyda.education.gov.il/files/noar/heat_load.pdf' };
const MOE_CARD: AidSource = { name: 'כרטיס מידע "פעילות חוץ בתנאי חום בקיץ"', url: 'https://meyda.education.gov.il/files/Bitachon/cartismeydahom.pdf' };
const RTG: AidSource = { name: 'רשות הטבע והגנים: כללי הטיול הבטוח', url: 'https://www.parks.org.il/new/betichut/' };
const MDA: AidSource = { name: 'מגן דוד אדום', url: 'https://www.mdais.org/' };

export const AID_CARDS: AidCard[] = [
  {
    id: 'heat', title: 'מכת חום והתייבשות', call: { n: '101', label: 'מד"א' },
    quotes: [
      'כאשר התסמינים הראשונים מופיעים, מצא מקום קריר, שתה מים ותנוח.',
      'הטיפול מורכב מ: מנוחה, בידוד, צינון והשקיה.',
      'סימני מכת חום: כאב ראש פועם, סחרחורת, בלבול עד הזיות, עור חם ויבש, טמפרטורת גוף מעל 40 מעלות, דיבור משובש, אי תגובה ואי התמצאות.',
    ],
    note: 'שלושת הציטוטים לקוחים משלושה מסמכים של משרד החינוך. רשימת הסימנים מופיעה שם כטבלה, והמסמך מייחס אותה למכון האמריקאי לבריאות תעסוקתית.',
    source: MOE_HEAT, extra: [MOE_CARD, WATER_SOURCE],
  },
  {
    id: 'flood', title: 'שיטפון', call: { n: '100', label: 'משטרה וחילוץ' },
    quotes: ['ותרו על הטיול בימי שרב ובימים שבהם קיימת סכנת שיטפונות'],
    note: 'זו השורה היחידה על שיטפונות בעמוד שנקרא. למצב המסלולים: מוקד רשות הטבע והגנים *3639.',
    source: RTG,
  },
  {
    id: 'lost', title: 'אובדן דרך וחושך', call: { n: '100', label: 'משטרה וחילוץ' },
    quotes: [
      'אם נקלעתם לחשכה עצרו במקומכם, הישארו בציר המסלול והזעיקו סיוע בטלפון.',
      'לכו אך ורק על שביל מסומן כפי שמופיע במפות עדכניות ולפי הוראות הסימון והשילוט במסלול',
    ],
    note: null,
    source: RTG,
  },
  {
    id: 'snake', title: 'הכשת נחש', call: { n: '101', label: 'מד"א' },
    quotes: [],
    note: 'אין כאן הנחיות: ההנחיות הרשמיות של מד"א לא נקראו, ולכן לא נכתבו. חייג 101.',
    source: MDA,
  },
  {
    id: 'injury', title: 'פציעה', call: { n: '101', label: 'מד"א' },
    quotes: [],
    note: 'אין כאן הנחיות: ההנחיות הרשמיות של מד"א לא נקראו, ולכן לא נכתבו. חייג 101.',
    source: MDA,
  },
];
