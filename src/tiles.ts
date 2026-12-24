/** חישובי אריחים (סכמת XYZ / Web Mercator) ותכנון הורדה לאופליין */

export interface Tile {
  z: number;
  x: number;
  y: number;
}

export function lonLatToTile(lon: number, lat: number, z: number): Tile {
  const n = 2 ** z;
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const rad = (clampedLat * Math.PI) / 180;
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return { z, x: Math.max(0, Math.min(n - 1, x)), y: Math.max(0, Math.min(n - 1, y)) };
}

/**
 * האריחים שהמסלול עובר בהם בכל רמת זום, ועוד טבעת שכנים ברמות buffer ומעלה,
 * כדי שגם מה שנראה במסך סביב המסלול יהיה זמין.
 */
export function routeTiles(lat: number[], lon: number[], minZoom: number, maxZoom: number, bufferFromZoom: number): Tile[] {
  const out: Tile[] = [];
  for (let z = minZoom; z <= maxZoom; z++) {
    const seen = new Set<string>();
    const n = 2 ** z;
    const add = (x: number, y: number) => {
      if (y < 0 || y >= n) return;
      const xx = ((x % n) + n) % n;
      const key = `${xx}/${y}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ z, x: xx, y });
    };
    let prev: Tile | null = null;
    for (let i = 0; i < lat.length; i++) {
      const t = lonLatToTile(lon[i], lat[i], z);
      if (prev && prev.x === t.x && prev.y === t.y) continue;
      // שתי נקודות עוקבות יכולות לדלג על אריח ברמות זום גבוהות: משלימים את המלבן שביניהן
      const x0 = prev ? Math.min(prev.x, t.x) : t.x;
      const x1 = prev ? Math.max(prev.x, t.x) : t.x;
      const y0 = prev ? Math.min(prev.y, t.y) : t.y;
      const y1 = prev ? Math.max(prev.y, t.y) : t.y;
      const pad = z >= bufferFromZoom ? 1 : 0;
      if (x1 - x0 > 8 || y1 - y0 > 8) {
        // קפיצה גדולה (מקטעים רחוקים): לא ממלאים את כל המלבן
        for (let dx = -pad; dx <= pad; dx++) for (let dy = -pad; dy <= pad; dy++) add(t.x + dx, t.y + dy);
      } else {
        for (let x = x0 - pad; x <= x1 + pad; x++) for (let y = y0 - pad; y <= y1 + pad; y++) add(x, y);
      }
      prev = t;
    }
  }
  return out;
}

/** מגבלות ההורדה לאופליין בתנאי השימוש של OpenFreeMap (19.12.2026): עד 3,000 אריחים ו-50MB להורדה, עד 4 בקשות במקביל */
export const OFM_MAX_TILES = 3000;
export const OFM_MAX_BYTES = 50 * 1024 * 1024;
export const MAX_PARALLEL = 4;
/** מרווח ביטחון מתחת למגבלה */
export const PART_TILES = 2500;
export const PART_BYTES = 40 * 1024 * 1024;

/** מחלק רשימת אריחים לחלקים שכל אחד מהם בתוך מגבלת מספר האריחים. כל חלק דורש לחיצה נפרדת של המשתמש. */
export function splitParts<T>(items: T[], size = PART_TILES): T[][] {
  const parts: T[][] = [];
  for (let i = 0; i < items.length; i += size) parts.push(items.slice(i, i + size));
  return parts;
}

const OFM_TILE = /^https:\/\/tiles\.openfreemap\.org\/planet\/[^/]+\/(\d+\/\d+\/\d+\.pbf)$/;

/**
 * מפתח המטמון של בקשת מפה. כתובת האריחים של OpenFreeMap מכילה מזהה גרסה שמתחלף כל שבוע;
 * המפתח מתעלם ממנו כדי שאריחים שהורדו יישארו שמישים אופליין גם אחרי שהגרסה התחלפה.
 * אותה פונקציה בדיוק קיימת גם ב-service worker (public/sw-src.js).
 */
export function cacheKey(url: string): string {
  const m = url.match(OFM_TILE);
  return m ? `https://tiles.openfreemap.org/planet/_/${m[1]}` : url.split('#')[0];
}

/** גודל קריא. התווים U+2066 ו-U+2069 מבודדים את הערך כדי שהמספר והיחידה לא יתהפכו בתוך טקסט עברי. */
export const fmtBytes = (b: number) => '\u2066' + (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`) + '\u2069';
