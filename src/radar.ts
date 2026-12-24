/** רדאר גשם: LibreWXR (ראשי) ו-RainViewer (גיבוי). שניהם באותו מבנה API. */

export type ProviderId = 'librewxr' | 'rainviewer';

export interface Provider {
  id: ProviderId;
  name: string;
  index: string;
  /** השרתים היחידים שמותר לאריחים להגיע מהם */
  tileHost: string;
  maxzoom: number;
  credit: string;
  creditUrl: string;
  /** מה מסמן אריח הכיסוי */
  coverage: string;
  about: string;
}

export const PROVIDERS: Record<ProviderId, Provider> = {
  librewxr: {
    id: 'librewxr', name: 'LibreWXR', index: 'https://api.librewxr.net/public/weather-maps.json', tileHost: 'https://api.librewxr.net', maxzoom: 10,
    credit: 'LibreWXR (CC BY 4.0)', creditUrl: 'https://github.com/JoshuaKimsey/LibreWXR',
    coverage: 'האזור הבהיר הוא המקום שיש בו רדאר אמיתי. מחוצה לו התמונה היא הערכה מלוויין וממודל, לא רדאר.',
    about: 'פרויקט קוד פתוח צעיר עם מתחזק יחיד, בלי התחייבות לזמינות.',
  },
  rainviewer: {
    id: 'rainviewer', name: 'RainViewer', index: 'https://api.rainviewer.com/public/weather-maps.json', tileHost: 'https://tilecache.rainviewer.com', maxzoom: 7,
    credit: 'Weather data by RainViewer', creditUrl: 'https://www.rainviewer.com/',
    coverage: 'האזור הכהה הוא מקום בלי כיסוי רדאר: שם "אין גשם בתמונה" אינו אומר שאין גשם.',
    about: 'חינם לשימוש אישי, בלי התחייבות לזמינות. רזולוציה נמוכה, בלי תחזית.',
  },
};

export interface Frame { time: number; path: string; nowcast: boolean }
export interface RadarData {
  provider: ProviderId;
  fetchedAt: number;
  frames: Frame[];
  /** תמונות לוויין של עננים (LibreWXR בלבד), פעם בשעה */
  clouds: Frame[];
  /** אינדקס התמונה האחרונה שצולמה בפועל */
  latest: number;
  /** למה לא נעשה שימוש במקור שנבחר ראשון */
  fallbackReason: string;
}

export class RadarError extends Error {}

/** תמונה אחרונה ישנה מזה נחשבת לא עדכנית */
export const RADAR_STALE_MS = 30 * 60000;

export function parseIndex(json: any, provider: ProviderId, now: number): RadarData {
  const p = PROVIDERS[provider];
  if (!json || typeof json !== 'object' || !json.radar || !Array.isArray(json.radar.past)) throw new RadarError(`${p.name} החזיר תשובה במבנה לא מוכר.`);
  if (json.host !== p.tileHost) throw new RadarError(`${p.name} הפנה לשרת אריחים לא צפוי, והוא לא נטען.`);
  const frames: Frame[] = [];
  const add = (list: any, nowcast: boolean) => {
    for (const f of Array.isArray(list) ? list : []) {
      if (typeof f?.time === 'number' && typeof f?.path === 'string' && /^\/v2\/radar\/[\w-]+$/.test(f.path)) frames.push({ time: f.time * 1000, path: f.path, nowcast });
    }
  };
  add(json.radar.past, false);
  const latest = frames.length - 1;
  if (latest < 0) throw new RadarError(`ל-${p.name} אין כרגע תמונות רדאר.`);
  add(json.radar.nowcast, true);
  const clouds: Frame[] = [];
  for (const f of Array.isArray(json.satellite?.infrared) ? json.satellite.infrared : []) {
    if (typeof f?.time === 'number' && typeof f?.path === 'string' && /^\/v2\/satellite\/[\w-]+$/.test(f.path)) clouds.push({ time: f.time * 1000, path: f.path, nowcast: false });
  }
  return { provider, fetchedAt: now, frames, clouds, latest, fallbackReason: '' };
}

export const tileUrl = (d: RadarData, f: Frame) => `${PROVIDERS[d.provider].tileHost}${f.path}/256/{z}/{x}/{y}/2/1_1.png`;
export const cloudUrl = (d: RadarData, f: Frame) => `${PROVIDERS[d.provider].tileHost}${f.path}/256/{z}/{x}/{y}/0/0_0.png`;
/** תמונת הלוויין גסה (קילומטרים לפיקסל), ולכן אין טעם באריחים מעבר לזום הזה */
export const CLOUD_MAXZOOM = 6;
export const CLOUD_STALE_MS = 3 * 3600000;

const DIRS = ['צפון', 'צפון-מזרח', 'מזרח', 'דרום-מזרח', 'דרום', 'דרום-מערב', 'מערב', 'צפון-מערב'];
/** שם הכיוון של זווית במעלות מהצפון */
export const dirName = (deg: number) => DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

export interface SteeringWind { at: number; surface: { speed: number; from: number } | null; aloft: { speed: number; from: number } | null }
/** קורא את הרוח בגובה 10 מ' וב-700 hPa (כ-3 ק"מ, גובה אופייני לעננים) מתשובת Open-Meteo */
export function parseWind(json: any, now: number): SteeringWind {
  const h = json?.hourly ?? {};
  const time: number[] = Array.isArray(h.time) ? h.time : [];
  let i = 0;
  for (let k = 0; k < time.length; k++) if (Math.abs(time[k] * 1000 - now) < Math.abs(time[i] * 1000 - now)) i = k;
  const pair = (s: string, d: string) => (typeof h[s]?.[i] === 'number' && typeof h[d]?.[i] === 'number' ? { speed: h[s][i], from: h[d][i] } : null);
  return { at: time.length ? time[i] * 1000 : now, surface: pair('wind_speed_10m', 'wind_direction_10m'), aloft: pair('wind_speed_700hPa', 'wind_direction_700hPa') };
}
export const windUrl = (lat: number, lon: number) => `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&hourly=wind_speed_10m,wind_direction_10m,wind_speed_700hPa,wind_direction_700hPa&forecast_hours=2&timeformat=unixtime&timezone=GMT`;

export const coverageUrl = (p: ProviderId) => `${PROVIDERS[p].tileHost}/v2/coverage/0/256/{z}/{x}/{y}/0/0_0.png`;
/** האריח בזום z שמכיל את הנקודה */
export function tileAt(lat: number, lon: number, z: number): { x: number; y: number } {
  const n = 2 ** z, la = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  return { x: Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n))), y: Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2) * n))) };
}
/** כתובת האריח היחיד (זום 7, כ-250 ק"מ) שסביב הנקודה, לבדיקה אם יש בו גשם */
export function probeUrl(d: RadarData, f: Frame, lat: number, lon: number): string {
  const t = tileAt(lat, lon, 7);
  return tileUrl(d, f).replace('{z}', '7').replace('{x}', String(t.x)).replace('{y}', String(t.y));
}
/** חלק הפיקסלים הלא שקופים, 0-1 */
export function rainFraction(rgba: Uint8ClampedArray | Uint8Array): number {
  let n = 0;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 0) n++;
  return rgba.length ? n / (rgba.length / 4) : 0;
}
export const isStale = (d: RadarData, now: number) => now - d.frames[d.latest].time > RADAR_STALE_MS;

/** מנסה את המקורות לפי הסדר. מקור שהתמונה האחרונה שלו ישנה נדחה לטובת הבא, אם הבא עדכני. */
export async function loadRadar(order: ProviderId[], fetchFn: (u: string) => Promise<Response> = (u) => fetch(u), now = () => Date.now()): Promise<RadarData> {
  const reasons: string[] = [];
  let staleData: RadarData | null = null;
  for (const id of order) {
    const p = PROVIDERS[id];
    try {
      let res: Response;
      try { res = await fetchFn(p.index); } catch { throw new RadarError(`אין חיבור ל-${p.name}.`); }
      if (!res.ok) throw new RadarError(`${p.name} החזיר שגיאה (HTTP ${res.status}).`);
      let json: any;
      try { json = await res.json(); } catch { throw new RadarError(`${p.name} החזיר תשובה שאינה ניתנת לקריאה.`); }
      const d = parseIndex(json, id, now());
      if (isStale(d, now())) { staleData ??= d; throw new RadarError(`התמונה האחרונה של ${p.name} ישנה.`); }
      d.fallbackReason = reasons.join(' ');
      return d;
    } catch (e) {
      reasons.push(e instanceof RadarError ? e.message : `${p.name}: ${(e as Error).message}`);
    }
  }
  if (staleData) { staleData.fallbackReason = ''; return staleData; }
  throw new RadarError(reasons.join(' '));
}
