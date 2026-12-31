/** כפתור "צור סרטון מהטיסה": משותף לסיכום טיול מוקלט ולמסלול מתוכנן. */
import { h, set } from './dom';
import { startFlightRecorder, videoExt, videoMime, type FlightRecorder } from './flyvideo';
import { icon } from './icons';
import type { RouteMap } from './map';

export interface FlightVideoOptions {
  map: () => RouteMap | null;
  lat: number[]; lon: number[];
  totalM: number;
  /** משך הטיסה המלא; הסרטון מוגבל לדקה */
  flightMs: number;
  title: string; subtitle: string; fileBase: string;
  /** מדליק תלת־ממד ועוצר טיסה רגילה. מחזיר false כשאין נתוני גובה. */
  prepare: () => boolean;
  /** תמונות להצגה בסרטון (אופציונלי): נטענות פעם אחת, ואז נבחרת תמונה לפי המרחק */
  loadPhotos?: () => Promise<(alongM: number) => ImageBitmap | null>;
  onBusy?: (busy: boolean) => void;
  onProgress?: (alongM: number | null) => void;
}

export interface FlightVideoControl { button: HTMLElement | null; box: HTMLElement; note: HTMLElement | null; cancel(): void }

export function flightVideoControl(o: FlightVideoOptions): FlightVideoControl {
  const mime = videoMime();
  const box = h('div', {});
  if (!mime) return { button: null, box, note: h('div', { class: 'muted small' }, 'הדפדפן הזה אינו תומך בהקלטת סרטון. אפשר להקליט את המסך בזמן הטיסה.'), cancel() {} };
  let busy = false, cancelNow: (() => void) | null = null, lastUrl = '';
  const label = () => button.replaceChildren(icon(busy ? 'stop' : 'record', 18), busy ? 'בטל' : 'צור סרטון מהטיסה');
  const button = h('button', { onclick: () => void run() });
  label();
  const say = (t: string) => set(box, h('div', { class: 'note', role: 'status' }, t));

  async function run() {
    if (busy) { cancelNow?.(); return; }
    const m = o.map();
    if (!m || !o.prepare()) return;
    busy = true; label(); o.onBusy?.(true);
    let cancelled = false, stop: (() => void) | null = null, rec: FlightRecorder | null = null, off: (() => void) | null = null;
    cancelNow = () => { cancelled = true; stop?.(); };
    const fly = (ms: number, on: (mm: number) => void) => new Promise<void>((res) => { const s0 = m.flyAlong(o.lat, o.lon, ms, on, res); stop = () => { s0(); res(); }; });
    try {
      const photoAt = o.loadPhotos ? await o.loadPhotos() : () => null;
      const ms = Math.min(60000, o.flightMs);
      // מעבר מהיר ראשון, בלי הקלטה, כדי שהמפה של כל המסלול תיטען לפני שמצלמים
      say('מכין את המפה לאורך המסלול…');
      await fly(Math.max(5000, ms / 3), () => {});
      if (cancelled) return;
      await new Promise<void>((res) => { const t = setTimeout(res, 4000); m.whenIdle(() => { clearTimeout(t); res(); }); m.resize(); });
      if (cancelled) return;
      let prog = 0;
      const r = rec = startFlightRecorder(m.canvas(), mime!, o.title, o.subtitle, '© OpenStreetMap · OpenFreeMap · Mapterhorn · TrekWeather');
      off = m.onRender(() => r.frame(photoAt(prog * o.totalM), prog));
      await fly(ms, (mm) => { prog = o.totalM > 0 ? mm / o.totalM : 1; o.onProgress?.(mm); say(`מקליט סרטון… ${Math.round(prog * 100)}%. השאר את המסך הזה פתוח.`); });
      off(); off = null;
      if (cancelled) return;
      const blob = await r.finish();
      rec = null;
      const ext = videoExt(mime!);
      const file = new File([blob], `${o.fileBase}.${ext}`, { type: blob.type });
      if (lastUrl) URL.revokeObjectURL(lastUrl);
      const url = lastUrl = URL.createObjectURL(blob);
      const canShareFile = typeof navigator.share === 'function' && (navigator as any).canShare?.({ files: [file] });
      // השיתוף דורש לחיצה חדשה: הדפדפן אינו מרשה לפתוח את תפריט השיתוף אחרי המתנה ארוכה
      set(box, h('div', { class: 'note', role: 'status' },
        h('b', {}, 'הסרטון מוכן'), ` (${(blob.size / 1e6).toFixed(1)}MB, ${ext.toUpperCase()})`,
        h('video', { src: url, controls: '', playsinline: '', class: 'fly-video' }),
        h('div', { class: 'row', style: 'margin-top:8px' },
          canShareFile ? h('button', { class: 'primary', onclick: async () => { try { await navigator.share({ files: [file] }); } catch { /* המשתמש ביטל */ } } }, 'שתף את הסרטון') : null,
          h('a', { class: 'btn', href: url, download: file.name }, 'שמור כקובץ')),
        ext === 'webm' ? h('div', { class: 'muted small' }, 'הדפדפן הזה מקליט בפורמט WebM, שלא תמיד מתנגן בוואטסאפ או באייפון.') : null));
    } catch (e) {
      say('יצירת הסרטון נכשלה: ' + ((e as Error).message || 'שגיאה'));
    } finally {
      off?.(); rec?.cancel();
      if (cancelled) set(box);
      busy = false; cancelNow = null; label(); o.onBusy?.(false); o.onProgress?.(null);
    }
  }
  return { button, box, note: null, cancel() { cancelNow?.(); if (lastUrl) URL.revokeObjectURL(lastUrl); } };
}
