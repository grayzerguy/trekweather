// Service worker: שומר את קובצי האפליקציה עצמה כדי שתיפתח בלי רשת.
// מפות, תחזיות ומסלולים אינם עוברים כאן: הם נשמרים על ידי האפליקציה ב-Cache Storage וב-IndexedDB.
declare const __PRECACHE__: string[];
declare const __BUILD__: string;

const sw = self as any;
const PREFIX = 'tw-app-';
const CACHE = PREFIX + __BUILD__;
// ההתאמה מתעלמת מ-Vary: השרת מחזיר Vary: Origin, והבקשה לסקריפט נשלחת עם Origin שלא היה בבקשת השמירה
const MATCH = { ignoreSearch: true, ignoreVary: true };
const abs = (p: string) => new URL(p, sw.registration.scope).href;

sw.addEventListener('install', (event: any) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(__PRECACHE__.map((p) => new Request(abs(p), { cache: 'reload' })));
      await sw.skipWaiting();
    })(),
  );
});

sw.addEventListener('activate', (event: any) => {
  event.waitUntil(
    (async () => {
      // נשמרות שתי הגרסאות האחרונות: דף פתוח מהגרסה הקודמת עוד עשוי לבקש את הקבצים שלה
      const names = (await caches.keys()).filter((n) => n.startsWith(PREFIX)).sort().reverse();
      await Promise.all(names.filter((n) => n !== CACHE).slice(1).map((n) => caches.delete(n)));
      await sw.clients.claim();
    })(),
  );
});

sw.addEventListener('fetch', (event: any) => {
  const req: Request = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== sw.location.origin || !url.href.startsWith(sw.registration.scope)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      if (req.mode === 'navigate') {
        return (await cache.match(abs('index.html'))) ?? fetch(req);
      }
      const hit = (await cache.match(req, MATCH)) ?? (await caches.match(req, MATCH));
      return hit ?? fetch(req);
    })(),
  );
});
