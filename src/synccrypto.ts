/** הצפנה לסנכרון: מפתח ראשי אקראי שנשאר במכשירים, וממנו נגזרים אסימון הגישה, מפתח ההצפנה ומפתח המזהים. לוגיקה בלבד. */
type Bytes = Uint8Array<ArrayBuffer>;
const enc = new TextEncoder(), dec = new TextDecoder();

export const b64u = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function unb64u(text: string): Bytes {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
export const newMasterKey = (): string => b64u(crypto.getRandomValues(new Uint8Array(32)));
export const validMasterKey = (k: unknown): k is string => typeof k === 'string' && /^[A-Za-z0-9_-]{43}$/.test(k);

export interface Keys { token: string; enc: CryptoKey; id: CryptoKey }

async function derive(master: CryptoKey, info: string): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) }, master, 256));
}
export async function deriveKeys(masterKey: string): Promise<Keys> {
  if (!validMasterKey(masterKey)) throw new Error('מפתח הסנכרון אינו תקין.');
  const master = await crypto.subtle.importKey('raw', unb64u(masterKey), 'HKDF', false, ['deriveBits']);
  const [a, e, i] = await Promise.all([derive(master, 'tw-sync-auth-v1'), derive(master, 'tw-sync-enc-v1'), derive(master, 'tw-sync-id-v1')]);
  return {
    token: b64u(a),
    enc: await crypto.subtle.importKey('raw', e, 'AES-GCM', false, ['encrypt', 'decrypt']),
    id: await crypto.subtle.importKey('raw', i, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
  };
}

/** המזהה שהשירות רואה: אטום, ואינו מגלה את סוג הפריט או את מזהה הטיול */
export async function remoteId(keys: Keys, itemId: string): Promise<string> {
  return b64u(new Uint8Array(await crypto.subtle.sign('HMAC', keys.id, enc.encode(itemId))).slice(0, 24));
}

/** JSON עם מפתחות ממוינים, כדי שאותו תוכן ייתן אותו תקציר בכל מכשיר. undefined מושמט; NaN הופך ל-null. */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null) ?? 'null';
  if (Array.isArray(v)) return '[' + v.map((x) => stableStringify(x)).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(o[k])).join(',') + '}';
}
export async function contentHash(data: unknown): Promise<string> {
  return b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(stableStringify(data)))).slice(0, 16));
}

async function pipe(bytes: Bytes, stream: CompressionStream | DecompressionStream): Promise<Bytes> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

const VERSION = 1;
/** חבילה מוצפנת: בית גרסה, 12 בתים של IV, ואחריהם AES-GCM על JSON דחוס. המזהה האטום קשור להצפנה, כך שאי אפשר להחליף חבילות זו בזו. */
export async function seal(keys: Keys, itemId: string, data: unknown): Promise<Bytes> {
  const rid = await remoteId(keys, itemId);
  const plain = await pipe(enc.encode(stableStringify({ id: itemId, d: data })), new CompressionStream('gzip'));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(rid) }, keys.enc, plain));
  const out = new Uint8Array(1 + 12 + ct.length);
  out[0] = VERSION; out.set(iv, 1); out.set(ct, 13);
  return out;
}
export async function open(keys: Keys, rid: string, blob: Bytes): Promise<{ id: string; d: unknown }> {
  if (blob.length < 30 || blob[0] !== VERSION) throw new Error('חבילה בגרסה לא מוכרת.');
  let plain: Bytes;
  try {
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(1, 13), additionalData: enc.encode(rid) }, keys.enc, blob.slice(13)));
  } catch {
    throw new Error('הפענוח נכשל: המפתח שונה, או שהחבילה שונתה.');
  }
  const obj = JSON.parse(dec.decode(await pipe(plain, new DecompressionStream('gzip'))));
  if (typeof obj?.id !== 'string' || (await remoteId(keys, obj.id)) !== rid) throw new Error('החבילה אינה תואמת למזהה שלה.');
  return obj;
}

/** קוד צימוד למכשיר נוסף: כתובת השירות והמפתח הראשי. מי שמחזיק בו יכול לקרוא את כל המידע המסונכרן. */
export const pairingCode = (url: string, key: string): string => b64u(enc.encode(JSON.stringify({ u: url, k: key })));
export function parsePairingCode(code: string): { url: string; key: string } | null {
  try {
    const o = JSON.parse(dec.decode(unb64u(code.trim().replace(/^.*#\/pair\//, ''))));
    if (typeof o?.u !== 'string' || !/^https:\/\/[a-z0-9.-]+$/i.test(o.u) || !validMasterKey(o.k)) return null;
    return { url: o.u, key: o.k };
  } catch { return null; }
}
