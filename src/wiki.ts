/** תמונות ותיאור לנקודה במפה, מוויקישיתוף ומוויקיפדיה העברית (תוכן ברישיון חופשי, עם קרדיט). */
import { haversine } from './geo';

export interface WikiPhoto { title: string; thumb: string; page: string; author: string; license: string; distM: number }
export interface WikiArticle { title: string; extract: string; url: string; distM: number }
export class WikiError extends Error {}

const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const HEWIKI = 'https://he.wikipedia.org/w/api.php';

/** רק כתובות https של ויקימדיה מתקבלות, כדי שתשובה משובשת לא תטען תמונה או קישור ממקום אחר */
export const isWikiUrl = (u: unknown): u is string => {
  if (typeof u !== 'string') return false;
  try { const x = new URL(u); return x.protocol === 'https:' && /(^|\.)(wikimedia|wikipedia)\.org$/.test(x.hostname); } catch { return false; }
};

/** טקסט נקי משדה שמגיע כ-HTML (שם היוצר) */
export function plain(html: unknown): string {
  if (typeof html !== 'string') return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

export const photosUrl = (lat: number, lon: number, radiusM: number) => `${COMMONS}?action=query&format=json&origin=*&generator=geosearch&ggsnamespace=6&ggscoord=${lat.toFixed(5)}%7C${lon.toFixed(5)}&ggsradius=${Math.round(radiusM)}&ggslimit=12`
  + '&prop=imageinfo%7Ccoordinates&iiprop=url%7Cextmetadata&iiurlwidth=640&iiextmetadatafilter=Artist%7CLicenseShortName';
export const articleUrl = (lat: number, lon: number, radiusM: number) => `${HEWIKI}?action=query&format=json&origin=*&generator=geosearch&ggscoord=${lat.toFixed(5)}%7C${lon.toFixed(5)}&ggsradius=${Math.round(radiusM)}&ggslimit=5`
  + '&prop=coordinates%7Cextracts%7Cinfo&exintro=1&explaintext=1&exsentences=4&inprop=url';

export function parsePhotos(json: any, lat: number, lon: number): WikiPhoto[] {
  const pages = json?.query?.pages;
  if (!pages || typeof pages !== 'object') return [];
  const out: WikiPhoto[] = [];
  for (const p of Object.values<any>(pages)) {
    const ii = p?.imageinfo?.[0];
    if (!ii || !isWikiUrl(ii.thumburl) || !isWikiUrl(ii.descriptionurl)) continue;
    if (!/\.(jpe?g|png|webp)$/i.test(String(p.title))) continue;
    const c = p.coordinates?.[0];
    out.push({
      title: String(p.title).replace(/^File:/, '').replace(/\.[a-z]+$/i, '').slice(0, 80), thumb: ii.thumburl, page: ii.descriptionurl,
      author: plain(ii.extmetadata?.Artist?.value) || 'יוצר לא צוין', license: plain(ii.extmetadata?.LicenseShortName?.value) || 'רישיון: ראה בדף הקובץ',
      distM: c && Number.isFinite(c.lat) && Number.isFinite(c.lon) ? haversine(lat, lon, c.lat, c.lon) : NaN,
    });
  }
  return out.sort((a, b) => (Number.isFinite(a.distM) ? a.distM : 1e9) - (Number.isFinite(b.distM) ? b.distM : 1e9));
}

export function parseArticles(json: any, lat: number, lon: number): WikiArticle[] {
  const pages = json?.query?.pages;
  if (!pages || typeof pages !== 'object') return [];
  const out: WikiArticle[] = [];
  for (const p of Object.values<any>(pages)) {
    const c = p?.coordinates?.[0];
    if (typeof p?.title !== 'string' || !isWikiUrl(p.fullurl) || !c) continue;
    out.push({ title: p.title, extract: typeof p.extract === 'string' ? p.extract.trim().slice(0, 700) : '', url: p.fullurl, distM: haversine(lat, lon, c.lat, c.lon) });
  }
  return out.sort((a, b) => a.distM - b.distM);
}

async function getJson(url: string, fetchFn: typeof fetch): Promise<any> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) throw new WikiError('אין רשת. תמונות ותיאור מוויקיפדיה דורשים חיבור.');
  let res: Response;
  try { res = await fetchFn(url); } catch { throw new WikiError('אין חיבור לשרתי ויקימדיה, או שהם מגבילים כרגע את קצב הבקשות. נסה שוב בעוד דקה.'); }
  if (res.status === 429) throw new WikiError('שרתי ויקימדיה מגבילים כרגע את קצב הבקשות. נסה שוב בעוד דקה.');
  if (!res.ok) throw new WikiError(`שרתי ויקימדיה החזירו שגיאה (HTTP ${res.status}).`);
  try { return await res.json(); } catch { throw new WikiError('התקבלה מוויקימדיה תשובה שאינה ניתנת לקריאה.'); }
}

export const fetchPhotos = async (lat: number, lon: number, radiusM: number, fetchFn: typeof fetch = fetch) => parsePhotos(await getJson(photosUrl(lat, lon, radiusM), fetchFn), lat, lon);
export const fetchArticles = async (lat: number, lon: number, radiusM: number, fetchFn: typeof fetch = fetch) => parseArticles(await getJson(articleUrl(lat, lon, radiusM), fetchFn), lat, lon);
