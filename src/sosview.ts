/** כרטיס חירום: קואורדינטות גדולות, העתקה, SMS ומספרי חירום. עובד בלי רשת. */
import { icon } from './icons';
import { h, set } from './dom';
import { coords, emergencyFor, smsHref, sosText, type EmergencyInfo } from './share';
import { routeTimeZone } from './route';
import { AID_CARDS } from './fieldguide';

const LAST_POS = 'tw-lastpos';

export function viewSos(app: HTMLElement): () => void {
  let fix: { lat: number; lon: number; acc: number | null; at: number } | null = null;
  let err = '';
  let status = '';
  let watchId: number | null = null;
  let saved: { lat: number; lon: number } | null = null;
  try {
    const m = /^(-?\d+\.\d+),(-?\d+\.\d+)$/.exec(localStorage.getItem(LAST_POS) ?? '');
    if (m) saved = { lat: +m[1], lon: +m[2] };
  } catch { /* אחסון חסום */ }
  const box = h('div', {});
  const timeOf = (t: number) => new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit' }).format(t);
  const tzOf = (p: { lat: number; lon: number } | null): string | null => { if (!p) return null; try { return routeTimeZone(p.lat, p.lon); } catch { return null; } };

  function numbers(em: EmergencyInfo) {
    return h('div', { class: 'card' }, h('h2', {}, `מספרי חירום: ${em.country}`),
      ...em.numbers.map((x) => h('a', { class: 'btn block sos-num', href: `tel:${x.n}` }, h('b', {}, x.n), ' ', x.label)),
      em.known ? null : h('div', { class: 'note' }, 'המדינה לא זוהתה או שאין לה שורה בטבלה. 112 פועל ברוב הרשתות הסלולריות ומפנה למוקד המקומי, אבל לא בכל מדינה. ברר את המספר המקומי לפני הטיול.'),
      em.country === 'ישראל' ? h('p', {}, 'מוקד רשות הטבע והגנים: ', h('a', { href: 'tel:*3639' }, '*3639'), ' (מידע וסגירות, לא חילוץ).') : null,
      h('p', { class: 'muted small' }, `מקור: ${em.source}. הטבלה הוזנה ידנית ולא אומתה מחדש מול המקור הרשמי בגרסה הזו. בדוק את המספרים לפני טיול בחו"ל.`));
  }

  function aid(em: EmergencyInfo) {
    const il = em.country === 'ישראל';
    return h('div', { class: 'card' }, h('h2', {}, 'עד שמגיעה עזרה'),
      il ? null : h('div', { class: 'note' }, 'הכרטיסים לקוחים ממקורות ישראליים. מחוץ לישראל חייג למספר החירום המקומי שלמעלה.'),
      ...AID_CARDS.map((c) => h('details', {}, h('summary', {}, c.title),
        il ? h('a', { class: 'btn block sos-num', href: `tel:${c.call.n}` }, h('b', {}, c.call.n), ' ', c.call.label) : null,
        ...c.quotes.map((q) => h('blockquote', { class: 'aid-quote' }, q)),
        c.note ? h('p', { class: 'small' }, c.note) : null,
        h('p', { class: 'muted small' }, c.quotes.length ? 'ציטוט מתוך: ' : 'למקור: ', h('a', { href: c.source.url, target: '_blank', rel: 'noopener' }, c.source.name), ...(c.extra ?? []).flatMap((x) => ['; ', h('a', { href: x.url, target: '_blank', rel: 'noopener' }, x.name)]), c.quotes.length ? '.' : ' (דורש רשת).'))),
      h('p', { class: 'muted small' }, 'הציטוטים הם מילה במילה מהמקורות ואינם מחליפים הדרכה של מוקד החירום או קורס עזרה ראשונה.'));
  }

  function render() {
    const p = fix ?? null;
    const em = emergencyFor(tzOf(p ?? saved));
    const text = p ? sosText(p.lat, p.lon, p.acc, timeOf(p.at)) : '';
    set(box,
      h('div', { class: 'card' },
        h('h2', {}, 'המיקום שלי'),
        p ? h('div', {},
          h('div', { class: 'sos-coords', dir: 'ltr' }, h('div', {}, p.lat.toFixed(5)), h('div', {}, p.lon.toFixed(5))),
          h('p', {}, `קו רוחב ואז קו אורך, מעלות עשרוניות (WGS84). דיוק ${p.acc != null ? `±${Math.round(p.acc)} מ'` : 'לא ידוע'}, נכון ל-${timeOf(p.at)}.`),
          p.acc != null && p.acc > 100 ? h('div', { class: 'note' }, 'הדיוק נמוך. צא לשטח פתוח והמתן לעדכון.') : null,
          h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px' },
            h('button', { class: 'primary', onclick: async () => { try { await navigator.clipboard.writeText(coords(p.lat, p.lon)); status = 'הקואורדינטות הועתקו.'; } catch { status = 'ההעתקה נחסמה. הקרא את המספרים בטלפון.'; } render(); } }, 'העתק קואורדינטות'),
            h('a', { class: 'btn', href: smsHref(text) }, 'שלח ב-SMS')),
          h('p', { class: 'muted small' }, 'ה-SMS נפתח באפליקציית ההודעות עם הטקסט מוכן; את הנמען בוחרים שם. SMS דורש קליטה סלולרית.'))
          : h('div', {},
            err ? h('div', { class: 'err', role: 'alert' }, err) : h('p', {}, 'מחפש מיקום… GPS עובד גם בלי רשת, אבל בלי קליטה הוא יכול לקחת דקה או יותר.'),
            saved ? h('div', { class: 'note' }, h('b', {}, 'מיקום אחרון שנשמר בניווט (לא עדכני, בלי שעה): '), h('span', { dir: 'ltr' }, coords(saved.lat, saved.lon))) : null),
        status ? h('div', { class: 'note', role: 'status' }, status) : null),
      numbers(em),
      aid(em),
      h('div', { class: 'card' }, h('h2', {}, 'מה למסור'),
        h('ul', {}, h('li', {}, 'מה קרה וכמה נפגעים.'), h('li', {}, 'הקואורדינטות שלמעלה, או שם המסלול והק"מ.'), h('li', {}, 'כמה אנשים בקבוצה, ומה מצב המים והסוללה.')),
        h('p', { class: 'muted small' }, 'האפליקציה אינה מזעיקה עזרה בעצמה ואינה משדרת את המיקום שלך.')));
  }

  set(app, h('div', { class: 'top' }, h('a', { class: 'btn icon', href: '#/', 'aria-label': 'חזרה למפה' }, icon('back')), h('h1', {}, 'כרטיס חירום')), box);
  render();
  if ('geolocation' in navigator) {
    watchId = navigator.geolocation.watchPosition(
      (g) => { fix = { lat: g.coords.latitude, lon: g.coords.longitude, acc: Number.isFinite(g.coords.accuracy) ? g.coords.accuracy : null, at: g.timestamp || Date.now() }; err = ''; render(); },
      (e) => { if (!fix) { err = e.code === 1 ? 'אין הרשאת מיקום. אשר גישה למיקום בהגדרות הדפדפן.' : 'לא התקבל מיקום. ודא ששירותי המיקום פעילים וצא לשטח פתוח.'; render(); } },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 60000 });
  } else { err = 'הדפדפן הזה אינו תומך במיקום.'; render(); }
  return () => { if (watchId != null) navigator.geolocation.clearWatch(watchId); };
}
