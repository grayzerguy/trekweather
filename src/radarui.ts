/** בקר רדאר גשם: הפעלה, שעת הצילום, מעבר בין תמונות, כיסוי ומקור */
import { h, set } from './dom';
import { probeUrl, rainFraction } from './radar';
import { coverageUrl, isStale, loadRadar, PROVIDERS, RadarError, tileUrl, type ProviderId, type RadarData } from './radar';
import type { RouteMap } from './map';

export interface RadarCtl { el: HTMLElement; dispose(): void }

const clock = (t: number, tz: string) => new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(t);

export function radarControl(getMap: () => RouteMap | null, tz: string, pref: { get(): string; set(v: string): void }): RadarCtl {
  const el = h('div', { class: 'radar' });
  let on = false, busy = false, data: RadarData | null = null, idx = 0, cov = false, err = '';
  let timer: number | null = null;
  /** האם יש גשם בתמונה באזור המפה: null = לא נבדק או נכשל */
  let rain: { key: string; frac: number | null } | null = null;
  async function probe() {
    const map = getMap();
    if (!on || !data || !map) return;
    const [lat, lon] = map.center();
    const url = probeUrl(data, data.frames[idx], lat, lon);
    if (rain?.key === url) return;
    rain = { key: url, frac: null };
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error();
      const bmp = await createImageBitmap(await res.blob());
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      const frac = rainFraction(g.getImageData(0, 0, c.width, c.height).data);
      if (rain?.key === url) { rain = { key: url, frac }; render(); }
    } catch { /* בלי בדיקה: לא מוצגת שורת מצב */ }
  }

  const apply = () => {
    const map = getMap();
    if (!map) return;
    if (!on || !data) return map.setRadar(null);
    const p = PROVIDERS[data.provider];
    map.setRadar({ tiles: tileUrl(data, data.frames[idx]), maxzoom: p.maxzoom, coverage: cov ? coverageUrl(data.provider) : null });
    void probe();
  };
  const order = (): ProviderId[] => (pref.get() === 'rainviewer' ? ['rainviewer'] : pref.get() === 'librewxr' ? ['librewxr'] : ['librewxr', 'rainviewer']);

  async function load() {
    if (busy) return;
    busy = true; err = ''; render();
    try {
      if (navigator.onLine === false) throw new RadarError('אין רשת. רדאר אינו נשמר לאופליין.');
      data = await loadRadar(order());
      idx = data.latest;
    } catch (e) {
      data = null;
      err = (e instanceof RadarError ? e.message : 'טעינת הרדאר נכשלה: ' + (e as Error).message) + ' אין תמונת רדאר להציג, וזה אינו אומר שאין גשם.';
    }
    busy = false; apply(); render();
  }

  function toggle(v: boolean) {
    on = v;
    if (timer != null) { clearInterval(timer); timer = null; }
    if (on) {
      void load();
      // תמונה חדשה כל 10 דקות; מרעננים רק כשהמסך גלוי ורק אם המשתמש צופה בתמונה האחרונה
      timer = window.setInterval(() => { if (!document.hidden && data && idx === data.latest) void load(); }, 10 * 60000);
    } else { data = null; err = ''; apply(); render(); }
  }

  function render() {
    const sw = h('input', { type: 'checkbox' }) as HTMLInputElement;
    sw.checked = on;
    sw.addEventListener('change', () => toggle(sw.checked));
    const head = h('div', { class: 'toggles' }, h('label', {}, sw, h('b', {}, 'רדאר גשם')));
    if (!on) return set(el, head);
    if (busy && !data) return set(el, head, h('span', { class: 'muted small' }, 'טוען רדאר…'));
    if (!data) return set(el, head, h('div', { class: 'err', role: 'alert' }, err), h('button', { class: 'small', onclick: () => void load() }, 'נסה שוב'));
    const p = PROVIDERS[data.provider];
    const f = data.frames[idx], last = data.frames[data.latest];
    const now = Date.now();
    const ageMin = Math.round((now - last.time) / 60000);
    const slider = h('input', { type: 'range', min: '0', max: String(data.frames.length - 1), step: '1', value: String(idx), 'aria-label': 'זמן תמונת הרדאר' }) as HTMLInputElement;
    slider.addEventListener('input', () => { idx = +slider.value; apply(); render(); });
    const covBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
    covBox.checked = cov;
    covBox.addEventListener('change', () => { cov = covBox.checked; apply(); render(); });
    const src = h('select', { 'aria-label': 'מקור הרדאר' }, h('option', { value: 'auto' }, 'אוטומטי'), h('option', { value: 'librewxr' }, 'LibreWXR'), h('option', { value: 'rainviewer' }, 'RainViewer')) as HTMLSelectElement;
    src.value = ['librewxr', 'rainviewer'].includes(pref.get()) ? pref.get() : 'auto';
    src.addEventListener('change', () => { pref.set(src.value); void load(); });
    set(el, head,
      f.nowcast
        ? h('div', { class: 'nav-wx lv1' }, h('b', {}, `תחזית ניסיונית ל-${clock(f.time, tz)}`), ` (${Math.round((f.time - last.time) / 60000)} דק' אחרי הצילום האחרון). זו הזזה מחושבת של תמונת הרדאר, לא מדידה.`)
        : h('div', {}, h('b', {}, `צולם ב-${clock(f.time, tz)}`), idx === data.latest ? ` (לפני ${ageMin} דק')` : ` (${Math.round((last.time - f.time) / 60000)} דק' לפני התמונה האחרונה)`),
      isStale(data, now) ? h('div', { class: 'err', role: 'alert' }, `התמונה האחרונה ישנה (${ageMin} דק'). אל תסתמך עליה.`) : null,
      slider,
      rain?.frac == null ? null
        : rain.frac === 0 ? h('div', { class: 'note' }, 'הרדאר נטען, ובתמונה הזו אין גשם באזור שסביב מרכז המפה (כ-250 ק"מ). לכן לא רואים צבע על המפה. זה מצב הרדאר, לא הבטחה שלא ירד גשם.')
          : h('div', {}, `יש גשם בתמונה ב-${rain.frac < 0.01 ? 'פחות מ-1' : Math.round(rain.frac * 100)}% מהאזור שסביב מרכז המפה (כ-250 ק"מ). התרחק במפה כדי לראות היכן.`),
      h('div', { class: 'radar-legend', 'aria-label': 'מקרא: מחלש לחזק' }, h('span', {}, 'חלש'), h('i', {}), h('span', {}, 'חזק')),
      h('div', { class: 'toggles' }, h('label', {}, covBox, 'הצג כיסוי רדאר'), h('label', {}, 'מקור ', src), h('button', { class: 'small', disabled: busy, onclick: () => void load() }, busy ? 'מרענן…' : 'רענן')),
      cov ? h('div', { class: 'muted small' }, p.coverage) : null,
      data.fallbackReason ? h('div', { class: 'note' }, `מוצג ${p.name} כגיבוי. ${data.fallbackReason}`) : null,
      err ? h('div', { class: 'err' }, err) : null,
      h('div', { class: 'muted small' }, 'מקור: ', h('a', { href: p.creditUrl, target: '_blank', rel: 'noopener' }, p.credit), `. ${p.about} רדאר מחמיץ גשם מאחורי הרים ובקרבת הקרקע; שטח נקי בתמונה אינו הבטחה שאין גשם.`));
  }
  render();
  return { el, dispose() { if (timer != null) clearInterval(timer); timer = null; getMap()?.setRadar(null); } };
}
