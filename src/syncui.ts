/** כרטיס ההגדרות של הסנכרון בין מכשירים: הגדרה ראשונה, צימוד מכשיר נוסף, מצב וסנכרון ידני. */
import qrcode from 'qrcode-generator';
import { h, set } from './dom';
import { icon } from './icons';
import { normalizeUrl } from './alerts';
import { getKv, putKv } from './store';
import { DriveError, googleClientId, googleToken, prepareGoogle, readRecovery, saveRecovery } from './gdrive';
import { deriveKeys, newMasterKey, pairingCode, parsePairingCode, validMasterKey } from './synccrypto';
import { pingSync, SyncError, type SyncConfig } from './sync';
import { getSyncConfig, saveSyncConfig } from './synclocal';
import { syncBusy, syncNow, syncStatus } from './syncauto';

const APP_URL = 'https://grayzerguy.github.io/trekweather/';
const PENDING = 'sync:pending', PAIR_STASH = 'tw-pair-code';

/** קישור צימוד שנפתח בדפדפן: הקוד נשמר לרגע בזיכרון הלשונית ומוסר מהכתובת, כדי שלא יישאר בהיסטוריה */
export function takePairLink(): boolean {
  const m = /^#\/pair\/([A-Za-z0-9_-]+)$/.exec(location.hash);
  if (!m) return false;
  try { sessionStorage.setItem(PAIR_STASH, m[1]); } catch { /* בלי אחסון: המשתמש ידביק את הקוד */ }
  history.replaceState(null, '', location.pathname + '#/settings');
  return true;
}

function qrSvg(text: string): SVGSVGElement {
  const qr = qrcode(0, 'M');
  qr.addData(text); qr.make();
  const n = qr.getModuleCount(), NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `-2 -2 ${n + 4} ${n + 4}`); svg.setAttribute('class', 'qr'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'קוד QR לצימוד מכשיר');
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  const bg = document.createElementNS(NS, 'rect'); bg.setAttribute('x', '-2'); bg.setAttribute('y', '-2'); bg.setAttribute('width', String(n + 4)); bg.setAttribute('height', String(n + 4)); bg.setAttribute('fill', '#fff');
  const path = document.createElementNS(NS, 'path'); path.setAttribute('d', d); path.setAttribute('fill', '#000');
  svg.append(bg, path);
  return svg;
}
const fmtWhen = (t: number) => new Date(t).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
const readonlyField = (label: string, value: string, multi = false) => h('label', {}, h('span', {}, label),
  multi ? h('textarea', { readonly: true, rows: 4, dir: 'ltr', onfocus: (e: Event) => (e.target as HTMLTextAreaElement).select() }, value)
    : h('input', { type: 'text', readonly: true, dir: 'ltr', value, onfocus: (e: Event) => (e.target as HTMLInputElement).select() }));
async function copy(text: string, btn: HTMLElement) {
  try { await navigator.clipboard.writeText(text); btn.textContent = 'הועתק'; } catch { btn.textContent = 'ההעתקה נכשלה: סמן והעתק ידנית'; }
}

const GD_SAVED = 'sync:gdrive-saved';

export function syncSettingsCard(): HTMLElement {
  const body = h('div', {});
  const msg = h('div', {});
  const say = (cls: string, text: string) => set(msg, h('div', { class: cls, role: cls === 'err' ? 'alert' : 'status' }, text));
  let mode: 'idle' | 'setup' | 'pair' | 'show' = 'idle';
  let cfg: SyncConfig | null = null;
  let pendingKey: string | null = null;
  /** המשתמש לחץ "בטל" במסך ההקמה: לא חוזרים אליו לבד עד שילחץ שוב "הגדרה ראשונה" */
  let cancelled = false;

  async function connect(next: SyncConfig) {
    say('note', 'בודק חיבור…');
    try {
      await pingSync(next);
    } catch (e) {
      return say('err', e instanceof SyncError ? e.message : 'בדיקת החיבור נכשלה.');
    }
    await saveSyncConfig(next);
    await putKv(PENDING, null);
    cfg = next; pendingKey = null; mode = 'idle';
    say('note', 'מחובר. מסנכרן…');
    render();
    const st = await syncNow();
    if (st) say(st.ok ? 'ok' : 'err', st.ok ? `מחובר. ${st.text}` : st.text);
    render();
  }

  // ---- מפתח שחזור ב-Google Drive ----
  let gBusy = false;
  async function withGoogle(work: (token: string) => Promise<void>) {
    if (gBusy) return;
    gBusy = true; say('note', 'ממתין לכניסה עם Google…');
    try { await work(await googleToken()); }
    catch (e) { say('err', e instanceof DriveError ? e.message : 'הפעולה מול Google נכשלה.'); }
    finally { gBusy = false; }
  }
  const saveToGoogle = () => withGoogle(async (token) => {
    await saveRecovery(token, pairingCode(cfg!.url, cfg!.key));
    await putKv(GD_SAVED, Date.now());
    say('ok', 'מפתח השחזור נשמר ב-Google Drive שלך. אחרי התקנה מחדש: "שחזר עם Google".');
    void render();
  });
  const restoreFromGoogle = () => withGoogle(async (token) => {
    const code = await readRecovery(token);
    if (code == null) return say('err', 'בחשבון Google הזה אין מפתח שחזור של TrekWeather. ודא שנכנסת לאותו חשבון שבו שמרת אותו.');
    const p = parsePairingCode(code);
    if (!p) return say('err', 'מפתח השחזור שב-Google Drive אינו תקין.');
    await connect(p);
    if (cfg) await putKv(GD_SAVED, Date.now());
  });
  async function googleRow(connected: boolean): Promise<Node> {
    if (!googleClientId()) return h('p', { class: 'muted small', style: 'margin-top:8px' }, 'שחזור עם Google עוד לא הוגדר באפליקציה.');
    prepareGoogle();
    if (!connected) return h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'grow', onclick: () => void restoreFromGoogle() }, 'שחזר עם Google'));
    const at = await getKv<number>(GD_SAVED).catch(() => undefined);
    return h('div', { style: 'margin-top:8px' },
      h('div', { class: 'row' }, h('button', { class: 'grow', onclick: () => void saveToGoogle() }, at ? 'שמור שוב מפתח שחזור ב-Google' : 'שמור מפתח שחזור ב-Google')),
      h('p', { class: 'muted small' }, at
        ? `מפתח השחזור נשמר ב-Google Drive מהמכשיר הזה ב-${fmtWhen(at)}.`
        : 'בלי מפתח שחזור, מחיקת האפליקציה מכל המכשירים נועלת את הגיבוי. המפתח נשמר בתיקייה נסתרת ב-Drive שלך; האפליקציה אינה רואה קבצים אחרים, והמסלולים עצמם אינם נשמרים ב-Google.'));
  }

  async function setupView(): Promise<(Node | null)[]> {
    if (!pendingKey) {
      const saved = await getKv<string>(PENDING).catch(() => undefined);
      pendingKey = validMasterKey(saved) ? saved : newMasterKey();
      // נשמר מיד: בדרך כלל יוצאים מכאן ל-Cloudflare, והמפתח חייב להישאר אותו מפתח כשחוזרים
      await putKv(PENDING, pendingKey);
    }
    const token = (await deriveKeys(pendingKey)).token;
    const url = h('input', { type: 'url', inputmode: 'url', dir: 'ltr', placeholder: 'https://trekweather-sync.….workers.dev', autocomplete: 'off', autocapitalize: 'off' });
    const copyBtn = h('button', { class: 'small', onclick: () => void copy(token, copyBtn) }, 'העתק');
    return [
      googleClientId() ? h('div', { class: 'note' }, 'כבר הקמת את הסנכרון במכשיר אחר? אין צורך בהקמה מחדש: ', h('b', {}, 'שחזר עם Google'), ' או הזן קוד צימוד.') : null,
      googleClientId() ? await googleRow(false) : null,
      h('div', { class: 'row', style: 'margin:8px 0 12px' }, h('button', { class: 'grow', onclick: () => { cancelled = true; mode = 'pair'; set(msg); void render(); } }, 'יש לי קוד צימוד')),
      h('p', { class: 'muted small' }, 'הקמה ראשונה, רק אם עוד אין שירות סנכרון:'),
      h('ol', { class: 'steps' },
        h('li', {}, 'ב-Cloudflare: צור Worker חדש מה-repo, בשם trekweather-sync ועם Root directory בשם syncworker.'),
        h('li', {}, 'ב-Worker הזה: Settings ← Variables and Secrets ← הוסף Secret בשם SYNC_TOKEN, עם הערך הבא:')),
      readonlyField('SYNC_TOKEN', token), copyBtn,
      h('p', { class: 'muted small' }, 'הערך הזה פותח רק את הגישה לשירות. מפתח ההצפנה עצמו נשאר במכשיר ואינו מוזן ב-Cloudflare.'),
      h('label', {}, h('span', {}, 'כתובת השירות (מופיעה ב-Cloudflare אחרי הפריסה)'), url),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'primary grow', onclick: () => { const u = normalizeUrl(url.value); if (!u) return say('err', 'כתובת לא תקינה. היא צריכה להסתיים ב-workers.dev.'); void connect({ url: u, key: pendingKey! }); } }, 'שמור ובדוק חיבור'),
        h('button', { onclick: () => { cancelled = true; mode = 'idle'; set(msg); render(); } }, 'בטל')),
      h('div', { class: 'row', style: 'margin-top:6px' },
        h('button', { class: 'small', onclick: async () => {
          if (!confirm('ליצור מפתח חדש? הערך של SYNC_TOKEN ישתנה, וצריך יהיה להזין את הערך החדש ב-Cloudflare.')) return;
          pendingKey = newMasterKey(); await putKv(PENDING, pendingKey); say('note', 'נוצר מפתח חדש. העתק את הערך החדש של SYNC_TOKEN ל-Cloudflare.'); void render();
        } }, 'צור מפתח חדש')),
    ];
  }

  function pairView(): Node[] {
    let stash = '';
    try { stash = sessionStorage.getItem(PAIR_STASH) ?? ''; sessionStorage.removeItem(PAIR_STASH); } catch { /* אין אחסון */ }
    const code = h('textarea', { rows: 4, dir: 'ltr', placeholder: 'הדבק כאן את קוד הצימוד מהמכשיר הראשון', autocomplete: 'off', autocapitalize: 'off', spellcheck: false }, stash) as HTMLTextAreaElement;
    return [
      h('p', { class: 'muted small' }, 'במכשיר שכבר מחובר: הגדרות ← סנכרון ← "צמד מכשיר נוסף", ושם מופיע הקוד.'),
      code,
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'primary grow', onclick: () => { const p = parsePairingCode(code.value); if (!p) return say('err', 'קוד הצימוד אינו תקין. העתק אותו שוב במלואו.'); void connect(p); } }, 'חבר מכשיר זה'),
        h('button', { onclick: () => { mode = 'idle'; set(msg); render(); } }, 'בטל')),
    ];
  }

  function showView(): Node[] {
    const code = pairingCode(cfg!.url, cfg!.key);
    const copyBtn = h('button', { class: 'small', onclick: () => void copy(code, copyBtn) }, 'העתק קוד');
    return [
      h('div', { class: 'note' }, 'מי שמחזיק בקוד הזה יכול לקרוא את כל המסלולים המסונכרנים. אל תשלח אותו בצ\'אט או במייל שאחרים רואים, ואל תצלם אותו.'),
      h('p', { class: 'muted small' }, 'במחשב או באנדרואיד: סרוק את הקוד במצלמה. באפליקציה שהותקנה במסך הבית של אייפון: העתק את הקוד והדבק אותו שם תחת "יש לי קוד צימוד".'),
      qrSvg(APP_URL + '#/pair/' + code),
      readonlyField('קוד צימוד', code, true), copyBtn,
      h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'grow', onclick: () => { mode = 'idle'; render(); } }, 'הסתר')),
    ];
  }

  async function render() {
    if (cfg === null) cfg = await getSyncConfig();
    if (!cfg) {
      if (mode === 'idle') {
        let stash = false;
        try { stash = !!sessionStorage.getItem(PAIR_STASH); } catch { /* אין אחסון */ }
        if (stash) mode = 'pair';
        else if (!cancelled && validMasterKey(await getKv<string>(PENDING).catch(() => undefined))) mode = 'setup';
      }
      if (mode === 'setup') return set(body, ...(await setupView()));
      if (mode === 'pair') return set(body, ...pairView());
      return set(body,
        h('div', { class: 'row' },
          h('button', { class: 'grow', onclick: () => { mode = 'setup'; void render(); } }, 'הגדרה ראשונה'),
          h('button', { class: 'grow', onclick: () => { mode = 'pair'; void render(); } }, 'יש לי קוד צימוד')),
        await googleRow(false));
    }
    if (mode === 'show') return set(body, ...showView());
    const st = syncStatus();
    set(body,
      h('p', {}, h('b', {}, 'מחובר. '), st ? `${st.ok ? 'סנכרון אחרון' : 'ניסיון אחרון'}: ${fmtWhen(st.at)}. ${st.text}` : 'עוד לא סונכרן מאז שהאפליקציה נפתחה.'),
      h('div', { class: 'row' },
        h('button', { class: 'primary grow', disabled: syncBusy(), onclick: async () => { say('note', 'מסנכרן…'); const r = await syncNow(); if (r) say(r.ok ? 'ok' : 'err', r.text); else say('note', 'סנכרון אחר כבר רץ.'); void render(); } }, icon('swap', 20), 'סנכרן עכשיו'),
        h('button', { class: 'grow', onclick: () => { mode = 'show'; void render(); } }, 'צמד מכשיר נוסף')),
      await googleRow(true),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'small danger', onclick: async () => {
          if (!confirm('לנתק את המכשיר הזה מהסנכרון? המסלולים שבמכשיר נשארים, וגם העותק המוצפן שבשירות. אם זה המכשיר היחיד שמחובר, שמור קודם את קוד הצימוד: בלעדיו אי אפשר לפענח את מה שבשירות.')) return;
          await saveSyncConfig(null); await putKv('sync:state', null);
          cfg = null; mode = 'idle'; say('note', 'המכשיר נותק מהסנכרון.'); void render();
        } }, 'נתק מכשיר זה')));
  }
  const onStatus = () => { if (body.isConnected) { if (cfg && mode === 'idle') void render(); } else removeEventListener('tw-sync-status', onStatus); };
  addEventListener('tw-sync-status', onStatus);
  void render();
  return h('div', { class: 'card', style: 'margin-top:12px' }, h('h2', {}, 'סנכרון בין מכשירים'),
    h('p', { class: 'muted' }, 'מסלולים, הקלטות, נקודות אישיות והגדרות עוברים בין המכשירים שלך דרך שירות בחשבון ה-Cloudflare שלך. הכול מוצפן במכשיר לפני השליחה, והשירות שומר רק מידע מוצפן. מפות, תחזיות ותמונות אינן מסתנכרנות.'),
    body, msg);
}
