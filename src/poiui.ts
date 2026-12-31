/** כרטיס נקודה: נפתח בנגיעה בנקודת עניין או בלחיצה ארוכה על המפה. פרטים, נקודה אישית, ותמונות ותיאור מוויקימדיה. */
import { icon } from './icons';
import { h, set } from './dom';
import { deleteMyPoint, getMyPhoto, newPointId, saveMyPoint, shrinkPhoto, type MyPoint } from './mypoints';
import { KIND_NAMES } from './places';
import { driveLinks } from './share';
import { govmapAerialUrl } from './aerial';
import { fetchArticles, fetchPhotos, WikiError, type WikiArticle, type WikiPhoto } from './wiki';

export interface PoiTarget { name: string; kind?: string; lat: number; lon: number; mine?: MyPoint }
export interface PoiOptions { onChanged: (points: MyPoint[]) => void; onWeather?: (lat: number, lon: number) => void }

const AUTO_KEY = 'tw-wiki-auto';
const autoWiki = () => { try { return localStorage.getItem(AUTO_KEY) === '1'; } catch { return false; } };

let openCard: HTMLElement | null = null;
export function closePoiCard() { openCard?.remove(); openCard = null; }

export function openPoiCard(t: PoiTarget, opt: PoiOptions) {
  closePoiCard();
  let mine = t.mine ?? null;
  let editing = !t.name && !mine;
  let photos: WikiPhoto[] | null = null, articles: WikiArticle[] | null = null, wikiErr = '', wikiBusy = false, radius = 300;
  let myPhotoUrl: string | null = null;
  let msg = '';
  const body = h('div', { class: 'poi-body' });
  const card = h('div', { class: 'poi-card', role: 'dialog', 'aria-label': 'פרטי נקודה' }, body);
  const close = () => { if (myPhotoUrl) URL.revokeObjectURL(myPhotoUrl); if (openCard === card) closePoiCard(); };

  const loadMyPhoto = async () => {
    if (myPhotoUrl) { URL.revokeObjectURL(myPhotoUrl); myPhotoUrl = null; }
    if (mine?.hasPhoto) { const b = await getMyPhoto(mine.id); if (b) myPhotoUrl = URL.createObjectURL(b); }
    render();
  };
  const loadWiki = async () => {
    wikiBusy = true; wikiErr = ''; render();
    try {
      // שתי בקשות בזו אחר זו, כדי לא להעמיס על השרתים
      photos = await fetchPhotos(t.lat, t.lon, radius);
      articles = await fetchArticles(t.lat, t.lon, Math.max(radius, 600));
    } catch (e) {
      wikiErr = e instanceof WikiError ? e.message : 'טעינת התמונות נכשלה.';
    }
    wikiBusy = false; render();
  };
  const savePoint = async (name: string, note: string, file: File | null) => {
    msg = '';
    try {
      const photo = file ? await shrinkPhoto(file) : undefined;
      const p: MyPoint = mine ? { ...mine, name, note } : { id: newPointId(), name, note, lat: t.lat, lon: t.lon, createdAt: Date.now(), hasPhoto: false };
      const list = await saveMyPoint(p, photo);
      mine = list.find((x) => x.id === p.id) ?? p;
      editing = false;
      opt.onChanged(list);
      await loadMyPhoto();
    } catch (e) {
      msg = 'השמירה נכשלה: ' + (e as Error).message; render();
    }
  };

  function editor(): HTMLElement {
    const name = h('input', { type: 'text', maxlength: '80', placeholder: 'שם הנקודה', value: mine?.name ?? t.name ?? '', 'aria-label': 'שם הנקודה' }) as HTMLInputElement;
    const note = h('textarea', { maxlength: '500', rows: '2', placeholder: 'הערה (לא חובה)', 'aria-label': 'הערה' }) as HTMLTextAreaElement;
    note.value = mine?.note ?? '';
    const file = h('input', { type: 'file', accept: 'image/*', 'aria-label': 'תמונה' }) as HTMLInputElement;
    return h('div', { class: 'poi-edit' }, name, note,
      h('label', { class: 'muted small' }, mine?.hasPhoto ? 'החלף תמונה: ' : 'תמונה מהטלפון (לא חובה): ', file),
      h('div', { class: 'row', style: 'gap:8px' },
        h('button', { class: 'primary grow', onclick: () => { const n = name.value.trim(); if (!n) { name.focus(); return; } void savePoint(n, note.value.trim(), file.files?.[0] ?? null); } }, 'שמור נקודה'),
        mine || t.name ? h('button', { onclick: () => { editing = false; render(); } }, 'בטל') : null),
      h('div', { class: 'muted small' }, 'הנקודה והתמונה נשמרות בטלפון הזה בלבד. התמונה מוקטנת, ונתוני המיקום שבקובץ אינם נשמרים.'));
  }

  function wikiSection(): HTMLElement {
    if (!photos && !articles && !wikiBusy && !wikiErr) {
      const always = h('input', { type: 'checkbox' }) as HTMLInputElement;
      return h('div', { class: 'poi-wiki' },
        h('button', { class: 'block', onclick: () => { if (always.checked) { try { localStorage.setItem(AUTO_KEY, '1'); } catch { /* אין אחסון */ } } void loadWiki(); } }, 'הצג תמונות ותיאור מוויקיפדיה'),
        h('label', { class: 'muted small' }, always, ' טען תמיד בפתיחת נקודה'),
        h('div', { class: 'muted small' }, 'קואורדינטות הנקודה נשלחות לוויקיפדיה ולוויקישיתוף.'));
    }
    const art = articles?.[0];
    return h('div', { class: 'poi-wiki' },
      wikiBusy ? h('div', { class: 'muted' }, 'טוען…') : null,
      wikiErr ? h('div', { class: 'err', role: 'alert' }, wikiErr, ' ', h('button', { class: 'small', onclick: () => void loadWiki() }, 'נסה שוב')) : null,
      photos && photos.length ? h('div', { class: 'poi-photos' }, ...photos.map((p) => h('figure', {},
        h('a', { href: p.page, target: '_blank', rel: 'noopener' }, h('img', { src: p.thumb, alt: p.title, loading: 'lazy', referrerpolicy: 'no-referrer' })),
        h('figcaption', {}, `${p.title}${Number.isFinite(p.distM) ? ` · ${Math.round(p.distM / 10) * 10} מ׳ מהנקודה` : ''}`, h('br', {}), `צילום: ${p.author} · ${p.license} · ויקישיתוף`)))) : null,
      photos && !photos.length && !wikiBusy ? h('div', { class: 'muted' }, `לא נמצאו בוויקישיתוף תמונות עד ${radius} מ׳ מהנקודה. `,
        radius < 2000 ? h('button', { class: 'small', onclick: () => { radius = 2000; void loadWiki(); } }, 'חפש עד 2 ק"מ') : null) : null,
      art ? h('div', { class: 'poi-article' }, h('b', {}, art.title), h('span', { class: 'muted small' }, ` · ערך בוויקיפדיה, ${Math.round(art.distM / 10) * 10} מ׳ מהנקודה`),
        art.extract ? h('p', {}, art.extract) : null,
        h('a', { href: art.url, target: '_blank', rel: 'noopener' }, 'המשך בוויקיפדיה'), h('span', { class: 'muted small' }, ' · הטקסט ברישיון CC BY-SA 4.0')) : null,
      articles && !articles.length && !wikiBusy ? h('div', { class: 'muted small' }, 'לא נמצא ערך בוויקיפדיה העברית בקרבת הנקודה.') : null,
      photos || articles ? h('div', { class: 'muted small' }, 'התמונות והערך נבחרו לפי קרבה בלבד, ואינם בהכרח של הנקודה הזו.') : null);
  }

  function render() {
    const title = mine?.name || t.name || 'נקודה במפה';
    const links = driveLinks(t.lat, t.lon);
    const aerial = govmapAerialUrl(t.lat, t.lon, 16);
    set(body,
      h('div', { class: 'poi-head' }, h('h2', {}, title), h('button', { class: 'btn', 'aria-label': 'סגור', onclick: close }, icon('close'))),
      h('div', { class: 'muted small' }, mine ? 'נקודה שלי' : t.kind ? KIND_NAMES[t.kind] ?? POI_KINDS[t.kind] ?? '' : '', ` · ${t.lat.toFixed(5)}, ${t.lon.toFixed(5)}`),
      mine?.note && !editing ? h('p', {}, mine.note) : null,
      myPhotoUrl && !editing ? h('img', { class: 'poi-myphoto', src: myPhotoUrl, alt: 'התמונה שלי של ' + title }) : null,
      msg ? h('div', { class: 'err', role: 'alert' }, msg) : null,
      editing ? editor() : h('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap;margin:8px 0' },
        opt.onWeather ? h('button', { onclick: () => { close(); opt.onWeather!(t.lat, t.lon); } }, icon('weather', 20), 'תחזית כאן') : null,
        h('button', { onclick: () => { editing = true; render(); } }, mine ? 'ערוך' : [icon('star', 20), 'שמור כנקודה שלי']),
        mine ? h('button', { onclick: async () => { if (!confirm(`למחוק את הנקודה "${mine!.name}"?`)) return; opt.onChanged(await deleteMyPoint(mine!.id)); close(); } }, 'מחק') : null),
      !editing ? h('div', { class: 'row poi-drive' }, h('span', { class: 'muted small' }, 'נסיעה לכאן'),
        h('a', { class: 'btn small', href: links.waze, target: '_blank', rel: 'noopener' }, 'Waze'),
        h('a', { class: 'btn small', href: links.google, target: '_blank', rel: 'noopener', 'aria-label': 'Google Maps' }, 'Google'),
        h('a', { class: 'btn small', href: links.apple, target: '_blank', rel: 'noopener', 'aria-label': 'מפות Apple' }, 'Apple')) : null,
      !editing && aerial ? h('div', { class: 'row poi-drive' }, h('a', { class: 'btn small', href: aerial, target: '_blank', rel: 'noopener' }, 'תצלום אוויר ב-GovMap')) : null,
      !editing ? wikiSection() : null);
  }

  openCard = card;
  document.body.append(card);
  render();
  if (mine?.hasPhoto) void loadMyPhoto();
  if (autoWiki() && !editing && navigator.onLine) void loadWiki();
}

/** שמות לסוגי הנקודות שבאריחי המפה (שאינם ברשימת החיפוש) */
const POI_KINDS: Record<string, string> = { waterfall: 'מפל', saddle: 'אוכף', picnic: 'חניון יום', hut: 'בקתה', shelter: 'מחסה', parking: 'חניה', guidepost: 'שלט הכוונה' };
