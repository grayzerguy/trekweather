/** נקודות אישיות: נקודות שהמשתמש מסמן בעצמו. נשמרות בטלפון בלבד (IndexedDB), כולל תמונה אחת לכל נקודה. */
import { getKv, putKv } from './store';

export interface MyPoint { id: string; name: string; note: string; lat: number; lon: number; createdAt: number; hasPhoto: boolean }
const KEY = 'mypoints';
const photoKey = (id: string) => 'mypoint-photo:' + id;

export function validPoints(list: unknown): MyPoint[] {
  if (!Array.isArray(list)) return [];
  return list.filter((p): p is MyPoint => !!p && typeof p.id === 'string' && typeof p.name === 'string' && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180)
    .map((p) => ({ id: p.id, name: p.name.slice(0, 80), note: typeof p.note === 'string' ? p.note.slice(0, 500) : '', lat: p.lat, lon: p.lon, createdAt: Number(p.createdAt) || 0, hasPhoto: !!p.hasPhoto }));
}

export const listMyPoints = async (): Promise<MyPoint[]> => validPoints(await getKv<unknown>(KEY).catch(() => []));

/** שומר נקודה חדשה או מעדכן קיימת. photo: קובץ חדש, null למחיקת התמונה, undefined להשארה. */
export async function saveMyPoint(p: MyPoint, photo?: Blob | null): Promise<MyPoint[]> {
  const list = await listMyPoints();
  if (photo) { await putKv(photoKey(p.id), photo); p = { ...p, hasPhoto: true }; }
  else if (photo === null) { await putKv(photoKey(p.id), null); p = { ...p, hasPhoto: false }; }
  const next = [p, ...list.filter((x) => x.id !== p.id)];
  await putKv(KEY, next);
  return next;
}

export async function deleteMyPoint(id: string): Promise<MyPoint[]> {
  const next = (await listMyPoints()).filter((x) => x.id !== id);
  await putKv(KEY, next);
  await putKv(photoKey(id), null).catch(() => {});
  return next;
}

export const getMyPhoto = async (id: string): Promise<Blob | null> => { const b = await getKv<Blob | null>(photoKey(id)).catch(() => null); return b instanceof Blob ? b : null; };

/** מקטין תמונה מהמצלמה לרוחב או גובה של עד 1280 פיקסלים, JPEG. בלי נתוני המיקום שבקובץ המקורי. */
export async function shrinkPhoto(file: Blob, max = 1280): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('שמירת התמונה נכשלה'))), 'image/jpeg', 0.82));
}

export const newPointId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
