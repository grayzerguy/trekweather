/** הצד המקומי של הסנכרון: אילו פריטים יוצאים מהמכשיר, באיזו צורה, ואיך פריט שהגיע נשמר. */
import type { Trip } from './types';
import type { Track } from './nav';
import { mergeSettings } from './settings';
import { validPoints, type MyPoint } from './mypoints';
import { deleteTrack, deleteTrip, getKv, getTrip, listRegions, listTracks, listTrips, loadSettings, putKv, putTrack, putTrip, readTouch, saveSettings } from './store';
import { normalizeUrl, type AlertsConfig } from './alerts';
import { regionComplete } from './region';
import { stableStringify } from './synccrypto';
import { emptyState, type LocalStore, type SyncConfig, type SyncState } from './sync';

export const getSyncConfig = async (): Promise<SyncConfig | null> => (await getKv<SyncConfig>('sync:config').catch(() => null)) ?? null;
export const saveSyncConfig = (c: SyncConfig | null) => putKv('sync:config', c);

/** מה שמסתנכרן מטיול: המסלול והתוכנית. התחזית, בדיקת האגן, נקודות המים ואיכות האוויר נמשכים מחדש בכל מכשיר. */
export function tripPayload(t: Trip) {
  return { id: t.id, name: t.name, folder: t.folder, createdAt: t.createdAt, lat: t.lat, lon: t.lon, ele: t.ele, eleSource: t.eleSource, waypoints: t.waypoints, tz: t.tz, plan: t.plan, warnings: t.warnings };
}
const nums = (a: unknown): a is unknown[] => Array.isArray(a);

/** טיול שהגיע ממכשיר אחר. נתוני התחזית המקומיים נשמרים רק אם המסלול והתוכנית לא השתנו. */
export function mergeTrip(data: any, existing: Trip | undefined): Trip | null {
  if (typeof data?.id !== 'string' || typeof data.name !== 'string' || !nums(data.lat) || !nums(data.lon) || data.lat.length !== data.lon.length || data.lat.length < 2 || !data.plan) return null;
  const ele = nums(data.ele) && data.ele.length === data.lat.length ? data.ele.map((v: unknown) => (typeof v === 'number' ? v : NaN)) : data.lat.map(() => NaN);
  const base = { ...tripPayload({ ...data, ele } as Trip), waypoints: Array.isArray(data.waypoints) ? data.waypoints : [], warnings: Array.isArray(data.warnings) ? data.warnings : [] };
  const n = base.lat.length;
  const same = !!existing && existing.lat.length === n && existing.lat[0] === base.lat[0] && existing.lon[0] === base.lon[0] && existing.lat[n - 1] === base.lat[n - 1] && existing.lon[n - 1] === base.lon[n - 1]
    && stableStringify(existing.plan) === stableStringify(base.plan);
  return same
    ? { ...base, forecast: existing!.forecast, flood: existing!.flood, lastCheck: existing!.lastCheck, prevCheck: existing!.prevCheck, pois: existing!.pois, air: existing!.air, airError: existing!.airError }
    : { ...base, forecast: null };
}
export function validTrack(t: any): t is Track {
  return typeof t?.id === 'string' && nums(t.lat) && nums(t.lon) && nums(t.t) && t.lat.length === t.lon.length && t.lat.length === t.t.length && t.endedAt != null;
}
const pointPayload = (p: MyPoint) => ({ id: p.id, name: p.name, note: p.note, lat: p.lat, lon: p.lon, createdAt: p.createdAt });

/** חיבור האזהרות (כתובת ומפתח): מסתנכרן מוצפן, כדי שמכשיר משוחזר יקבל אזהרות בלי הזנה מחדש */
export function validAlertsConfig(d: any): AlertsConfig | null {
  const url = typeof d?.url === 'string' ? normalizeUrl(d.url) : null;
  return url && typeof d.key === 'string' && d.key.length >= 16 && d.key.length <= 200 ? { url, key: d.key } : null;
}
/** "המפות שלי": אילו מפות אופליין הורדו. הקבצים עצמם אינם מסתנכרנים, רק הרשימה, כדי להציע הורדה מחדש. */
export interface WantedMap { id: string; name: string }
export const validWanted = (d: unknown): WantedMap[] => (Array.isArray(d) ? d : [])
  .filter((w: any) => typeof w?.id === 'string' && /^[a-z0-9-]{1,60}$/.test(w.id) && typeof w.name === 'string')
  .map((w: any) => ({ id: w.id, name: String(w.name).slice(0, 80) })).slice(0, 200);
/** הרשימה השמורה בתוספת המפות שבמכשיר הזה. null = אין רשימה ואין מפות (לא נשלח כלום, כדי לא לדרוס רשימה ממכשיר אחר). */
export async function wantedMaps(): Promise<WantedMap[] | null> {
  const raw = await getKv<unknown>('maps:wanted').catch(() => undefined);
  const saved = validWanted(raw);
  const local = (await listRegions().catch(() => [])).filter((r) => regionComplete(r));
  const add = local.filter((r) => !saved.some((w) => w.id === r.region)).map((r) => ({ id: r.region, name: r.name }));
  if (raw === undefined && add.length === 0) return null;
  const all = [...saved, ...add].sort((a, b) => a.id.localeCompare(b.id));
  if (add.length) await putKv('maps:wanted', all);
  return all;
}
/** מפות שברשימה ואינן (במלואן) במכשיר הזה, פחות אלה שהמשתמש ביקש לא להציע כאן */
export async function missingMaps(): Promise<WantedMap[]> {
  const all = await wantedMaps();
  if (!all) return [];
  const have = new Set((await listRegions().catch(() => [])).filter((r) => regionComplete(r)).map((r) => r.region));
  const hidden = new Set((await getKv<string[]>('maps:dismissed').catch(() => undefined)) ?? []);
  return all.filter((w) => !have.has(w.id) && !hidden.has(w.id));
}
export async function dismissMissingMaps(ids: string[]): Promise<void> {
  const cur = (await getKv<string[]>('maps:dismissed').catch(() => undefined)) ?? [];
  await putKv('maps:dismissed', [...new Set([...cur, ...ids])]);
}

export interface LocalHooks { removeTripData(id: string): Promise<void>; onSettings(): Promise<void> | void }

export function idbStore(hooks: LocalHooks): LocalStore {
  const points = async () => validPoints(await getKv<unknown>('mypoints').catch(() => []));
  return {
    async list() {
      const out: { itemId: string; data: unknown }[] = [];
      for (const t of await listTrips()) out.push({ itemId: 't:' + t.id, data: tripPayload(t) });
      for (const r of await listTracks().catch(() => [] as Track[])) if (r.endedAt != null) out.push({ itemId: 'r:' + r.id, data: r });
      for (const p of await points()) out.push({ itemId: 'p:' + p.id, data: pointPayload(p) });
      out.push({ itemId: 's', data: await loadSettings() });
      const alerts = validAlertsConfig(await getKv<unknown>('alerts-config').catch(() => undefined));
      if (alerts) out.push({ itemId: 'a', data: alerts });
      const maps = await wantedMaps();
      if (maps) out.push({ itemId: 'm', data: { regions: maps } });
      return out;
    },
    async apply(itemId, data) {
      if (itemId.startsWith('t:')) {
        const trip = mergeTrip(data, await getTrip(itemId.slice(2)).catch(() => undefined));
        if (!trip || 't:' + trip.id !== itemId) throw new Error('טיול לא תקין');
        await putTrip(trip);
      } else if (itemId.startsWith('r:')) {
        if (!validTrack(data) || 'r:' + data.id !== itemId) throw new Error('הקלטה לא תקינה');
        await putTrack(data);
      } else if (itemId.startsWith('p:')) {
        const [p] = validPoints([{ ...(data as object), hasPhoto: false }]);
        if (!p || 'p:' + p.id !== itemId) throw new Error('נקודה לא תקינה');
        const cur = await points();
        // התמונה אינה מסתנכרנת: נשארת זו שבמכשיר, אם יש
        await putKv('mypoints', [{ ...p, hasPhoto: cur.find((x) => x.id === p.id)?.hasPhoto ?? false }, ...cur.filter((x) => x.id !== p.id)]);
      } else if (itemId === 's') {
        await saveSettings(mergeSettings(data as object));
        await hooks.onSettings();
      } else if (itemId === 'a') {
        const cfg = validAlertsConfig(data);
        if (!cfg) throw new Error('חיבור אזהרות לא תקין');
        await putKv('alerts-config', cfg);
        await putKv('alerts-cache', null).catch(() => {});
      } else if (itemId === 'm') {
        await putKv('maps:wanted', validWanted((data as any)?.regions));
      } else throw new Error('סוג פריט לא מוכר');
    },
    async remove(itemId) {
      if (itemId.startsWith('t:')) { await hooks.removeTripData(itemId.slice(2)); await deleteTrip(itemId.slice(2)); }
      else if (itemId.startsWith('r:')) await deleteTrack(itemId.slice(2));
      else if (itemId.startsWith('p:')) {
        await putKv('mypoints', (await points()).filter((x) => 'p:' + x.id !== itemId));
        await putKv('mypoint-photo:' + itemId.slice(2), null).catch(() => {});
      }
      else if (itemId === 'a') { await putKv('alerts-config', null); await putKv('alerts-cache', null).catch(() => {}); }
      // ההגדרות ורשימת המפות אינן נמחקות
    },
    mtime(itemId) { const m = readTouch(); return m[itemId] ?? (itemId.startsWith('p:') ? m.p ?? null : null); },
    async loadState() { const s = await getKv<SyncState>('sync:state').catch(() => undefined); return s && typeof s.items === 'object' ? s : emptyState(); },
    saveState: async (state) => { await putKv('sync:state', state); },
  };
}
