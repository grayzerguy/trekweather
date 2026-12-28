/** סנכרון אוטומטי: בפתיחה, בחזרה לאפליקציה, וזמן קצר אחרי שינוי. ריצה אחת בכל פעם, ולא יותר מפעם בדקה. */
import { runSync, SyncError, type SyncResult } from './sync';
import { getSyncConfig, idbStore, type LocalHooks } from './synclocal';

export interface SyncStatus { at: number; ok: boolean; text: string }
let hooks: (LocalHooks & { onChanged(): void }) | null = null;
let busy = false, timer: ReturnType<typeof setTimeout> | null = null, lastRun = 0;
let status: SyncStatus | null = null;
const MIN_GAP_MS = 60_000, AFTER_CHANGE_MS = 15_000;

export const syncStatus = () => status;
export const syncBusy = () => busy;

export function describe(r: SyncResult): string {
  const bits: string[] = [];
  if (r.pushed) bits.push(`נשלחו ${r.pushed}`);
  if (r.pulled) bits.push(`התקבלו ${r.pulled}`);
  if (r.deletedLocal + r.deletedRemote) bits.push(`נמחקו ${r.deletedLocal + r.deletedRemote}`);
  if (r.conflicts) bits.push(`${r.conflicts} יושלמו בסנכרון הבא`);
  if (r.failed) bits.push(`${r.failed} נכשלו`);
  return bits.length ? bits.join(', ') + '.' : 'הכול מעודכן.';
}

/** מחזיר null כשהסנכרון לא מוגדר או כשריצה אחרת פעילה */
export async function syncNow(): Promise<SyncStatus | null> {
  if (busy || !hooks) return null;
  const cfg = await getSyncConfig();
  if (!cfg) return null;
  busy = true; lastRun = Date.now();
  try {
    const r = await runSync(cfg, idbStore(hooks));
    status = { at: Date.now(), ok: r.failed === 0, text: describe(r) };
    if (r.pulled || r.deletedLocal) hooks.onChanged();
  } catch (e) {
    status = { at: Date.now(), ok: false, text: e instanceof SyncError ? e.message : 'הסנכרון נכשל.' };
  } finally {
    busy = false;
  }
  try { dispatchEvent(new Event('tw-sync-status')); } catch { /* מחוץ לדפדפן */ }
  return status;
}

function schedule(delay: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    // סנכרון ידני יכול היה לרוץ בזמן ההמתנה: שומרים על המרווח
    if (Date.now() - lastRun < MIN_GAP_MS) return schedule(0);
    if (navigator.onLine && document.visibilityState === 'visible') void syncNow();
  }, Math.max(delay, lastRun + MIN_GAP_MS - Date.now()));
}

export function startAutoSync(h: LocalHooks & { onChanged(): void }) {
  hooks = h;
  // שינוי שנשמר בזמן שהסנכרון עצמו כותב למכשיר אינו שינוי של המשתמש
  addEventListener('tw-data-changed', () => { if (!busy) schedule(AFTER_CHANGE_MS); });
  addEventListener('online', () => schedule(3000));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(2000); });
  schedule(4000);
}
