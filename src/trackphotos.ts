/**
 * תמונות שצולמו בזמן הקלטת מסלול. נשמרות בטלפון בלבד, מוקטנות ובלי נתוני המיקום של הקובץ המקורי.
 * אינן עוברות בסנכרון בין מכשירים ואינן נכללות בקובץ הגיבוי.
 */
import { getKv, putKv } from './store';
import { distM, type Track } from './nav';

export interface TrackPhoto { id: string; lat: number; lon: number; t: number }

const listKey = (trackId: string) => 'trackphotos:' + trackId;
const blobKey = (id: string) => 'trackphoto:' + id;
export const TRACK_PHOTO_MAX = 60;

export function validTrackPhotos(list: unknown): TrackPhoto[] {
  if (!Array.isArray(list)) return [];
  return list.filter((p): p is TrackPhoto => !!p && typeof p.id === 'string' && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Number.isFinite(p.t))
    .sort((a, b) => a.t - b.t);
}

export const listTrackPhotos = async (trackId: string): Promise<TrackPhoto[]> => validTrackPhotos(await getKv<unknown>(listKey(trackId)).catch(() => []));

export async function addTrackPhoto(trackId: string, photo: Blob, lat: number, lon: number, t: number): Promise<TrackPhoto[]> {
  const list = await listTrackPhotos(trackId);
  if (list.length >= TRACK_PHOTO_MAX) throw new Error(`אפשר לשמור עד ${TRACK_PHOTO_MAX} תמונות להקלטה אחת.`);
  const p: TrackPhoto = { id: 'tp' + t.toString(36) + Math.random().toString(36).slice(2, 7), lat, lon, t };
  await putKv(blobKey(p.id), photo);
  const next = validTrackPhotos([...list, p]);
  await putKv(listKey(trackId), next);
  return next;
}

export const getTrackPhoto = async (id: string): Promise<Blob | null> => { const b = await getKv<Blob | null>(blobKey(id)).catch(() => null); return b instanceof Blob ? b : null; };

export async function deleteTrackPhoto(trackId: string, id: string): Promise<TrackPhoto[]> {
  const next = (await listTrackPhotos(trackId)).filter((p) => p.id !== id);
  await putKv(listKey(trackId), next);
  await putKv(blobKey(id), null).catch(() => {});
  return next;
}

export async function deleteTrackPhotos(trackId: string): Promise<void> {
  for (const p of await listTrackPhotos(trackId)) await putKv(blobKey(p.id), null).catch(() => {});
  await putKv(listKey(trackId), null).catch(() => {});
}

/** המרחק לאורך ההקלטה (במטרים) שבו צולמה התמונה, לפי השעה. */
export function photoAlongM(track: Pick<Track, 'lat' | 'lon' | 't'>, t: number): number {
  let along = 0;
  for (let i = 1; i < track.lat.length; i++) {
    if (track.t[i] > t) break;
    along += distM(track.lat[i - 1], track.lon[i - 1], track.lat[i], track.lon[i]);
  }
  return along;
}

/**
 * האם להציע לסיים את ההקלטה: המיקום קרוב לסוף המסלול המתוכנן, והוקלט כבר לפחות חצי מאורכו.
 * התנאי השני מונע הצעה בתחילת מסלול מעגלי, שבו נקודת הסיום היא גם נקודת ההתחלה.
 */
export function shouldOfferFinish(totalM: number, alongM: number, offM: number, accuracyM: number, recordedM: number): boolean {
  if (!(totalM > 0)) return false;
  return totalM - alongM < 40 && offM < 50 && accuracyM <= 60 && recordedM >= Math.min(totalM * 0.5, 3000);
}
