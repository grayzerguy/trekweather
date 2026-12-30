/** בקר רדאר גשם ועננים: הפעלה, שעת הצילום, הנפשה, כיוון הרוח, כיסוי ומקור */
import { icon } from './icons';
import { h, set } from './dom';
import { CLOUD_MAXZOOM, CLOUD_STALE_MS, cloudUrl, coverageUrl, dirName, loadRadar, parseWind, probeUrl, PROVIDERS, RADAR_STALE_MS, RadarError, rainFraction, tileUrl, windUrl, type Frame, type ProviderId, type RadarData, type SteeringWind } from './radar';
import { windyUrl } from './share';
import type { RouteMap } from './map';
import { imsView, isThunderAlert, loadOfficial, type AlertItem } from './alerts';
import { gridPoints, padBounds, parseThunder, thunderUrl, windyThunderUrl, type ThunderResult } from './thunder';

export interface RadarCtl { el: HTMLElement; dispose(): void }

const clock = (t: number, tz: string) => new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(t);
const FRAME_MS = 700, MAX_LOOPS = 10;

export function radarControl(getMap: () => RouteMap | null, tz: string, pref: { get(): string; set(v: string): void }, getFix: () => [number, number] | null = () => null): RadarCtl {
  const el = h('div', { class: 'radar' });
  let on = false, busy = false, data: RadarData | null = null, idx = 0, cov = false, err = '';
  let mode: 'rain' | 'clouds' = 'rain';
  let timer: number | null = null;
  let anim: number | null = null, loops = 0;
  /** ברירת המחדל היא הדמיה; "מצב כרגע" או גרירת המחוון עוברים לתמונה אחת */
  let wantAnim = true, moreOpen = false;
  let wind: SteeringWind | null = null, windErr = '', windAt: [number, number] | null = null;
  /** האם יש גשם בתמונה באזור המפה: null = לא נבדק או נכשל */
  let rain: { key: string; frac: number | null } | null = null;

  // ---- סופות רעמים לפי תחזית ----
  let thOn = false, thBusy = false, thErr = '', th: ThunderResult | null = null, thTimer: number | null = null, thAlerted = false, audio: AudioContext | null = null;
  /** רעם קצר מסונתז: רעש מסונן שדועך. בלי קובץ קול. */
  function rumble() {
    try {
      if (!audio) return;
      const len = Math.floor(audio.sampleRate * 1.6), buf = audio.createBuffer(1, len, audio.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.2);
      const src = audio.createBufferSource(), lp = audio.createBiquadFilter(), g = audio.createGain();
      src.buffer = buf; lp.type = 'lowpass'; lp.frequency.value = 220; g.gain.value = 0.9;
      src.connect(lp).connect(g).connect(audio.destination); src.start();
    } catch { /* בלי קול */ }
  }
  /** אזהרות רשמיות על סופות רעמים שבתוקף. null = לא ידוע (שירות לא מחובר או תקלה). */
  let thOfficial: AlertItem[] | null = null, thOfficialNote = '', thOfficialSeen = new Set<string>();
  async function loadThunderOfficial() {
    const st = await loadOfficial();
    if (!st.configured) { thOfficial = null; thOfficialNote = 'שירות האזהרות לא מחובר, ולכן אזהרות רשמיות על סופות רעמים אינן נבדקות כאן.'; return; }
    if (!st.cache) { thOfficial = null; thOfficialNote = `האזהרות הרשמיות לא נטענו (${st.error || 'אין חיבור'}). זה אינו אומר שאין אזהרה.`; return; }
    const v = imsView(st.cache.data, Date.now());
    thOfficial = v.active.map((a) => a.item).filter(isThunderAlert);
    thOfficialNote = v.state === 'stale' || v.state === 'never' || st.error ? 'האזהרות הרשמיות לא עודכנו לאחרונה. ייתכן שיש אזהרה שאינה מוצגת.' : '';
    const fresh = thOfficial.filter((i) => !thOfficialSeen.has(i.id));
    if (fresh.length) { fresh.forEach((i) => thOfficialSeen.add(i.id)); rumble(); try { navigator.vibrate?.([300, 150, 300]); } catch { /* אין רטט */ } }
  }
  async function loadThunder() {
    const map = getMap();
    if (!thOn || !map || thBusy) return;
    thBusy = true; thErr = ''; render();
    try {
      await loadThunderOfficial().catch(() => { thOfficial = null; thOfficialNote = 'האזהרות הרשמיות לא נטענו. זה אינו אומר שאין אזהרה.'; });
      render();
      if (navigator.onLine === false) throw new Error('אין רשת');
      const fix = getFix();
      const pts = [...(fix ? [{ lat: +fix[0].toFixed(2), lon: +fix[1].toFixed(2) }] : []), ...gridPoints(padBounds(map.bounds()), 5)];
      const res = await fetch(thunderUrl(pts));
      if (!res.ok) throw new Error(res.status === 429 ? 'מכסת הקריאות ל-Open-Meteo מוצתה' : `HTTP ${res.status}`);
      th = parseThunder(await res.json(), pts, fix ? 0 : -1, Date.now());
      if (!thOn) return;
      map.setThunder(th.hits.map((x) => ({ lat: x.lat, lon: x.lon, label: `תחזית: סופת רעמים${x.hail ? ' עם ברד' : ''} סביב ${clock(x.time, tz)}` })));
      if (th.own && !thAlerted) { thAlerted = true; rumble(); try { navigator.vibrate?.([300, 150, 300]); } catch { /* אין רטט */ } }
      if (!th.own) thAlerted = false;
    } catch (e) {
      th = null; getMap()?.setThunder([]);
      thErr = `תחזית סופות הרעמים לא נטענה (${(e as Error).message || 'אין חיבור'}). זה אינו אומר שאין סופות.`;
    }
    thBusy = false; render();
  }
  function toggleThunder(v: boolean) {
    thOn = v;
    if (thTimer != null) { clearInterval(thTimer); thTimer = null; }
    if (v) {
      try { audio = audio ?? new (window.AudioContext || (window as any).webkitAudioContext)(); void audio.resume(); } catch { audio = null; }
      void loadThunder();
      thTimer = window.setInterval(() => { if (!document.hidden) void loadThunder(); }, 15 * 60000);
    } else { th = null; thErr = ''; thAlerted = false; thOfficial = null; thOfficialNote = ''; getMap()?.setThunder([]); render(); }
  }
  function thunderBox(): HTMLElement {
    const sw = h('input', { type: 'checkbox' }) as HTMLInputElement;
    sw.checked = thOn;
    sw.addEventListener('change', () => toggleThunder(sw.checked));
    const head = h('div', { class: 'toggles' }, h('label', {}, sw, h('b', {}, 'סופות רעמים (תחזית)')));
    if (!thOn) return h('div', { class: 'thunder' }, head);
    const c = getMap()?.center();
    return h('div', { class: 'thunder' }, head,
      thBusy && !th ? h('span', { class: 'muted small' }, 'טוען…') : null,
      ...(thOfficial ?? []).map((i) => h('div', { class: 'nav-wx lv3', role: 'alert' }, h('b', {}, 'אזהרה רשמית בתוקף (השירות המטאורולוגי): '), i.title, h('div', { class: 'small' }, i.text.slice(0, 400)))),
      thOfficialNote ? h('div', { class: 'muted small' }, thOfficialNote) : null,
      thOfficial && thOfficial.length === 0 && !thOfficialNote ? h('div', { class: 'muted small' }, 'אין כרגע אזהרה רשמית על סופות רעמים בעדכון של השירות המטאורולוגי.') : null,
      thErr ? h('div', { class: 'err', role: 'alert' }, thErr) : null,
      th?.own ? h('div', { class: 'nav-wx lv3', role: 'alert' }, h('b', {}, `במיקום שלך נחזית סופת רעמים${th.own.hail ? ' עם ברד' : ''} סביב ${clock(th.own.time, tz)}.`), ' התרחק מרכסים, מעצים בודדים וממים.') : null,
      th ? h('div', {}, th.hits.length
        ? `סופת רעמים נחזית בשעתיים הקרובות ב-${th.hits.length} מתוך ${th.checked} נקודות באזור המפה. הן מסומנות בברק; התרחק במפה אם אינך רואה אותן.`
        : `המודל אינו חוזה סופת רעמים באזור המפה בשעתיים הקרובות (${th.checked} נקודות, נבדק ב-${clock(th.fetchedAt, tz)}).${thOfficial?.length ? ' המודל מחמיץ את הסופה שבאזהרה הרשמית: סמוך על האזהרה.' : ' מודלים מחמיצים סופות רעמים, בעיקר בחורף.'}`) : null,
      h('div', { class: 'muted small' }, 'הברק מסמן תחזית של מודל, לא ברק שנמדד. רק סופת רעמים מסומנת, לא גשם רגיל. מקור: Open-Meteo. ',
        c ? h('a', { href: windyThunderUrl(c[0], c[1]), target: '_blank', rel: 'noopener' }, 'ברקים חיים ב-Windy.com') : null),
      h('div', { class: 'row', style: 'gap:6px' }, h('button', { class: 'small', disabled: thBusy, onclick: () => void loadThunder() }, thBusy ? 'בודק…' : 'בדוק שוב לאזור המפה'),
        h('button', { class: 'small', onclick: () => { void audio?.resume(); rumble(); try { navigator.vibrate?.([300, 150, 300]); } catch { /* אין רטט */ } } }, 'נסה צליל')),
      !audio ? h('div', { class: 'muted small' }, 'הדפדפן לא מאפשר להשמיע צליל, ולכן ההתראה תהיה הודעה בלבד.') : null);
  }

  const frames = (): Frame[] => (!data ? [] : mode === 'rain' ? data.frames : data.clouds);
  const lastIdx = () => (mode === 'rain' ? data!.latest : frames().length - 1);

  async function probe() {
    const map = getMap();
    if (!on || !data || !map || mode !== 'rain' || anim != null) return;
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

  /** רוח בגובה העננים במרכז המפה. בקשה אחת קטנה, ורק כשהמרכז זז יותר מכ-50 ק"מ. */
  async function loadWind() {
    const map = getMap();
    if (!map) return;
    const [lat, lon] = map.center();
    if (windAt && Math.abs(windAt[0] - lat) < 0.5 && Math.abs(windAt[1] - lon) < 0.5 && wind && Date.now() - wind.at < 2 * 3600000) return;
    windAt = [lat, lon]; windErr = '';
    try {
      const res = await fetch(windUrl(lat, lon));
      if (!res.ok) throw new Error(res.status === 429 ? 'מכסת הקריאות ל-Open-Meteo מוצתה' : `HTTP ${res.status}`);
      wind = parseWind(await res.json(), Date.now());
    } catch (e) {
      wind = null; windErr = `כיוון הרוח לא נטען (${(e as Error).message || 'אין חיבור'}).`;
    }
    render();
  }

  // ---- ציר זמן על המפה: גוללים אחורה וקדימה בלי לפתוח את החלונית ----
  const barPlay = h('button', { class: 'rb-btn', 'aria-label': 'הדמיה' }) as HTMLButtonElement;
  const barPrev = h('button', { class: 'rb-btn', 'aria-label': 'תמונה קודמת' }, '‹') as HTMLButtonElement;
  const barNext = h('button', { class: 'rb-btn', 'aria-label': 'תמונה הבאה' }, '›') as HTMLButtonElement;
  const barSlider = h('input', { type: 'range', min: '0', step: '1', 'aria-label': 'זמן התמונה: שמאלה אחורה, ימינה קדימה' }) as HTMLInputElement;
  const barLabel = h('div', { class: 'rb-label', role: 'status' });
  const bar = h('div', { class: 'radar-bar hidden', dir: 'ltr' }, h('div', { class: 'rb-row' }, barPlay, barPrev, barSlider, barNext), barLabel);
  let barOn: RouteMap | null = null;
  const jump = (i: number) => { stop(); wantAnim = false; idx = Math.max(0, Math.min(frames().length - 1, i)); apply(); render(); };
  barSlider.addEventListener('input', () => jump(+barSlider.value));
  barPrev.addEventListener('click', () => jump(idx - 1));
  barNext.addEventListener('click', () => jump(idx + 1));
  barPlay.addEventListener('click', () => { if (anim != null) { stop(); wantAnim = false; apply(); render(); } else { wantAnim = true; play(); } });
  function renderBar(map: RouteMap) {
    const fr = frames();
    const show = on && !!data && fr.length > 0;
    bar.classList.toggle('hidden', !show);
    if (!show) return;
    if (barOn !== map) { map.mountOverlay(bar); barOn = map; }
    const f = fr[idx], last = fr[lastIdx()];
    const stale = Date.now() - last.time > (mode === 'rain' ? RADAR_STALE_MS : CLOUD_STALE_MS);
    barSlider.max = String(fr.length - 1);
    if (document.activeElement !== barSlider || +barSlider.value !== idx) barSlider.value = String(idx);
    barPrev.disabled = idx <= 0; barNext.disabled = idx >= fr.length - 1; barPlay.disabled = fr.length < 2;
    set(barPlay, icon(anim != null ? 'pause' : 'play', 18));
    barPlay.setAttribute('aria-label', anim != null ? 'עצור הדמיה' : 'הדמיה');
    const diff = Math.round((f.time - last.time) / 60000);
    barLabel.textContent = `${mode === 'rain' ? 'רדאר' : 'לוויין'} ${clock(f.time, tz)}${f.nowcast ? ` · תחזית ניסיונית (+${diff} דק')` : idx === lastIdx() ? (stale ? ' · תמונה ישנה' : ' · התמונה האחרונה') : ` · לפני ${-diff} דק'`}`;
    barLabel.classList.toggle('warn', !!f.nowcast || stale);
  }

  const apply = () => {
    const map = getMap();
    if (!map) return;
    const fr = frames();
    renderBar(map);
    map.setRadarLabel(null);
    if (!on || !data || fr.length === 0) return map.setRadar(null);
    const p = PROVIDERS[data.provider];
    map.setRadar(mode === 'rain'
      ? { frames: fr.map((f) => tileUrl(data!, f)), index: idx, preload: anim != null, maxzoom: p.maxzoom, coverage: cov ? coverageUrl(data.provider) : null, opacity: 0.75, nearFade: 0.35 }
      : (() => {
        const rf = rainNear(fr[idx].time);
        return { frames: fr.map((f) => cloudUrl(data!, f)), index: idx, preload: anim != null, maxzoom: CLOUD_MAXZOOM, coverage: null, opacity: 0.9, nearFade: 0, cloud: true,
          overlay: rf ? tileUrl(data!, rf) : null, overlayMaxzoom: p.maxzoom };
      })());
    void probe();
  };
  /** תמונת הרדאר הקרובה בזמן לתמונת הלוויין (עד 40 דקות), כדי לצייר את הגשם מעל העננים. בלי תחזית ניסיונית. */
  const rainNear = (t: number): Frame | null => {
    let best: Frame | null = null;
    for (const f of data!.frames) if (!f.nowcast && Math.abs(f.time - t) <= 40 * 60000 && (!best || Math.abs(f.time - t) < Math.abs(best.time - t))) best = f;
    return best;
  };
  const order = (): ProviderId[] => (pref.get() === 'rainviewer' ? ['rainviewer'] : pref.get() === 'librewxr' ? ['librewxr'] : ['librewxr', 'rainviewer']);

  function stop() { if (anim != null) { clearInterval(anim); anim = null; } }
  function play() {
    const n = frames().length;
    if (n < 2) return;
    stop(); loops = 0;
    idx = Math.max(0, lastIdx() - 11); // עד שעתיים אחורה ברדאר; כל התמונות בעננים
    anim = window.setInterval(() => {
      if (document.hidden) return;
      if (idx >= n - 1) {
        if (++loops >= MAX_LOOPS) { stop(); wantAnim = false; idx = lastIdx(); apply(); return render(); }
        idx = Math.max(0, lastIdx() - 11);
      } else idx++;
      apply(); render();
    }, FRAME_MS);
    apply(); render();
  }

  async function load() {
    if (busy) return;
    stop();
    busy = true; err = ''; render();
    try {
      if (navigator.onLine === false) throw new RadarError('אין רשת. רדאר ותמונות עננים אינם נשמרים לאופליין.');
      data = await loadRadar(order());
      if (mode === 'clouds' && data.clouds.length === 0) mode = 'rain';
      idx = lastIdx();
    } catch (e) {
      data = null;
      err = (e instanceof RadarError ? e.message : 'טעינת הרדאר נכשלה: ' + (e as Error).message) + ' אין תמונה להציג, וזה אינו אומר שאין גשם.';
    }
    busy = false;
    if (data && wantAnim && frames().length >= 2) play(); else { apply(); render(); }
    if (data) void loadWind();
  }

  function toggle(v: boolean) {
    on = v;
    if (v) wantAnim = true;
    if (timer != null) { clearInterval(timer); timer = null; }
    stop();
    if (on) {
      void load();
      // תמונה חדשה כל 10 דקות; מרעננים רק כשהמסך גלוי, בלי הנפשה, ורק אם המשתמש צופה בתמונה האחרונה
      timer = window.setInterval(() => { if (!document.hidden && data && (anim != null || idx === lastIdx())) void load(); }, 10 * 60000);
    } else { data = null; err = ''; apply(); render(); }
  }

  function windLine(): HTMLElement | null {
    if (windErr) return h('div', { class: 'muted small' }, windErr);
    if (!wind) return null;
    const one = (label: string, w: { speed: number; from: number }) => h('div', { class: 'wind-row' },
      h('span', { class: 'wind-arrow', style: `transform: rotate(${Math.round(w.from + 180)}deg)`, 'aria-hidden': 'true' }, '↑'),
      h('span', {}, h('b', {}, label), ` ${Math.round(w.speed)} קמ"ש מ${dirName(w.from)}, נושבת ל${dirName(w.from + 180)}.`));
    const map = getMap();
    const c = map ? map.center() : windAt;
    return h('div', { class: 'wind-box' },
      wind.aloft ? one('רוח בגובה העננים (כ-3 ק"מ):', wind.aloft) : h('div', { class: 'muted small' }, 'אין נתון לרוח בגובה העננים בנקודה הזו.'),
      wind.surface ? one('רוח בקרקע:', wind.surface) : null,
      h('div', { class: 'muted small' }, 'החץ מראה לאן הרוח נושבת בגובה העננים, כשהצפון למעלה. זו הערכה. מקור: Open-Meteo, במרכז המפה. ',
        c ? h('a', { href: windyUrl(c[0], c[1]), target: '_blank', rel: 'noopener' }, 'מפת רוחות מונפשת ב-Windy.com') : null));
  }

  function render() {
    const sw = h('input', { type: 'checkbox' }) as HTMLInputElement;
    sw.checked = on;
    sw.addEventListener('change', () => toggle(sw.checked));
    const head = h('div', { class: 'toggles' }, h('label', {}, sw, h('b', {}, 'רדאר גשם ולוויין')));
    if (!on) return set(el, head, thunderBox());
    if (busy && !data) return set(el, head, h('span', { class: 'muted small' }, 'טוען…'), thunderBox());
    if (!data) return set(el, head, h('div', { class: 'err', role: 'alert' }, err), h('button', { class: 'small', onclick: () => void load() }, 'נסה שוב'), thunderBox());
    const p = PROVIDERS[data.provider];
    const fr = frames();
    const f = fr[idx], last = fr[lastIdx()];
    const now = Date.now();
    const ageMin = Math.round((now - last.time) / 60000);
    const stale = now - last.time > (mode === 'rain' ? RADAR_STALE_MS : CLOUD_STALE_MS);
    const slider = h('input', { type: 'range', min: '0', max: String(fr.length - 1), step: '1', value: String(idx), 'aria-label': 'זמן התמונה' }) as HTMLInputElement;
    slider.addEventListener('input', () => { stop(); wantAnim = false; idx = +slider.value; apply(); render(); });
    const covBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
    covBox.checked = cov;
    covBox.addEventListener('change', () => { cov = covBox.checked; apply(); render(); });
    const src = h('select', { 'aria-label': 'מקור הרדאר' }, h('option', { value: 'auto' }, 'אוטומטי'), h('option', { value: 'librewxr' }, 'LibreWXR'), h('option', { value: 'rainviewer' }, 'RainViewer')) as HTMLSelectElement;
    src.value = ['librewxr', 'rainviewer'].includes(pref.get()) ? pref.get() : 'auto';
    src.addEventListener('change', () => { pref.set(src.value); void load(); });
    const modeBtn = (m: 'rain' | 'clouds', label: string) => h('button', { class: mode === m ? 'on' : '', 'aria-pressed': String(mode === m), disabled: m === 'clouds' && data!.clouds.length === 0,
      onclick: () => { if (mode === m) return; stop(); mode = m; idx = lastIdx(); rain = null; if (wantAnim && frames().length >= 2) play(); else { apply(); render(); } } }, label);
    const isNow = anim == null && idx === lastIdx();
    const more = h('details', { class: 'muted small' }, h('summary', {}, 'רוח, כיסוי, מקור והסברים')) as HTMLDetailsElement;
    more.open = moreOpen;
    more.addEventListener('toggle', () => { moreOpen = more.open; });
    more.append(
      h('div', {}, mode === 'rain' ? 'בזום קרוב הגשם מוצג שקוף יותר, כדי לא להסתיר את המסלול. התרחק כדי לראות אותו במלואו.' : 'בזום קרוב העננים מוסתרים, כדי לא להסתיר את המסלול. התרחק במפה כדי לראות אותם.'),
      h('div', {}, mode === 'rain' ? 'ההדמיה מציגה את השעתיים האחרונות ואת התחזית הניסיונית לשעה הקרובה, ונעצרת לבד אחרי עשרה סיבובים.' : 'ההדמיה מציגה את תמונות הלוויין של השעות האחרונות, ונעצרת לבד אחרי עשרה סיבובים. לבן = עננים. התמונה גסה, ולכן היא מועילה במבט רחב. בלילה מוצג ערוץ תת-אדום.'),
      windLine() ?? '',
      h('div', { class: 'toggles' }, mode === 'rain' ? h('label', {}, covBox, 'הצג כיסוי רדאר') : null, h('label', {}, 'מקור ', src), h('button', { class: 'small', disabled: busy, onclick: () => { windAt = null; void load(); } }, busy ? 'מרענן…' : 'רענן')),
      cov && mode === 'rain' ? h('div', {}, p.coverage) : '',
      h('div', {}, `${p.about} רדאר מחמיץ גשם מאחורי הרים ובקרבת הקרקע.`));
    set(el, head,
      h('div', { class: 'seg', role: 'group', 'aria-label': 'סוג התמונה' }, modeBtn('rain', 'גשם (רדאר)'), modeBtn('clouds', 'לוויין (עננים)')),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'אופן ההצגה' },
        h('button', { class: anim != null ? 'on' : '', 'aria-pressed': String(anim != null), disabled: fr.length < 2, onclick: () => { wantAnim = true; play(); } }, icon('play', 18), 'הדמיה'),
        h('button', { class: isNow ? 'on' : '', 'aria-pressed': String(isNow), onclick: () => { stop(); wantAnim = false; idx = lastIdx(); apply(); render(); } }, 'מצב כרגע')),
      data.clouds.length === 0 ? h('div', { class: 'muted small' }, `ל-${p.name} אין תמונות לוויין.`) : null,
      f.nowcast
        ? h('div', { class: 'nav-wx lv1' }, h('b', {}, `תחזית ניסיונית ל-${clock(f.time, tz)}`), ` (${Math.round((f.time - last.time) / 60000)} דק' אחרי הצילום האחרון). הזזה מחושבת של תמונת הרדאר, לא מדידה.`)
        : h('div', {}, h('b', {}, `צולם ב-${clock(f.time, tz)}`), idx === lastIdx() ? ` (לפני ${ageMin} דק')` : ` (${Math.round((last.time - f.time) / 60000)} דק' לפני התמונה האחרונה)`,
          mode === 'clouds' ? '. הלוויין מתעדכן פעם בשעה ומגיע באיחור.' : ''),
      stale ? h('div', { class: 'err', role: 'alert' }, `התמונה האחרונה ישנה (${ageMin} דק'). אל תסתמך עליה.`) : null,
      slider,
      mode === 'rain' && anim == null && rain?.frac != null
        ? (rain.frac === 0 ? h('div', { class: 'note' }, 'בתמונה הזו אין גשם סביב מרכז המפה (כ-250 ק"מ), ולכן אין צבע על המפה. זה מצב הרדאר, לא הבטחה שלא יירד גשם.')
          : h('div', {}, `יש גשם בתמונה ב-${rain.frac < 0.01 ? 'פחות מ-1' : Math.round(rain.frac * 100)}% מהאזור שסביב מרכז המפה (כ-250 ק"מ). התרחק במפה כדי לראות היכן.`)) : null,
      mode === 'rain' ? h('div', { class: 'radar-legend', 'aria-label': 'מקרא: מחלש לחזק' }, h('span', {}, 'חלש'), h('i', {}), h('span', {}, 'חזק')) : null,
      mode === 'clouds' ? h('div', { class: 'radar-legend cloud', 'aria-label': 'מקרא עננים: מדק לעבה' }, h('span', {}, 'ענן דק'), h('i', {}), h('span', {}, 'עבה')) : null,
      mode === 'clouds' ? (rainNear(f.time)
        ? h('div', {}, h('div', { class: 'small' }, `בצבע: גשם שמדד הרדאר ב-${clock(rainNear(f.time)!.time, tz)}, מצויר מעל העננים.`), h('div', { class: 'radar-legend', 'aria-label': 'מקרא גשם: מחלש לחזק' }, h('span', {}, 'גשם חלש'), h('i', {}), h('span', {}, 'חזק')))
        : h('div', { class: 'muted small' }, 'לתמונת הלוויין הזו אין תמונת רדאר קרובה בזמן, ולכן הגשם אינו מצויר עליה.')) : null,
      data.fallbackReason ? h('div', { class: 'note' }, `מוצג ${p.name} כגיבוי. ${data.fallbackReason}`) : null,
      err ? h('div', { class: 'err' }, err) : null,
      more,
      thunderBox(),
      h('div', { class: 'muted small' }, 'מקור: ', h('a', { href: p.creditUrl, target: '_blank', rel: 'noopener' }, p.credit), mode === 'clouds' ? ' (תמונת לוויין: NOAA GMGSI). ' : '. ', 'שטח נקי בתמונה אינו הבטחה שאין גשם.'));
  }
  render();
  return { el, dispose() { if (timer != null) clearInterval(timer); timer = null; stop(); bar.remove(); if (thTimer != null) clearInterval(thTimer); thTimer = null; getMap()?.setThunder([]); getMap()?.setRadarLabel(null); getMap()?.setRadar(null); } };
}
