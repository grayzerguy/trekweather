/** מסך "מפות להורדה": אזורים נוספים (חו"ל) מהקטלוג. מוצג רק כשהתכונה פעילה (regionsBase() אינו null). */
import { h, set } from './dom';
import { mapCache } from './mapcache';
import { downloadStyleAssets, PackError } from './offline';
import { PLACES_FILE } from './places';
import { downloadRegion, regionBytesDone, regionComplete, RegionError, type RegionState } from './region';
import { fetchCatalog, regionDir, regionTotal, toManifest, type CatalogRegion } from './regions';
import { chunkStore, deleteRegion, getRegion, listRegions, putRegion } from './store';
import { fmtBytes } from './tiles';

const date = (iso: string) => new Date(iso).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: 'numeric' });

/** מחזיר את האלמנט ופונקציית ניקוי שעוצרת הורדה פעילה */
export function regionsSection(base: string): { el: HTMLElement; dispose: () => void } {
  const el = h('div', {});
  let catalog: CatalogRegion[] | null = null;
  let catalogErr = '';
  const states = new Map<string, RegionState>();
  const msgs = new Map<string, string>();
  let busy: string | null = null;
  let abort: AbortController | null = null;
  let progress = '';
  let alive = true;

  const render = () => {
    if (!alive) return;
    // אזורים שבטלפון מוצגים גם כשהקטלוג לא נקרא, כדי שאפשר יהיה למחוק אותם בלי רשת
    const ids = new Set<string>([...(catalog ?? []).map((r) => r.id), ...states.keys()]);
    const cards = [...ids].map((id) => {
      const cat = catalog?.find((r) => r.id === id) ?? null;
      const st = states.get(id) ?? null;
      const done = regionComplete(st);
      const partial = !done && regionBytesDone(st) > 0;
      const newer = !!(cat && st && done && cat.builtAt !== st.builtAt);
      const total = cat ? regionTotal(cat) : Object.values(st?.files ?? {}).reduce((a, f) => a + f!.bytes, 0);
      const isBusy = busy === id;
      return h('div', { class: 'card' },
        h('h3', {}, cat?.name ?? st?.name ?? id),
        h('p', {}, done ? `בטלפון · ${fmtBytes(total)} · נבנתה ב-${date(st!.builtAt)}` + (newer ? ` · יש גרסה חדשה מ-${date(cat!.builtAt)}` : '')
          : partial ? `ירדו ${fmtBytes(regionBytesDone(st))} מתוך ${fmtBytes(total)}`
          : cat ? `לא ירדה · ${fmtBytes(total)} · נבנתה ב-${date(cat.builtAt)}` : 'לא ירדה'),
        msgs.get(id) ? h('div', { class: 'note' }, msgs.get(id)!) : null,
        isBusy && progress ? h('p', { class: 'muted small' }, progress) : null,
        h('div', { class: 'row' },
          cat && (!done || newer) ? h('button', { class: 'primary grow', disabled: !!busy, onclick: () => run(cat) }, isBusy ? 'מוריד…' : newer ? 'עדכן מפה' : partial ? 'המשך הורדה' : 'הורד לטלפון') : null,
          isBusy ? h('button', { onclick: () => abort?.abort() }, 'עצור') : null,
          st && !busy ? h('button', { class: 'danger', onclick: () => remove(id, cat?.name ?? st.name) }, 'מחק') : null));
    });
    set(el,
      h('h2', {}, 'מפות נוספות להורדה'),
      h('p', { class: 'muted' }, 'מפת טיולים של מדינה או אזור שלם, לשימוש בלי רשת: שבילים, דרכי עפר, שבילים מסומנים וחיפוש מקומות. תבליט וקווי גובה נשמרים לכל מסלול בנפרד ("הכן לאופליין"). הנתונים מ-OpenStreetMap ואינם מאומתים.'),
      catalogErr ? h('div', { class: 'note' }, catalogErr + ' מוצגות רק מפות שכבר בטלפון.') : null,
      !catalog && !catalogErr ? h('p', { class: 'muted' }, 'טוען את רשימת המפות…') : null,
      catalog && cards.length === 0 ? h('p', {}, 'אין כרגע מפות נוספות להורדה.') : null,
      ...cards);
  };

  const remove = async (id: string, name: string) => {
    if (!confirm(`למחוק את מפת ${name} מהטלפון?`)) return;
    await chunkStore.deletePrefix(id + '/');
    await deleteRegion(id);
    await (await mapCache())?.delete(regionDir(base, id) + PLACES_FILE).catch(() => false);
    states.delete(id);
    msgs.delete(id);
    render();
  };

  const run = async (cat: CatalogRegion) => {
    if (busy) return;
    if (navigator.onLine === false) { msgs.set(cat.id, 'אין רשת כרגע.'); return render(); }
    busy = cat.id;
    progress = '';
    msgs.delete(cat.id);
    abort = new AbortController();
    render();
    const dir = regionDir(base, cat.id);
    try {
      await navigator.storage?.persist?.().catch(() => false);
      const st = await downloadRegion(dir, toManifest(cat), states.get(cat.id) ?? null, {
        store: chunkStore, signal: abort.signal,
        save: async (s) => { states.set(cat.id, s); await putRegion(s); },
        onProgress: (p) => { progress = `${fmtBytes(p.doneBytes)} מתוך ${fmtBytes(p.totalBytes)}`; render(); },
      });
      states.set(cat.id, st);
      let placesFailed = false;
      if (cat.files.places) {
        progress = 'שומר את רשימת המקומות לחיפוש…';
        render();
        try {
          const res = await fetch(dir + cat.files.places.file, { cache: 'no-store', signal: abort.signal });
          if (!res.ok) throw new Error(String(res.status));
          await (await mapCache())?.put(dir + PLACES_FILE, res);
        } catch {
          placesFailed = true;
        }
      }
      const assets = await downloadStyleAssets({ signal: abort.signal });
      msgs.set(cat.id, assets.failed ? `המפה ירדה, אבל ${assets.failed} קובצי גופנים וסמלים לא נשמרו. לחץ שוב כדי להשלים.`
        : placesFailed ? 'המפה ירדה, אבל רשימת המקומות לחיפוש לא נשמרה. החיפוש באזור הזה לא יעבוד עד שתלחץ שוב.'
        : `מפת ${cat.name} בטלפון ומוכנה לשימוש בלי רשת.`);
    } catch (e) {
      const saved = await getRegion(cat.id).catch(() => undefined);
      if (saved) states.set(cat.id, saved);
      msgs.set(cat.id, e instanceof RegionError || e instanceof PackError ? e.message : 'ההורדה נכשלה: ' + (e as Error).message);
    } finally {
      busy = null;
      abort = null;
      progress = '';
      render();
    }
  };

  (async () => {
    for (const st of await listRegions().catch(() => [] as RegionState[])) if (st.region !== 'israel') states.set(st.region, st);
    render();
    try {
      catalog = await fetchCatalog(base);
    } catch (e) {
      catalogErr = e instanceof RegionError ? e.message : 'רשימת המפות להורדה לא נטענה.';
    }
    render();
  })();
  render();
  return { el, dispose: () => { alive = false; abort?.abort(); } };
}
