/** סופות רעמים לפי תחזית (לא ברקים שנמדדו): רשת נקודות על שטח המפה, קוד מזג האוויר של Open-Meteo לשעתיים הקרובות. לוגיקה בלבד. */

/** קודי WMO של סופת רעמים: 95 (סופה), 96 ו-99 (סופה עם ברד). גשם בלי רעמים אינו נכלל. */
export const isThunder = (code: unknown): boolean => code === 95 || code === 96 || code === 99;

export interface ThunderPoint { lat: number; lon: number }
export interface ThunderHit extends ThunderPoint { /** תחילת השעה הראשונה שבה נחזית סופה, ms */ time: number; hail: boolean }
export interface ThunderResult { hits: ThunderHit[]; /** הנקודה של המשתמש, אם נשלחה */ own: ThunderHit | null; checked: number; fetchedAt: number }

/** רשת n×n בתוך גבולות המפה [מערב, דרום, מזרח, צפון], עם שוליים כדי שהסמלים לא יידבקו לקצה */
export function gridPoints(b: [number, number, number, number], n = 5): ThunderPoint[] {
  const [w, s, e, nn] = b;
  const out: ThunderPoint[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++)
    out.push({ lat: +(s + ((nn - s) * (i + 0.5)) / n).toFixed(2), lon: +(w + ((e - w) * (j + 0.5)) / n).toFixed(2) });
  return out.filter((p) => Math.abs(p.lat) <= 89 && Math.abs(p.lon) <= 180);
}

/** מרחיב גבולות צרים לרוחב מינימלי (ברירת מחדל 1.2 מעלות, כ-130 ק"מ): מודל מזג האוויר גס, ורשת צפופה ממנו חסרת משמעות */
export function padBounds(b: [number, number, number, number], min = 1.2): [number, number, number, number] {
  let [w, s, e, n] = b;
  if (e - w < min) { const c = (e + w) / 2; w = c - min / 2; e = c + min / 2; }
  if (n - s < min) { const c = (n + s) / 2; s = Math.max(-89, c - min / 2); n = Math.min(89, c + min / 2); }
  return [w, s, e, n];
}

export const thunderUrl = (pts: ThunderPoint[]) =>
  `https://api.open-meteo.com/v1/forecast?latitude=${pts.map((p) => p.lat.toFixed(2)).join(',')}&longitude=${pts.map((p) => p.lon.toFixed(2)).join(',')}&hourly=weather_code&forecast_hours=3&timeformat=unixtime`;

/** השעה הראשונה עם סופת רעמים מעכשיו ועד windowMs קדימה (כולל השעה הנוכחית), או null */
function firstThunder(loc: any, now: number, windowMs: number): { time: number; hail: boolean } | null {
  const t: unknown[] = Array.isArray(loc?.hourly?.time) ? loc.hourly.time : [];
  const c: unknown[] = Array.isArray(loc?.hourly?.weather_code) ? loc.hourly.weather_code : [];
  for (let i = 0; i < t.length; i++) {
    if (typeof t[i] !== 'number') continue;
    const start = (t[i] as number) * 1000;
    if (start + 3600000 <= now || start > now + windowMs) continue;
    if (isThunder(c[i])) return { time: start, hail: c[i] !== 95 };
  }
  return null;
}

/** ownIndex: מיקום הנקודה של המשתמש ברשימה שנשלחה, או -1. זורק אם התשובה אינה במבנה הצפוי, כדי שתקלה לא תוצג כ"אין סופות". */
export function parseThunder(json: any, pts: ThunderPoint[], ownIndex: number, now: number, windowMs = 2 * 3600000): ThunderResult {
  const list: any[] = Array.isArray(json) ? json : json && json.hourly ? [json] : [];
  if (list.length !== pts.length || list.some((l) => !Array.isArray(l?.hourly?.weather_code))) throw new Error('תשובה לא תקינה מ-Open-Meteo');
  const hits: ThunderHit[] = [];
  let own: ThunderHit | null = null;
  list.forEach((loc, i) => {
    const f = firstThunder(loc, now, windowMs);
    if (!f) return;
    const hit = { ...pts[i], ...f };
    if (i === ownIndex) own = hit; else hits.push(hit);
  });
  return { hits, own, checked: pts.length - (ownIndex >= 0 ? 1 : 0), fetchedAt: now };
}

export const windyThunderUrl = (lat: number, lon: number) => `https://www.windy.com/-Thunderstorms-thunder?thunder,${lat.toFixed(3)},${lon.toFixed(3)},8`;
