/** כרטיס "אזהרות רשמיות" וכרטיס ההגדרות של שירות האזהרות */
import { h, set } from './dom';
import { fmtDayTime } from './tz';
import { AlertsError, AREA_NAMES, fetchAlerts, getAlertsCache, getAlertsConfig, IMS_LINK, imsView, normalizeUrl, RTG_LINK, saveAlertsConfig, sendTestPush, TYPE_NAMES, type AlertsCache } from './alerts';

const TZ = 'Asia/Jerusalem';
const ext = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
const hotline = () => h('a', { href: 'tel:*3639' }, '*3639');
const level = (text: string) => (/אדומ|אדום/.test(text) ? 3 : /כתומ|כתום/.test(text) ? 2 : 1);

function manualLinks() {
  return h('p', {}, 'בדוק ידנית לפני היציאה: ', ext(IMS_LINK, 'אזהרות השירות המטאורולוגי'), ', ', ext(RTG_LINK, 'מבזקי רשות הטבע והגנים'), ', ומוקד רט"ג ', hotline(), '.');
}

function body(cache: AlertsCache, error: string, now: number): Node[] {
  const d = cache.data;
  const v = imsView(d, d.now + (now - cache.fetchedAt));
  const out: Node[] = [];
  if (error) out.push(h('div', { class: 'err', role: 'alert' }, `${error} מוצג המצב האחרון שנשמר בטלפון, מ-${fmtDayTime(cache.fetchedAt, TZ)}.`));

  // השירות המטאורולוגי
  out.push(h('h3', {}, 'השירות המטאורולוגי'));
  const asOf = v.asOf != null ? fmtDayTime(v.asOf, TZ) : '';
  if (v.state === 'never') out.push(h('div', { class: 'err', role: 'alert' }, 'האזהרות עוד לא נקראו מהשירות המטאורולוגי. זה אינו אומר שאין אזהרות.'));
  if (v.state === 'stale') out.push(h('div', { class: 'err', role: 'alert' }, `תקלה: האזהרות לא נקראו מאז ${asOf}. ייתכן שיש אזהרות חדשות שאינן מוצגות כאן.`));
  if (v.state === 'partial') out.push(h('div', { class: 'err', role: 'alert' }, v.failedFeeds.length ? `תקלה בקריאת חלק מהערוצים (${v.failedFeeds.join('; ')}). ייתכן שיש שם אזהרות שאינן מוצגות.` : 'תקלה בקריאת האזהרות. ייתכן שהרשימה חלקית.'));
  for (const a of v.active) {
    const areas = a.area.split(',').map((x) => AREA_NAMES[x] ?? x).join(', ');
    out.push(h('div', { class: `nav-wx lv${level(a.item.title + a.item.text)}` },
      h('b', {}, `${TYPE_NAMES[a.type] ?? a.type}, ${areas}: ${a.item.title}`),
      h('div', {}, a.item.text),
      a.item.pub ? h('div', { class: 'muted small' }, 'פורסם ' + fmtDayTime(a.item.pub, TZ)) : null));
  }
  if (v.active.length === 0 && v.asOf != null) {
    out.push(h('p', {}, v.state === 'ok' ? `לא היו אזהרות בעדכון של השירות המטאורולוגי נכון ל-${asOf}.` : `בקריאה המוצלחת האחרונה (${asOf}) לא היו אזהרות.`));
  }
  if (v.asOf != null) out.push(h('p', { class: 'muted small' }, `${d.ims.credit} נקרא ב-${asOf}. `, ext(IMS_LINK, 'לאתר האזהרות')));

  // רשות הטבע והגנים
  out.push(h('h3', {}, 'רשות הטבע והגנים: מבזקים וסגירות'));
  const r = d.rtg;
  if (r.status === 'ok' && r.lastOk != null) {
    const rAge = d.now - r.lastOk;
    if (rAge > 2 * 3600000) out.push(h('div', { class: 'err', role: 'alert' }, `תקלה: המבזקים לא נקראו מאז ${fmtDayTime(r.lastOk, TZ)}.`));
    for (const it of r.items.slice(0, 8)) out.push(h('div', { class: 'nav-wx lvx' }, it.link ? ext(it.link, it.title) : it.title, it.pub ? h('div', { class: 'muted small' }, fmtDayTime(it.pub, TZ)) : null));
    out.push(h('p', { class: 'muted small' }, `מקור: רשות הטבע והגנים, נקרא ב-${fmtDayTime(r.lastOk, TZ)}. אתר שאין עליו מבזק אינו בהכרח פתוח: לבירור, מוקד `, hotline(), '. ', ext(RTG_LINK, 'לכל המבזקים')));
  } else {
    const why = r.status === 'blocked' ? 'אתר רשות הטבע והגנים חוסם קריאה אוטומטית' : r.status === 'disallowed' ? 'אתר רשות הטבע והגנים אוסר קריאה אוטומטית' : r.status === 'no-feed' ? 'לא נמצא ערוץ מבזקים לקריאה אוטומטית' : r.status === 'error' ? 'קריאת המבזקים נכשלה' : 'המבזקים עוד לא נקראו';
    out.push(h('div', { class: 'note' }, `${why}, ולכן סגירות אינן מוצגות כאן. זה אינו אומר שהאתרים פתוחים. `, ext(RTG_LINK, 'בדוק את המבזקים באתר'), ' או במוקד ', hotline(), '.'));
  }
  return out;
}

/** כרטיס האזהרות. מציג מיד את העותק השמור, ומנסה לרענן אם יש רשת. */
export function alertsCard(): HTMLElement {
  const box = h('div', {});
  const card = h('div', { class: 'card' }, h('h2', {}, 'אזהרות רשמיות'), box);
  let busy = false;
  const render = (cache: AlertsCache | null, error: string, configured: boolean, loading: boolean) => {
    const refresh = configured ? h('button', { class: 'small', disabled: loading, onclick: () => void load(true) }, loading ? 'מרענן…' : 'רענן אזהרות') : null;
    if (!configured) {
      set(box, h('div', { class: 'note' }, 'שירות האזהרות עוד לא מחובר לאפליקציה, ולכן אזהרות אינן מוצגות כאן. זה אינו אומר שאין אזהרות. החיבור נעשה במסך ההגדרות.'), manualLinks());
    } else if (!cache) {
      set(box, error ? h('div', { class: 'err', role: 'alert' }, `${error} אין מצב שמור להציג, וזה אינו אומר שאין אזהרות.`) : h('p', { class: 'muted' }, 'טוען אזהרות…'), error ? manualLinks() : null, refresh);
    } else {
      set(box, ...body(cache, error, Date.now()), refresh);
    }
  };
  async function load(force: boolean) {
    if (busy) return;
    busy = true;
    const cfg = await getAlertsConfig().catch(() => null);
    let cache = await getAlertsCache().catch(() => null);
    if (!cfg) { busy = false; return render(null, '', false, false); }
    const freshEnough = cache && Date.now() - cache.fetchedAt < 5 * 60000;
    if (!force && freshEnough) { busy = false; return render(cache, '', true, false); }
    render(cache, '', true, true);
    let error = '';
    try {
      if (!navigator.onLine) throw new AlertsError('אין חיבור לרשת.');
      cache = await fetchAlerts(cfg);
    } catch (e) {
      error = e instanceof AlertsError ? e.message : 'קריאת האזהרות נכשלה.';
    }
    busy = false;
    render(cache, error, true, false);
  }
  void load(false);
  return card;
}

/** תזכורת שטחי אש: אין שכבה רשמית שמותר לקרוא אוטומטית, ולכן רק תזכורת וקישור */
export function firingZoneCard(): HTMLElement {
  return h('div', { class: 'card' }, h('h2', {}, 'שטחי אש'),
    h('p', {}, 'האפליקציה אינה בודקת אם המסלול עובר בשטח אש: תנאי השימוש של GovMap אוסרים קריאה אוטומטית של השכבה. כניסה לשטח אש מחייבת תיאום מראש עם צה"ל.'),
    h('p', {}, 'בדוק את המסלול בשכבת "שטחי אש" ב-', ext('https://www.govmap.gov.il/', 'GovMap'), ' או במפת סימון שבילים עדכנית.'));
}

/** כרטיס ההגדרות: כתובת השירות והמפתח נשמרים רק בטלפון, ואינם נכללים בקובץ הגיבוי */
export function alertsSettingsCard(): HTMLElement {
  const url = h('input', { type: 'url', inputmode: 'url', placeholder: 'https://trekweather-alerts.….workers.dev', autocomplete: 'off', autocapitalize: 'off' });
  const key = h('input', { type: 'password', placeholder: 'המפתח שהזנת ב-Cloudflare כ-APP_KEY', autocomplete: 'off', autocapitalize: 'off' });
  const msg = h('div', {});
  const say = (cls: string, text: string) => set(msg, h('div', { class: cls, role: 'status' }, text));
  void getAlertsConfig().then((c) => { if (c) { url.value = c.url; key.value = c.key; } }).catch(() => {});
  const read = () => {
    const u = normalizeUrl(url.value);
    if (!u) { say('err', 'כתובת השירות אינה תקינה. היא צריכה להיראות כך: https://trekweather-alerts.<שם>.workers.dev'); return null; }
    if (key.value.trim().length < 16) { say('err', 'המפתח קצר מדי (לפחות 16 תווים).'); return null; }
    return { url: u, key: key.value.trim() };
  };
  const save = async () => {
    const cfg = read();
    if (!cfg) return;
    await saveAlertsConfig(cfg);
    say('note', 'בודק חיבור…');
    try {
      const c = await fetchAlerts(cfg);
      const v = imsView(c.data, c.data.now);
      say(v.state === 'ok' ? 'ok' : 'note', v.state === 'ok' ? `מחובר. השירות קרא את אזהרות השמ"ט ב-${fmtDayTime(v.asOf!, TZ)}.` : 'מחובר, אבל השירות עוד לא קרא את כל האזהרות. הוא רץ כל 10 דקות; בדוק שוב בעוד רבע שעה.');
    } catch (e) {
      say('err', (e instanceof AlertsError ? e.message : 'הבדיקה נכשלה.') + ' ההגדרות נשמרו.');
    }
  };
  const sendTest = async () => {
    const cfg = read();
    if (!cfg) return;
    say('note', 'שולח…');
    try {
      const ok = await sendTestPush(cfg);
      say(ok ? 'ok' : 'err', ok ? 'נשלח פוש בדיקה. הוא אמור להגיע לאפליקציית ntfy בטלפון תוך שניות.' : 'השירות לא הצליח לשלוח את הפוש ל-ntfy.');
    } catch (e) {
      say('err', e instanceof AlertsError ? e.message : 'השליחה נכשלה.');
    }
  };
  const random = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    return Array.from(bytes, (b) => 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 56]).join('');
  };
  const genBox = h('div', {});
  const generate = () => {
    const field = (name: string, value: string) => h('label', {}, h('span', {}, name), h('input', { type: 'text', readonly: true, value, onfocus: (e: Event) => (e.target as HTMLInputElement).select() }));
    const appKey = random();
    set(genBox, h('p', { class: 'muted small' }, 'שני ערכים אקראיים שנוצרו עכשיו בטלפון ולא נשלחו לשום מקום. העתק כל אחד ל-Cloudflare כ-Secret בשם שמעליו. את NTFY_TOPIC מזינים גם באפליקציית ntfy כשם הנושא. אל תשתף אותם.'),
      field('NTFY_TOPIC', 'tw-' + random()), field('APP_KEY', appKey));
    key.value = appKey;
  };
  const remove = async () => { await saveAlertsConfig(null); url.value = ''; key.value = ''; say('note', 'החיבור הוסר מהטלפון הזה.'); };
  return h('div', { class: 'card', style: 'margin-top:12px' }, h('h2', {}, 'שירות האזהרות'),
    h('p', { class: 'muted' }, 'אזהרות השירות המטאורולוגי ומבזקי רשות הטבע והגנים מגיעים דרך שירות שרץ בחשבון Cloudflare שלך. הכתובת והמפתח נשמרים רק בטלפון הזה ואינם נכללים בקובץ הגיבוי.'),
    h('label', {}, h('span', {}, 'כתובת השירות'), url),
    h('label', {}, h('span', {}, 'מפתח'), key),
    h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'primary grow', onclick: () => void save() }, 'שמור ובדוק חיבור'),
      h('button', { class: 'grow', onclick: () => void sendTest() }, 'שלח פוש בדיקה')),
    h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'small grow', onclick: generate }, 'צור מפתחות אקראיים'),
      h('button', { class: 'small grow', onclick: () => void remove() }, 'הסר חיבור')),
    genBox,
    msg);
}
