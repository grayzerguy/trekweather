/** תיקיות לטיולים: שם התיקייה נשמר על הטיול עצמו (trip.folder). לוגיקה בלבד. */
export interface Foldered { folder?: string }

export const MAX_FOLDER = 40;
/** שם תיקייה נקי, או מחרוזת ריקה ל"בלי תיקייה" */
export const cleanFolder = (s: string | null | undefined) => (s ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_FOLDER);

export function folderNames(items: Foldered[]): string[] {
  return [...new Set(items.map((t) => cleanFolder(t.folder)).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'he'));
}

/** קבוצות לפי תיקייה, בסדר א-ב; טיולים בלי תיקייה בסוף. הסדר בתוך כל קבוצה נשמר. */
export function groupByFolder<T extends Foldered>(items: T[]): { folder: string; items: T[] }[] {
  const groups = folderNames(items).map((folder) => ({ folder, items: items.filter((t) => cleanFolder(t.folder) === folder) }));
  const loose = items.filter((t) => !cleanFolder(t.folder));
  if (loose.length) groups.push({ folder: '', items: loose });
  return groups;
}
