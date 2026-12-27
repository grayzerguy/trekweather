import { h } from './dom';
import type { Derived } from './route';
import { SLOPE_CLASSES } from './terrain';

/** דרגות מאמץ לפי שיפוע השביל (באחוזים). עלייה תלולה וירידה תלולה שתיהן קשות. הספים הם בחירה של האפליקציה, לא תקן. */
export const EFFORT = [
  { id: 'steep-down', label: 'ירידה תלולה', color: '#7b1fa2', test: (g: number) => g < -15 },
  { id: 'down', label: 'ירידה', color: '#1e88e5', test: (g: number) => g < -4 },
  { id: 'flat', label: 'מישור', color: '#2e9d48', test: (g: number) => g <= 4 },
  { id: 'up', label: 'עלייה מתונה', color: '#f2b500', test: (g: number) => g <= 10 },
  { id: 'hard', label: 'עלייה קשה', color: '#ef6c00', test: (g: number) => g <= 18 },
  { id: 'steep', label: 'עלייה תלולה', color: '#c62828', test: (_g: number) => true },
] as const;

export const effortOf = (gradePct: number) => EFFORT.find((e) => e.test(gradePct))!;

export interface EffortSeg { fromM: number; toM: number; grade: number; color: string; id: string }

/**
 * מחלק את המסלול לקטעים לפי שיפוע ממוצע בחלונות של windowM מטרים, ומאחד קטעים סמוכים באותה דרגה.
 * חלון ולא נקודה-לנקודה, כדי שרעש בגבהים לא יצבע את הקו בכל הצבעים.
 */
export function effortSegments(dist: number[], ele: number[], windowM = 150): EffortSeg[] {
  const n = Math.min(dist.length, ele.length);
  const out: EffortSeg[] = [];
  if (n < 2) return out;
  let i = 0;
  while (i < n - 1) {
    let j = i + 1;
    while (j < n - 1 && dist[j] - dist[i] < windowM) j++;
    const run = dist[j] - dist[i];
    const grade = run > 0 && Number.isFinite(ele[i]) && Number.isFinite(ele[j]) ? ((ele[j] - ele[i]) / run) * 100 : 0;
    const e = effortOf(grade);
    const last = out[out.length - 1];
    if (last && last.id === e.id) last.toM = dist[j];
    else out.push({ fromM: dist[i], toM: dist[j], grade, color: e.color, id: e.id });
    i = j;
  }
  return out;
}

/** מקרא צבעי המאמץ, להצגה מתחת לפרופיל */
export function effortLegend(): HTMLElement {
  return h('div', { class: 'effort-legend' }, ...EFFORT.map((e) => h('span', {}, h('i', { style: `background:${e.color}` }), e.label)));
}

export interface ProfileBand {
  fromM: number;
  toM: number;
  color: string;
}

/**
 * מצייר פרופיל גובה על canvas. bands צובע את השטח שמתחת לקו לפי רמת הסיכון.
 * מחזיר פונקציה שממירה מיקום אופקי (פיקסלים) למרחק במסלול.
 */
export function drawProfile(canvas: HTMLCanvasElement, d: Derived, bands: ProfileBand[], cursorM: number | null, hereM: number | null = null): (x: number) => number {
  const css = getComputedStyle(canvas);
  const fg = css.getPropertyValue('--fg') || '#111';
  const muted = css.getPropertyValue('--muted') || '#666';
  const line = css.getPropertyValue('--line') || '#ccc';
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  const g = canvas.getContext('2d')!;
  g.scale(dpr, dpr);
  g.clearRect(0, 0, W, H);
  const padL = 44, padR = 8, padT = 10, padB = 22;
  const iw = W - padL - padR;
  const ih = H - padT - padB;
  const total = d.totalM || 1;
  // הפרופיל מצויר משמאל לימין (תחילת המסלול משמאל), כמקובל בפרופילי גובה
  const X = (m: number) => padL + (m / total) * iw;
  const toDist = (x: number) => Math.max(0, Math.min(total, ((x - padL) / iw) * total));
  g.font = '12px system-ui, sans-serif';
  if (!d.hasEle) {
    g.fillStyle = muted;
    g.textAlign = 'center';
    g.fillText('אין נתוני גובה למסלול', W / 2, H / 2);
    return toDist;
  }
  let lo = d.minEle, hi = d.maxEle;
  if (hi - lo < 50) { const mid = (hi + lo) / 2; lo = mid - 25; hi = mid + 25; }
  const span = hi - lo;
  lo -= span * 0.05; hi += span * 0.08;
  const Y = (e: number) => padT + (1 - (e - lo) / (hi - lo)) * ih;

  g.strokeStyle = line; g.fillStyle = muted; g.lineWidth = 1;
  g.textAlign = 'right'; g.textBaseline = 'middle';
  const stepY = niceStep((hi - lo) / 4);
  for (let e = Math.ceil(lo / stepY) * stepY; e <= hi; e += stepY) {
    g.beginPath(); g.moveTo(padL, Y(e)); g.lineTo(W - padR, Y(e)); g.stroke();
    g.fillText(String(Math.round(e)), padL - 4, Y(e));
  }
  g.textAlign = 'center'; g.textBaseline = 'top';
  const stepX = niceStep(total / 1000 / 5) * 1000;
  for (let m = 0; m <= total; m += stepX) g.fillText(String(Math.round(m / 100) / 10), X(m), H - padB + 4);

  const n = d.dist.length;
  const stride = Math.max(1, Math.floor(n / (iw * 2)));
  const path = (from: number, to: number) => {
    g.beginPath();
    let started = false;
    let lastX = 0;
    for (let i = 0; i < n; i += stride) {
      const m = d.dist[i];
      if (m < from) continue;
      if (m > to) break;
      const x = X(m);
      if (!started) { g.moveTo(x, Y(lo)); started = true; }
      g.lineTo(x, Y(d.ele[i]));
      lastX = x;
    }
    if (started) { g.lineTo(lastX, Y(lo)); g.closePath(); }
    return started;
  };
  if (bands.length === 0) bands = [{ fromM: 0, toM: total, color: line }];
  for (const b of bands) {
    if (path(b.fromM, b.toM)) { g.globalAlpha = 0.55; g.fillStyle = b.color; g.fill(); g.globalAlpha = 1; }
  }
  g.beginPath();
  for (let i = 0; i < n; i += stride) {
    const x = X(d.dist[i]); const y = Y(d.ele[i]);
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.lineTo(X(total), Y(d.ele[n - 1]));
  // קו הגובה: מסגרת כהה דקה, ומעליה צבע לפי המאמץ (שיפוע) בכל קטע
  g.lineJoin = 'round'; g.lineCap = 'round';
  g.strokeStyle = fg; g.lineWidth = 5.5; g.stroke();
  for (const sgm of effortSegments(d.dist, d.ele)) {
    g.beginPath();
    let on = false;
    for (let i = 0; i < n; i += stride) {
      const m = d.dist[i];
      if (m < sgm.fromM) continue;
      if (m > sgm.toM) break;
      if (!on) { g.moveTo(X(m), Y(d.ele[i])); on = true; } else g.lineTo(X(m), Y(d.ele[i]));
    }
    if (on) { g.strokeStyle = sgm.color; g.lineWidth = 3.5; g.stroke(); }
  }

  g.fillStyle = fg;
  for (const p of d.peaks) {
    const x = X(d.dist[p.index]); const y = Y(p.ele);
    g.beginPath(); g.moveTo(x, y - 9); g.lineTo(x - 5, y - 2); g.lineTo(x + 5, y - 2); g.closePath(); g.fill();
  }
  if (cursorM != null) {
    g.strokeStyle = fg; g.lineWidth = 1; g.setLineDash([4, 3]);
    g.beginPath(); g.moveTo(X(cursorM), padT); g.lineTo(X(cursorM), H - padB); g.stroke();
    g.setLineDash([]);
  }
  if (hereM != null && d.totalM > 0) {
    // המיקום הנוכחי מ-GPS: החלק שכבר נעשה מוצלל, ונקודה כחולה על קו הגובה
    const m = Math.max(0, Math.min(d.totalM, hereM));
    const x = X(m);
    g.fillStyle = 'rgba(10,132,255,0.16)';
    g.fillRect(Math.min(X(0), x), padT, Math.abs(x - X(0)), H - padB - padT);
    g.strokeStyle = '#0a84ff'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(x, padT); g.lineTo(x, H - padB); g.stroke();
    if (d.hasEle) {
      const i = Math.max(0, d.dist.findIndex((v) => v >= m));
      g.fillStyle = '#0a84ff'; g.strokeStyle = '#ffffff'; g.lineWidth = 2.5;
      g.beginPath(); g.arc(x, Y(d.ele[i]), 6, 0, Math.PI * 2); g.fill(); g.stroke();
    }
  }
  return toDist;
}

function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

/** מקרא שכבת השיפועים שעל המפה */
export function slopeLegend(): HTMLElement {
  return h('div', { class: 'effort-legend' }, h('span', {}, 'שיפוע המדרון:'), ...SLOPE_CLASSES.map((c) => h('span', {}, h('i', { style: `background:rgb(${c.rgb.join(',')});height:10px` }), h('span', { dir: 'ltr' }, c.label))),
    h('span', {}, 'מחושב מנתוני גובה ברזולוציה של עשרות מטרים: מצוק קטן או מדרגה לא ייראו. אינו הערכת סיכון מפולות.'));
}

/** הסבר לשכבת כיסוי השלג */
/** מקרא לסוגי הדרכים והשבילים במפה */
export function waysLegend(): HTMLElement {
  const sw = (css: string) => h('i', { style: `display:inline-block;width:34px;height:8px;vertical-align:middle;${css}` });
  return h('div', { class: 'effort-legend' },
    h('span', {}, sw('border-top:4px dashed #d32f2f;height:0;background:#fff'), 'שביל מסומן להולכי רגל (קו מקווקו בצבע הסימון)'),
    h('span', {}, sw('border-top:3px dashed #d32f2f;border-bottom:3px dashed #d32f2f;background:#f3e6c8;height:3px'), 'שביל מסומן על דרך עפר לרכב (שני קווים מקווקווים)'),
    h('span', {}, sw('border-top:2px solid #d32f2f;border-bottom:2px solid #d32f2f;background:#fff;height:2px'), 'שביל מסומן על כביש או דרך סלולה (שני קווים דקים ורציפים)'),
    h('span', {}, sw('border-top:3px dotted #111;height:0'), 'שביל הליכה לא מסומן'),
    h('span', {}, sw('border-top:2px solid #4e342e;border-bottom:2px solid #4e342e;background:#ead9b5;height:4px'), 'דרך עפר טובה (רכב רגיל)'),
    h('span', {}, sw('border-top:2px dashed #8a5a3c;border-bottom:2px dashed #8a5a3c;background:#fffaf0;height:3px'), 'דרך עפר לא מדורגת'),
    h('span', {}, sw('border-top:2px dashed #8a5a3c;border-bottom:2px dashed #8a5a3c;background:repeating-linear-gradient(90deg,#c1121f 0 5px,#fffaf0 5px 10px);height:3px'), 'דרך קשה / רכב שטח בלבד'),
    h('span', {}, sw('border-top:2px dashed #5aa2ec;height:0'), 'נחל אכזב'),
    h('span', {}, sw('border-top:2px solid #8d6e63;height:0'), 'מצוק (השיניים לצד הנמוך)'),
    h('span', {}, 'לפי OpenStreetMap, לא מאומת. דרך בלי דירוג מוצגת כדרך עפר רגילה.'));
}

export function snowLegend(): HTMLElement {
  const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10).split('-').reverse().join('.');
  return h('div', { class: 'effort-legend' },
    h('span', {}, h('i', { style: 'background:linear-gradient(90deg,#f0f080,#f0b488,#f08585);height:10px;width:36px' }), `שלג שזוהה מלוויין ב-${day} (מעט ← הרבה)`),
    h('span', {}, 'מקום בלי צבע אינו בהכרח בלי שלג: ענן, לילה או חוסר נתון נראים אותו דבר. רזולוציה של מאות מטרים, נראה רק במבט רחב, ורק עם רשת. מקור: NASA GIBS (VIIRS, NOAA-20).'));
}
