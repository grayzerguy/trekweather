/**
 * TrekWeather sync: Cloudflare Worker ששומר חבילות מוצפנות ב-KV ומגיש אותן למכשירים של אותו משתמש.
 * ההצפנה והפענוח נעשים במכשיר בלבד: כאן אין מפתח הצפנה, ואין מיקומים או שמות קריאים. גם מזהי הפריטים אטומים.
 * הגישה מותרת רק עם SYNC_TOKEN, שמוזן בלוח הבקרה כ-Secret ואינו ב-repo.
 */
interface Meta { rev: number; del?: 1; size: number }
interface KVList { keys: { name: string; metadata?: unknown }[]; list_complete: boolean; cursor?: string }
export interface KV {
  getWithMetadata(key: string, type: 'arrayBuffer'): Promise<{ value: ArrayBuffer | null; metadata: unknown }>;
  put(key: string, value: ArrayBuffer | string, opts?: { metadata?: unknown }): Promise<void>;
  list(opts: { prefix?: string; cursor?: string; limit?: number }): Promise<KVList>;
}
export interface Env { VAULT: KV; SYNC_TOKEN?: string; ALLOWED_ORIGIN?: string }

export const MAX_ITEM_BYTES = 4 * 1024 * 1024;
const MAX_PAGES = 20;
const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const PREFIX = 'i:';

function cors(req: Request, env: Env): Record<string, string> {
  const allowed = (env.ALLOWED_ORIGIN ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const origin = req.headers.get('Origin') ?? '';
  return {
    'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0] ?? 'null',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Expose-Headers': 'X-Rev',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

async function sha(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}
/** השוואה בזמן קבוע, על תקצירים, כדי לא להדליף את אורך הסוד או את תחילתו */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([sha(a), sha(b)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}
const meta = (m: unknown): Meta | null => (m && typeof m === 'object' && Number.isFinite((m as Meta).rev) ? (m as Meta) : null);

export async function handle(req: Request, env: Env): Promise<Response> {
  const headers = cors(req, env);
  const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  const url = new URL(req.url);
  if (!url.pathname.startsWith('/v1/')) return json({ error: 'not-found' }, 404);
  if (!env.SYNC_TOKEN || env.SYNC_TOKEN.length < 32) return json({ error: 'not-configured' }, 503);
  const auth = req.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ') || !(await sameSecret(auth.slice(7), env.SYNC_TOKEN))) return json({ error: 'unauthorized' }, 401);

  if (url.pathname === '/v1/ping' && req.method === 'GET') return json({ ok: true });

  if (url.pathname === '/v1/list' && req.method === 'GET') {
    const items: { id: string; rev: number; del: boolean; size: number }[] = [];
    let cursor: string | undefined, complete = false;
    for (let page = 0; page < MAX_PAGES && !complete; page++) {
      const r = await env.VAULT.list({ prefix: PREFIX, cursor });
      for (const k of r.keys) { const m = meta(k.metadata); if (m) items.push({ id: k.name.slice(PREFIX.length), rev: m.rev, del: m.del === 1, size: m.size }); }
      complete = r.list_complete; cursor = r.cursor;
    }
    // רשימה חלקית מדווחת כחלקית, כדי שהמכשיר לא יסיק שפריט חסר נמחק
    return json({ items, complete });
  }

  const m = /^\/v1\/item\/([^/]+)$/.exec(url.pathname);
  if (!m || !ID_RE.test(m[1])) return json({ error: 'not-found' }, 404);
  const key = PREFIX + m[1];

  if (req.method === 'GET') {
    const cur = await env.VAULT.getWithMetadata(key, 'arrayBuffer');
    const cm = meta(cur.metadata);
    if (!cur.value || !cm) return json({ error: 'not-found' }, 404);
    if (cm.del === 1) return json({ error: 'deleted', rev: cm.rev }, 410, { 'X-Rev': String(cm.rev) });
    return new Response(cur.value, { status: 200, headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Rev': String(cm.rev) } });
  }

  if (req.method === 'PUT') {
    const rev = Number(url.searchParams.get('rev'));
    const del = url.searchParams.get('del') === '1';
    if (!Number.isSafeInteger(rev) || rev <= 0) return json({ error: 'bad-rev' }, 400);
    if (Number(req.headers.get('Content-Length') ?? 0) > MAX_ITEM_BYTES) return json({ error: 'too-large', max: MAX_ITEM_BYTES }, 413);
    const body = del ? new ArrayBuffer(0) : await req.arrayBuffer();
    if (body.byteLength > MAX_ITEM_BYTES) return json({ error: 'too-large', max: MAX_ITEM_BYTES }, 413);
    if (!del && body.byteLength < 16) return json({ error: 'empty' }, 400);
    const cur = meta((await env.VAULT.getWithMetadata(key, 'arrayBuffer')).metadata);
    // גרסה חדשה יותר כבר שמורה: לא דורסים אותה. המכשיר ימשוך אותה בסנכרון הבא.
    if (cur && cur.rev > rev) return json({ error: 'conflict', rev: cur.rev, del: cur.del === 1 }, 409);
    const next: Meta = del ? { rev, del: 1, size: 0 } : { rev, size: body.byteLength };
    await env.VAULT.put(key, del ? 'x' : body, { metadata: next });
    return json({ ok: true, rev });
  }
  return json({ error: 'method' }, 405);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try { return await handle(req, env); } catch { return new Response(JSON.stringify({ error: 'internal' }), { status: 500, headers: { ...cors(req, env), 'Content-Type': 'application/json' } }); }
  },
};
