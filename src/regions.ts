/**
 * מפות אזוריות נוספות (חו"ל): קטלוג אזורים להורדה. לוגיקה בלבד.
 * התכונה רדומה כל עוד אין כתובת קטלוג: regionsBase() מחזיר null, ושום קוד נוסף אינו רץ.
 */
import { RegionError, type RegionManifest } from './region';

/** כתובת בסיס של אחסון המפות האזוריות, עם לוכסן בסוף. מחרוזת ריקה = התכונה כבויה. */
export const REGIONS_BASE = '';
const OVERRIDE_KEY = 'tw-regions-base';

/**
 * הכתובת הפעילה, או null כשהתכונה כבויה.
 * לבדיקות אפשר להגדיר ב-localStorage נתיב באותו אתר בלבד (מתחיל ב-./); כתובת חיצונית אינה מתקבלת משם.
 */
export function regionsBase(loc: { href: string; origin: string } = location, storage: Pick<Storage, 'getItem'> | null = safeStorage()): string | null {
  const o = storage?.getItem(OVERRIDE_KEY);
  if (o && /^\.\/[\w./-]*\/$/.test(o) && !o.includes('..')) {
    const u = new URL(o, loc.href.split('#')[0]);
    if (u.origin === loc.origin) return u.href;
  }
  return REGIONS_BASE || null;
}

function safeStorage(): Storage | null {
  try { return localStorage; } catch { return null; }
}

export type Bounds = [number, number, number, number];

export interface CatalogRegion {
  id: string;
  name: string;
  builtAt: string;
  bounds: Bounds;
  files: { base: { file: string; bytes: number }; trails: { file: string; bytes: number }; places?: { file: string; bytes: number } };
}

const ID = /^[a-z0-9][a-z0-9-]{1,40}$/;
const fileOk = (f: any, ext: RegExp) => f && typeof f.file === 'string' && ext.test(f.file) && Number.isFinite(f.bytes) && f.bytes > 0 && f.bytes < 4e9;
const boundsOk = (b: any): b is Bounds => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[0] < b[2] && b[1] < b[3] && b[0] >= -180 && b[2] <= 180 && b[1] >= -90 && b[3] <= 90;

/** קורא קטלוג ומשאיר רק רשומות תקינות. רשומה פגומה אחת אינה מפילה את האחרות. */
export function parseCatalog(json: any, reserved: string[] = ['israel']): CatalogRegion[] {
  if (json?.format !== 'trekweather-regions-1' || !Array.isArray(json.regions)) throw new RegionError('רשימת המפות להורדה אינה במבנה המוכר.');
  const out: CatalogRegion[] = [];
  const seen = new Set(reserved);
  for (const r of json.regions) {
    if (!r || typeof r.id !== 'string' || !ID.test(r.id) || seen.has(r.id)) continue;
    if (typeof r.name !== 'string' || !r.name.trim() || typeof r.builtAt !== 'string' || !boundsOk(r.bounds)) continue;
    if (!fileOk(r.files?.base, /^[\w.-]+\.pmtiles$/) || !fileOk(r.files?.trails, /^[\w.-]+\.pmtiles$/)) continue;
    const places = fileOk(r.files?.places, /^[\w.-]+\.json\.gz$/) ? { file: r.files.places.file, bytes: r.files.places.bytes } : undefined;
    seen.add(r.id);
    out.push({ id: r.id, name: r.name.trim().slice(0, 60), builtAt: r.builtAt, bounds: r.bounds,
      files: { base: { file: r.files.base.file, bytes: r.files.base.bytes }, trails: { file: r.files.trails.file, bytes: r.files.trails.bytes }, places } });
  }
  return out;
}

export async function fetchCatalog(base: string, fetchFn: typeof fetch = fetch): Promise<CatalogRegion[]> {
  let res: Response;
  try {
    res = await fetchFn(base + 'catalog.json', { cache: 'no-store' });
  } catch {
    throw new RegionError('אין חיבור לשרת המפות להורדה.');
  }
  if (!res.ok) throw new RegionError(`רשימת המפות להורדה אינה זמינה (HTTP ${res.status}).`);
  let json: any;
  try {
    json = await res.json();
  } catch {
    throw new RegionError('רשימת המפות להורדה אינה ניתנת לקריאה.');
  }
  return parseCatalog(json);
}

/** כתובת התיקייה של אזור, ורשומת ההורדה שלו במבנה שמנגנון ההורדה הקיים מכיר */
export const regionDir = (base: string, id: string) => `${base}${id}/`;
export const toManifest = (r: CatalogRegion): RegionManifest => ({ region: r.id, name: r.name, builtAt: r.builtAt, source: 'OpenStreetMap', files: { base: r.files.base, trails: r.files.trails } });
export const regionTotal = (r: CatalogRegion) => r.files.base.bytes + r.files.trails.bytes + (r.files.places?.bytes ?? 0);
