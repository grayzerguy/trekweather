/** סיכום טיול: המסלול שהוקלט, הנתונים שלו, פרופיל הגובה והתמונות שצולמו בדרך. הכול מהטלפון, בלי רשת. */
import { download, h, km, num, set } from './dom';
import { startFlightRecorder, videoExt, videoMime } from './flyvideo';
import { parseGpx } from './gpx';
import { icon } from './icons';
import { createMap, type RouteMap } from './map';
import { trackToGpx, type Track } from './nav';
import { statLines, summaryStats, type SummaryStats } from './tracksummary';
import { drawProfile } from './profile';
import { derive, tripFromGpx } from './route';
import type { Settings } from './settings';
import { deleteTrack, listTracks, putTrip } from './store';
import { deleteTrackPhoto, deleteTrackPhotos, getTrackPhoto, listTrackPhotos, photoAlongM, type TrackPhoto } from './trackphotos';
import { fmtDayTime, fmtTime } from './tz';
import { routeTimeZone } from './route';

const fileName = (name: string) => name.replace(/[^\w\u0590-\u05ff -]+/g, '_') || 'track';

/** תמונת סיכום לשיתוף: שם, נתונים, קו המסלול ועד ארבע תמונות. בלי מפת רקע, כדי שלא תהיה תלויה ברשת. */
export async function summaryPicture(track: Track, s: SummaryStats, tz: string, photos: { bmp: ImageBitmap }[]): Promise<Blob | null> {
  const W = 1080, P = 56, c = document.createElement('canvas');
  const shown = photos.slice(0, 4);
  const cell = shown.length ? Math.floor((W - 2 * P - 16) / 2) : 0;
  const rows = Math.ceil(shown.length / 2);
  const lines = statLines(s);
  const statsH = Math.ceil(lines.length / 2) * 104;
  const sketchH = 560;
  c.width = W; c.height = 210 + statsH + sketchH + 40 + rows * (cell + 16) + 90;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.direction = 'rtl'; ctx.textAlign = 'right'; ctx.textBaseline = 'top';
  const X = W - P;
  ctx.fillStyle = '#111418'; ctx.font = '800 60px system-ui, sans-serif';
  ctx.fillText(track.name.slice(0, 32), X, 48, W - 2 * P);
  ctx.fillStyle = '#5b6470'; ctx.font = '500 36px system-ui, sans-serif';
  ctx.fillText(fmtDayTime(track.startedAt, tz), X, 130, W - 2 * P);
  let y = 210;
  lines.forEach(([label, value], i) => {
    const x = i % 2 === 0 ? X : W / 2 - 8, yy = y + Math.floor(i / 2) * 104;
    ctx.fillStyle = '#5b6470'; ctx.font = '400 30px system-ui, sans-serif'; ctx.fillText(label, x, yy);
    ctx.fillStyle = '#111418'; ctx.font = '700 46px system-ui, sans-serif'; ctx.fillText(value, x, yy + 36);
  });
  y += statsH;
  // קו המסלול, בקנה מידה אחיד לשני הצירים
  ctx.fillStyle = '#f1f4f2'; ctx.fillRect(P, y, W - 2 * P, sketchH);
  const n = track.lat.length;
  if (n > 1) {
    const lat0 = track.lat.reduce((a, b) => a + b, 0) / n, kx = Math.cos((lat0 * Math.PI) / 180);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) { const x = track.lon[i] * kx, yy = track.lat[i]; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, yy); maxY = Math.max(maxY, yy); }
    const pad = 40, sc = Math.min((W - 2 * P - 2 * pad) / Math.max(maxX - minX, 1e-6), (sketchH - 2 * pad) / Math.max(maxY - minY, 1e-6));
    const ox = P + (W - 2 * P - (maxX - minX) * sc) / 2, oy = y + (sketchH - (maxY - minY) * sc) / 2;
    const px = (i: number): [number, number] => [ox + (track.lon[i] * kx - minX) * sc, oy + (maxY - track.lat[i]) * sc];
    ctx.strokeStyle = '#1b7f3b'; ctx.lineWidth = 8; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath(); for (let i = 0; i < n; i++) { const [a, b] = px(i); if (i) ctx.lineTo(a, b); else ctx.moveTo(a, b); } ctx.stroke();
    const dot = (i: number, color: string) => { const [a, b] = px(i); ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(a, b, 16, 0, 7); ctx.fill(); ctx.fillStyle = color; ctx.beginPath(); ctx.arc(a, b, 11, 0, 7); ctx.fill(); };
    dot(0, '#1b7f3b'); dot(n - 1, '#b00020');
  }
  y += sketchH + 40;
  shown.forEach(({ bmp }, i) => {
    const x = P + (i % 2) * (cell + 16), yy = y + Math.floor(i / 2) * (cell + 16);
    const k = Math.max(cell / bmp.width, cell / bmp.height), sw = cell / k, sh = cell / k;
    ctx.drawImage(bmp, (bmp.width - sw) / 2, (bmp.height - sh) / 2, sw, sh, x, yy, cell, cell);
  });
  y += rows * (cell + 16);
  ctx.fillStyle = '#5b6470'; ctx.font = '400 30px system-ui, sans-serif';
  ctx.fillText('TrekWeather · מסלול מוקלט מ-GPS. ירוק: התחלה, אדום: סיום.', X, y + 10, W - 2 * P);
  return new Promise((res) => c.toBlob((b) => res(b), 'image/jpeg', 0.88));
}

export async function viewTrack(app: HTMLElement, id: string, settings: Settings, topBar: (title: string) => HTMLElement): Promise<() => void> {
  const track = (await listTracks().catch(() => [] as Track[])).find((t) => t.id === id && t.endedAt != null);
  if (!track || track.lat.length < 2) {
    set(app, topBar('סיכום טיול'), h('div', { class: 'card' }, 'ההקלטה לא נמצאה בטלפון הזה.'));
    return () => {};
  }
  const tz = routeTimeZone(track.lat[0], track.lon[0]);
  const s = summaryStats(track);
  // המסלול המוקלט כטיול זמני, רק בשביל המפה ופרופיל הגובה. הוא אינו נשמר.
  const trip = tripFromGpx(parseGpx(trackToGpx(track), track.name), settings);
  const d = derive(trip, settings);
  let photos = await listTrackPhotos(id);
  const urls = new Map<string, string>();
  let map: RouteMap | null = null;
  let status = '';

  const mapEl = h('div', { id: 'map', dir: 'ltr' });
  // תלת־ממד וטיסה לאורך המסלול
  let is3d = false, stopFly: (() => void) | null = null, shownPhoto = '';
  const photoAt = photos.map((p) => ({ id: p.id, m: photoAlongM(track, p.t) }));
  const flyPhoto = h('img', { class: 'fly-photo hidden', alt: '' }) as HTMLImageElement;
  const btn3d = h('button', { 'aria-pressed': 'false', onclick: () => toggle3d() }, 'תלת־ממד');
  const btnFly = h('button', { onclick: () => toggleFly() }, icon('play', 18), 'טיסה לאורך המסלול');
  const flyNote = h('div', { class: 'muted small', role: 'status' });
  function toggle3d(force?: boolean) {
    const want = force ?? !is3d;
    if (want === is3d || !map) return is3d;
    if (want && !map.set3d(true)) { flyNote.textContent = 'אין במפה נתוני גובה לאזור הזה כרגע, ולכן אין תצוגת תלת־ממד.'; return false; }
    if (!want) { stopFlight(); map.set3d(false); setTimeout(() => map?.fitRoute(), 550); }
    is3d = want;
    btn3d.classList.toggle('primary', is3d); btn3d.setAttribute('aria-pressed', String(is3d));
    flyNote.textContent = is3d ? 'גרור בשתי אצבעות למעלה ולמטה כדי לשנות את זווית המבט. הגבהים מודגשים פי 1.5.' : '';
    return is3d;
  }
  function stopFlight() {
    stopFly?.(); stopFly = null; shownPhoto = '';
    flyPhoto.classList.add('hidden');
    btnFly.replaceChildren(icon('play', 18), 'טיסה לאורך המסלול');
  }
  // 20 שניות לק"מ הראשון, ועד דקה וחצי למסלול ארוך
  const flightMs = () => Math.max(15000, Math.min(90000, (s.distanceM / 1000) * 6000 + 14000));
  const photoIdAt = (m: number) => { let cur = ''; for (const p of photoAt) if (p.m <= m + 30) cur = p.id; return cur; };

  // ---------- סרטון ----------
  let videoBusy = false, videoCancel: (() => void) | null = null;
  const videoBox = h('div', {});
  const mime = videoMime();
  const btnVideo = h('button', { onclick: () => void makeVideo() }, icon('record', 18), 'צור סרטון מהטיסה');
  async function makeVideo() {
    if (videoBusy) { videoCancel?.(); return; }
    if (!map || !mime) return;
    stopFlight();
    if (!toggle3d(true)) return;
    videoBusy = true;
    let cancelled = false, stop: (() => void) | null = null, rec: ReturnType<typeof startFlightRecorder> | null = null, off: (() => void) | null = null;
    const m = map;
    videoCancel = () => { cancelled = true; stop?.(); };
    btnVideo.replaceChildren(icon('stop', 18), 'בטל');
    btn3d.disabled = true; btnFly.disabled = true;
    const say2 = (t: string) => set(videoBox, h('div', { class: 'note', role: 'status' }, t));
    const fly = (ms: number, on: (mm: number) => void) => new Promise<void>((res) => { stop = m.flyAlong(track!.lat, track!.lon, ms, on, res); const prev = stop; stop = () => { prev(); res(); }; });
    try {
      const bmps = new Map<string, ImageBitmap>();
      for (const p of photos) { const b = await getTrackPhoto(p.id); if (b) try { bmps.set(p.id, await createImageBitmap(b)); } catch { /* תמונה פגומה */ } }
      const ms = Math.min(60000, flightMs());
      // מעבר מהיר ראשון, בלי הקלטה, כדי שהמפה של כל המסלול תיטען לפני שמצלמים
      say2('מכין את המפה לאורך המסלול…');
      await fly(Math.max(5000, ms / 3), () => {});
      if (cancelled) return;
      await new Promise<void>((res) => { const t = setTimeout(res, 4000); m.whenIdle(() => { clearTimeout(t); res(); }); m.resize(); });
      if (cancelled) return;
      const sub = statLines(s).filter(([l]) => l === 'מרחק' || l === 'זמן כולל' || l === 'עלייה').map(([l, v]) => `${l} ${v}`).join(' · ');
      let prog = 0;
      rec = startFlightRecorder(m.canvas(), mime, track!.name, sub, '© OpenStreetMap · OpenFreeMap · Mapterhorn · TrekWeather');
      const r = rec;
      off = m.onRender(() => r.frame(bmps.get(photoIdAt(prog * s.distanceM)) ?? null, prog));
      await fly(ms, (mm) => { prog = s.distanceM > 0 ? mm / s.distanceM : 1; say2(`מקליט סרטון… ${Math.round(prog * 100)}%. השאר את המסך הזה פתוח.`); });
      off(); off = null;
      if (cancelled) { r.cancel(); return; }
      const blob = await r.finish();
      rec = null;
      const file = new File([blob], `${fileName(track!.name)}.${videoExt(mime)}`, { type: blob.type });
      const url = URL.createObjectURL(blob);
      urls.set('video:' + Date.now(), url);
      const canShareFile = typeof navigator.share === 'function' && (navigator as any).canShare?.({ files: [file] });
      // השיתוף דורש לחיצה חדשה: הדפדפן אינו מרשה לפתוח את תפריט השיתוף אחרי המתנה ארוכה
      set(videoBox, h('div', { class: 'note', role: 'status' },
        h('b', {}, 'הסרטון מוכן'), ` (${(blob.size / 1e6).toFixed(1)}MB, ${videoExt(mime).toUpperCase()})`,
        h('video', { src: url, controls: '', playsinline: '', class: 'fly-video' }),
        h('div', { class: 'row', style: 'margin-top:8px' },
          canShareFile ? h('button', { class: 'primary', onclick: async () => { try { await navigator.share({ files: [file] }); } catch { /* המשתמש ביטל */ } } }, 'שתף את הסרטון') : null,
          h('a', { class: 'btn', href: url, download: file.name }, 'שמור כקובץ')),
        videoExt(mime) === 'webm' ? h('div', { class: 'muted small' }, 'הדפדפן הזה מקליט בפורמט WebM, שלא תמיד מתנגן בוואטסאפ או באייפון.') : null));
    } catch (e) {
      say2('יצירת הסרטון נכשלה: ' + ((e as Error).message || 'שגיאה'));
    } finally {
      off?.(); rec?.cancel();
      if (cancelled) set(videoBox);
      videoBusy = false; videoCancel = null;
      btnVideo.replaceChildren(icon('record', 18), 'צור סרטון מהטיסה');
      btn3d.disabled = false; btnFly.disabled = false;
    }
  }

  function toggleFly() {
    if (stopFly) return stopFlight();
    if (!map || !toggle3d(true)) return;
    const ms = flightMs();
    btnFly.replaceChildren(icon('pause', 18), 'עצור');
    stopFly = map.flyAlong(track!.lat, track!.lon, ms, (m) => {
      // תמונה מוצגת מרגע שעוברים את המקום שבו צולמה, עד התמונה הבאה
      const cur = photoIdAt(m);
      if (cur !== shownPhoto) {
        shownPhoto = cur;
        const url = cur ? urls.get(cur) : undefined;
        flyPhoto.classList.toggle('hidden', !url);
        if (url) flyPhoto.src = url;
      }
    }, () => { stopFly = null; btnFly.replaceChildren(icon('play', 18), 'טיסה לאורך המסלול'); });
  }
  const mapNote = h('div', {});
  const canvas = h('canvas', { class: 'profile', role: 'img', 'aria-label': 'פרופיל הגובה של המסלול שהוקלט' });
  const gallery = h('div', {});
  const statusBox = h('div', { class: 'muted small', role: 'status' });
  const say = (t: string) => { status = t; statusBox.textContent = t; };

  async function renderGallery() {
    if (!photos.length) {
      set(gallery, h('p', { class: 'muted small' }, 'לא צולמו תמונות בהקלטה הזו. בזמן הקלטה מופיע במסך הניווט כפתור מצלמה.'));
      return;
    }
    const figs: Node[] = [];
    for (const [i, p] of photos.entries()) {
      if (!urls.has(p.id)) { const b = await getTrackPhoto(p.id); if (b) urls.set(p.id, URL.createObjectURL(b)); }
      const url = urls.get(p.id);
      figs.push(h('figure', {},
        url ? h('img', { src: url, alt: `תמונה ${i + 1}`, loading: 'lazy' }) : h('div', { class: 'muted small' }, 'התמונה לא נמצאה'),
        h('figcaption', {}, num(`${i + 1} · ${fmtTime(p.t, tz)} · ק"מ ${km(photoAlongM(track!, p.t))}`), ' ',
          h('button', { class: 'link small', onclick: async () => { if (!confirm('למחוק את התמונה?')) return; photos = await deleteTrackPhoto(id, p.id); markPhotos(); await renderGallery(); } }, 'מחק'))));
    }
    set(gallery, h('div', { class: 'poi-photos track-photos' }, ...figs));
  }
  const markPhotos = () => map?.setMyPoints(photos.map((p: TrackPhoto, i) => ({ id: p.id, name: `תמונה ${i + 1}`, lat: p.lat, lon: p.lon })));

  async function sharePicture() {
    say('מכין תמונה…');
    const bmps: { bmp: ImageBitmap }[] = [];
    for (const p of photos.slice(0, 4)) { const b = await getTrackPhoto(p.id); if (b) try { bmps.push({ bmp: await createImageBitmap(b) }); } catch { /* תמונה פגומה: מדלגים */ } }
    const blob = await summaryPicture(track!, s, tz, bmps);
    if (!blob) return say('יצירת התמונה נכשלה.');
    const file = new File([blob], `${fileName(track!.name)}.jpg`, { type: 'image/jpeg' });
    say('');
    if (typeof navigator.share === 'function' && (navigator as any).canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); } catch { /* המשתמש ביטל */ }
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = h('a', { href: url, download: file.name });
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    say('התמונה ירדה כקובץ.');
  }

  set(app,
    topBar(track.name),
    h('div', { class: 'card' },
      h('div', { class: 'muted small' }, `${fmtDayTime(track.startedAt, tz)} עד ${fmtTime(track.endedAt ?? track.t[track.t.length - 1], tz)}`),
      h('div', { class: 'stats track-stats' }, ...statLines(s).map(([label, value]) => h('div', {}, h('span', { class: 'muted small' }, label), h('b', {}, num(value))))),
      s.ascentM == null ? h('div', { class: 'muted small' }, 'אין מספיק נתוני גובה מה-GPS לחישוב עלייה וירידה.') : h('div', { class: 'muted small' }, 'עלייה וירידה מגובה ה-GPS, שאינו מדויק כמו מפת גבהים.')),
    mapNote, h('div', { class: 'map-wrap' }, mapEl, flyPhoto),
    h('div', { class: 'row', style: 'margin:8px 0' }, btn3d, btnFly, mime ? btnVideo : null), flyNote, videoBox,
    mime ? null : h('div', { class: 'muted small' }, 'הדפדפן הזה אינו תומך בהקלטת סרטון. אפשר להקליט את המסך בזמן הטיסה.'),
    d.hasEle ? h('div', { class: 'card' }, h('h2', {}, 'פרופיל גובה'), canvas) : null,
    h('div', { class: 'card' }, h('h2', {}, `תמונות מהדרך${photos.length ? ` (${photos.length})` : ''}`), gallery,
      h('div', { class: 'muted small' }, 'התמונות שמורות בטלפון הזה בלבד: הן אינן עוברות בסנכרון ואינן בקובץ הגיבוי.')),
    h('div', { class: 'card' }, h('h2', {}, 'שיתוף ושמירה'),
      h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: () => void sharePicture() }, icon('camera', 20), 'שתף תמונת סיכום'),
        h('button', { onclick: () => download(`${fileName(track.name)}.gpx`, trackToGpx(track), 'application/gpx+xml') }, 'ייצא GPX'),
        h('button', { onclick: async () => { await putTrip(trip); location.hash = `#/trip/${trip.id}`; } }, 'שמור כמסלול')),
      statusBox,
      h('div', { class: 'muted small' }, 'תמונת הסיכום כוללת את קו המסלול, הנתונים ועד ארבע התמונות הראשונות. שום דבר לא נשלח בלי לחיצה שלך.'),
      h('button', { class: 'danger', style: 'margin-top:12px', onclick: async () => { if (!confirm(`למחוק את "${track.name}" ואת התמונות שלה?`)) return; await deleteTrackPhotos(id); await deleteTrack(id); location.hash = '#/trips'; } }, 'מחק הקלטה ותמונות')),
  );
  await renderGallery();
  const draw = () => { if (!d.hasEle) return; try { drawProfile(canvas, d, [], null); } catch { /* אין גבהים */ } };
  draw();
  addEventListener('resize', draw);
  map = await createMap(mapEl, trip, d, settings.layers, (msg) => set(mapNote, h('div', { class: 'note' }, msg)), (msg) => set(mapNote, h('div', { class: 'note' }, msg)));
  markPhotos();
  void status;
  return () => { videoCancel?.(); stopFly?.(); removeEventListener('resize', draw); for (const u of urls.values()) URL.revokeObjectURL(u); };
}
