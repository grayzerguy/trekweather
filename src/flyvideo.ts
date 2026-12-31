/**
 * הקלטת הטיסה לאורך המסלול כסרטון, בדפדפן בלבד: כל פריים של המפה מועתק לקנבס, מעליו התמונה,
 * כותרת וקרדיטים, והקנבס מוקלט ב-MediaRecorder. שום דבר לא נשלח לשרת.
 */
const MIMES = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

/** סוג הווידאו שהדפדפן יודע להקליט, או null כשאין הקלטה. MP4 עדיף: הוא נפתח בוואטסאפ ובאייפון. */
export function videoMime(isSupported: (m: string) => boolean = (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)): string | null {
  for (const m of MIMES) { try { if (isSupported(m)) return m; } catch { /* דפדפן ישן */ } }
  return null;
}
export const videoExt = (mime: string) => (mime.startsWith('video/mp4') ? 'mp4' : 'webm');

/** גודל הסרטון: רוחב עד 720, אותו יחס כמו המפה, ומידות זוגיות (דרישה של מקודדי וידאו). */
export function videoSize(srcW: number, srcH: number, maxW = 720): { w: number; h: number } {
  const w0 = Math.min(maxW, srcW || maxW);
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  return { w: even(w0), h: even(srcW > 0 ? (w0 * srcH) / srcW : w0) };
}

export interface FlightRecorder {
  /** לקרוא אחרי כל ציור של המפה */
  frame(photo: ImageBitmap | null, progress: number): void;
  finish(): Promise<Blob>;
  cancel(): void;
}

export function startFlightRecorder(src: HTMLCanvasElement, mime: string, title: string, subtitle: string, credit: string): FlightRecorder {
  const { w, h } = videoSize(src.width, src.height);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d')!;
  const stream = c.captureStream(30);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_000_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  let failed: Error | null = null;
  rec.onerror = () => { failed = new Error('ההקלטה נכשלה בדפדפן.'); };
  rec.start(1000);
  const k = w / 720;
  return {
    frame(photo, progress) {
      ctx.drawImage(src, 0, 0, w, h);
      if (photo) {
        const s = Math.round(w * 0.42), x = Math.round(16 * k), y = Math.round(16 * k);
        const sc = Math.max(s / photo.width, s / photo.height), sw = s / sc, sh = s / sc;
        ctx.fillStyle = '#ffffff'; ctx.fillRect(x - 4 * k, y - 4 * k, s + 8 * k, s + 8 * k);
        ctx.drawImage(photo, (photo.width - sw) / 2, (photo.height - sh) / 2, sw, sh, x, y, s, s);
      }
      // פס תחתון: שם הטיול, נתונים, קרדיטים ופס התקדמות
      const bar = Math.round(104 * k);
      const g = ctx.createLinearGradient(0, h - bar * 1.5, 0, h);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.4, 'rgba(0,0,0,.6)'); g.addColorStop(1, 'rgba(0,0,0,.82)');
      ctx.fillStyle = g; ctx.fillRect(0, h - bar * 1.5, w, bar * 1.5);
      ctx.direction = 'rtl'; ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#ffffff';
      ctx.font = `800 ${Math.round(30 * k)}px system-ui, sans-serif`; ctx.fillText(title.slice(0, 34), w - 18 * k, h - 62 * k, w - 36 * k);
      ctx.font = `500 ${Math.round(22 * k)}px system-ui, sans-serif`; ctx.fillText(subtitle, w - 18 * k, h - 32 * k, w - 36 * k);
      ctx.direction = 'ltr'; ctx.textAlign = 'left'; ctx.fillStyle = 'rgba(255,255,255,.8)';
      ctx.font = `400 ${Math.round(13 * k)}px system-ui, sans-serif`; ctx.fillText(credit, 12 * k, h - 12 * k, w - 24 * k);
      ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.fillRect(0, h - 4 * k, w, 4 * k);
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, h - 4 * k, w * Math.min(1, Math.max(0, progress)), 4 * k);
    },
    finish() {
      return new Promise((res, rej) => {
        if (failed) return rej(failed);
        rec.onstop = () => { stream.getTracks().forEach((t) => t.stop()); const b = new Blob(chunks, { type: mime.split(';')[0] }); b.size > 0 ? res(b) : rej(new Error('הסרטון יצא ריק.')); };
        try { rec.stop(); } catch { rej(new Error('ההקלטה נכשלה בדפדפן.')); }
      });
    },
    cancel() {
      try { rec.onstop = null; if (rec.state !== 'inactive') rec.stop(); } catch { /* כבר נעצר */ }
      stream.getTracks().forEach((t) => t.stop());
    },
  };
}
