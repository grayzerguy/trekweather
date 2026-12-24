type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, string | number | boolean | EventListener | null | undefined>;

/** יוצר אלמנט. טקסט נכנס תמיד כ-textContent, לעולם לא כ-HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'value') (el as unknown as HTMLInputElement).value = String(v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** מחליף את תוכן האלמנט; ערכים ריקים מדולגים */
export function set(el: Element, ...children: (Child | Child[])[]) {
  el.replaceChildren(...children.flat().filter((c): c is Node | string | number => c != null && c !== false).map((c) => (c instanceof Node ? c : String(c))));
}

/** מספר עם יחידה, מבודד משינוי כיוון בתוך טקסט עברי */
export const num = (text: string) => h('span', { class: 'num' }, text);

export function fmt(n: number | null | undefined, digits = 0): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const f = Math.pow(10, digits);
  const r = Math.round(n * f) / f;
  return (Object.is(r, -0) ? 0 : r).toFixed(digits);
}

export const km = (m: number) => (m / 1000).toFixed(m < 100000 ? 1 : 0);

export function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(new Error('קריאת הקובץ נכשלה.'));
    r.readAsText(file);
  });
}

export function download(name: string, text: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
