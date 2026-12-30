/**
 * מפתח שחזור ב-Google Drive של המשתמש: כניסה עם Google, וקובץ אחד בתיקיית הנתונים הנסתרת של האפליקציה (appDataFolder).
 * ההרשאה היחידה היא drive.appdata: האפליקציה רואה רק את הקובץ שלה, לא את שאר ה-Drive. שום דבר אינו עובר דרך שרת שלנו.
 * מזהה הלקוח אינו סוד (הוא גלוי בכל אתר שמשתמש בכניסה עם Google), ולכן מותר שיהיה ב-repo.
 */
export const GOOGLE_CLIENT_ID_DEFAULT = '153557991907-k7eat22mimqd018qq2ehbibevrgqdasn.apps.googleusercontent.com';
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const GIS_URL = 'https://accounts.google.com/gsi/client';
const API = 'https://www.googleapis.com';
export const RECOVERY_FILE = 'trekweather-recovery.json';
type Fetch = typeof fetch;

export class DriveError extends Error {}

export function googleClientId(): string {
  let override = '';
  try { override = localStorage.getItem('tw-google-client-id') ?? ''; } catch { /* אין אחסון */ }
  const id = (override || GOOGLE_CLIENT_ID_DEFAULT).trim();
  return /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(id) ? id : '';
}

let gis: Promise<void> | null = null;
function loadGis(): Promise<void> {
  gis ??= new Promise<void>((ok, no) => {
    if ((globalThis as any).google?.accounts?.oauth2) return ok();
    const s = document.createElement('script');
    s.src = GIS_URL; s.async = true;
    s.onload = () => ((globalThis as any).google?.accounts?.oauth2 ? ok() : no(new DriveError('רכיב הכניסה של Google נטען אך אינו זמין.')));
    s.onerror = () => { gis = null; no(new DriveError('רכיב הכניסה של Google לא נטען. בדוק שיש רשת.')); };
    document.head.append(s);
  });
  return gis;
}
/** טוען מראש את רכיב הכניסה, כדי שהלחיצה עצמה תפתח את החלון מיד (דפדפנים חוסמים חלון שנפתח באיחור). */
export const prepareGoogle = (): void => { if (googleClientId()) void loadGis().catch(() => {}); };

/** פותח את חלון הכניסה של Google ומחזיר אסימון גישה קצר מועד. לקרוא רק מתוך לחיצה של המשתמש. האסימון אינו נשמר. */
export async function googleToken(): Promise<string> {
  const id = googleClientId();
  if (!id) throw new DriveError('כניסה עם Google עוד לא הוגדרה באפליקציה.');
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new DriveError('אין רשת.');
  await loadGis();
  return new Promise<string>((ok, no) => {
    const timer = setTimeout(() => no(new DriveError('הכניסה עם Google לא הושלמה. נסה שוב.')), 180000);
    const done = (f: () => void) => { clearTimeout(timer); f(); };
    try {
      const client = (globalThis as any).google.accounts.oauth2.initTokenClient({
        client_id: id, scope: SCOPE,
        callback: (r: any) => done(() => {
          if (typeof r?.access_token === 'string' && r.access_token) ok(r.access_token);
          else no(new DriveError(r?.error === 'access_denied' ? 'הגישה ל-Google Drive לא אושרה.' : 'Google לא החזיר אישור גישה.'));
        }),
        error_callback: (e: any) => done(() => no(new DriveError(
          e?.type === 'popup_failed_to_open' ? 'חלון הכניסה של Google נחסם. אפשר חלונות קופצים לאתר, או נסה מדפדפן רגיל.'
            : e?.type === 'popup_closed' ? 'חלון הכניסה נסגר לפני שהכניסה הושלמה.' : 'הכניסה עם Google נכשלה.'))),
      });
      client.requestAccessToken();
    } catch { done(() => no(new DriveError('הכניסה עם Google נכשלה.'))); }
  });
}

async function call(fetchFn: Fetch, token: string, url: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetchFn(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` } });
  } catch { throw new DriveError('אין חיבור ל-Google Drive.'); }
  if (res.status === 401) throw new DriveError('האישור של Google פג. לחץ שוב כדי להיכנס.');
  if (res.status === 403) throw new DriveError('Google Drive סירב לבקשה (403). ודא ש-Google Drive API מופעל בפרויקט ושאישרת את ההרשאה.');
  if (!res.ok) throw new DriveError(`Google Drive החזיר שגיאה (HTTP ${res.status}).`);
  return res;
}

async function findFile(token: string, fetchFn: Fetch): Promise<string | null> {
  const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name = '${RECOVERY_FILE}' and trashed = false`, fields: 'files(id,modifiedTime)', orderBy: 'modifiedTime desc', pageSize: '10' });
  const j: any = await (await call(fetchFn, token, `${API}/drive/v3/files?${q}`)).json().catch(() => null);
  if (!j || !Array.isArray(j.files)) throw new DriveError('תשובה לא מוכרת מ-Google Drive.');
  const id = j.files[0]?.id;
  return typeof id === 'string' && id ? id : null;
}

/** קורא את קוד השחזור השמור. null = אין קובץ שחזור בחשבון הזה (לא תקלה). */
export async function readRecovery(token: string, fetchFn: Fetch = fetch): Promise<string | null> {
  const id = await findFile(token, fetchFn);
  if (!id) return null;
  const j: any = await (await call(fetchFn, token, `${API}/drive/v3/files/${encodeURIComponent(id)}?alt=media`)).json().catch(() => null);
  if (!j || j.v !== 1 || typeof j.code !== 'string' || !j.code) throw new DriveError('קובץ השחזור ב-Google Drive אינו קריא.');
  return j.code;
}

/** שומר את קוד השחזור: מעדכן את הקובץ הקיים, או יוצר אותו. */
export async function saveRecovery(token: string, code: string, fetchFn: Fetch = fetch, now = Date.now()): Promise<void> {
  const body = JSON.stringify({ v: 1, code, savedAt: now });
  const id = await findFile(token, fetchFn);
  if (id) {
    await call(fetchFn, token, `${API}/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
    return;
  }
  const B = 'tw' + Math.random().toString(36).slice(2);
  const multi = `--${B}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: RECOVERY_FILE, parents: ['appDataFolder'] })}\r\n--${B}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${B}--`;
  await call(fetchFn, token, `${API}/upload/drive/v3/files?uploadType=multipart`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${B}` }, body: multi });
}
