/** סמלים אחידים בקו (SVG) במקום אימוג'י: אותו עובי קו, אותו גודל, וצבע לפי הטקסט שסביבם. */
const NS = 'http://www.w3.org/2000/svg';

type Shape = [tag: 'path' | 'circle' | 'rect', attrs: Record<string, string | number>];
const p = (d: string, fill = false): Shape => ['path', fill ? { d, fill: 'currentColor', stroke: 'none' } : { d }];
const c = (cx: number, cy: number, r: number, fill = false): Shape => ['circle', fill ? { cx, cy, r, fill: 'currentColor', stroke: 'none' } : { cx, cy, r }];

const ICONS = {
  back: [p('M5 12h14'), p('M13 6l6 6-6 6')],
  menu: [p('M4 7h16'), p('M4 12h16'), p('M4 17h16')],
  settings: [p('M4 7h9'), p('M17 7h3'), c(15, 7, 2), p('M4 17h3'), p('M11 17h9'), c(9, 17, 2)],
  search: [c(11, 11, 6.5), p('M16 16l4.5 4.5')],
  close: [p('M6 6l12 12'), p('M18 6L6 18')],
  weather: [c(8, 8, 3), p('M8 2v1.5'), p('M2 8h1.5'), p('M3.8 3.8l1 1'), p('M12.2 3.8l-1 1'), p('M9 20h8.5a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.5 1.3A3 3 0 0 0 9 20z')],
  ruler: [p('M3 16L16 3l5 5L8 21z'), p('M7.5 11.5l2 2'), p('M10.5 8.5l2 2'), p('M13.5 5.5l2 2')],
  locate: [c(12, 12, 6.5), c(12, 12, 2, true), p('M12 2v3.5'), p('M12 18.5V22'), p('M2 12h3.5'), p('M18.5 12H22')],
  record: [c(12, 12, 7, true)],
  camera: [p('M4 8h3l1.5-2.5h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z'), c(12, 13.5, 3.5)],
  stop: [['rect', { x: 6, y: 6, width: 12, height: 12, rx: 2, fill: 'currentColor', stroke: 'none' }]],
  fit: [p('M4 9V4h5'), p('M20 9V4h-5'), p('M4 15v5h5'), p('M20 15v5h-5')],
  compass: [c(12, 12, 9), p('M15.5 8.5l-2 5-5 2 2-5z')],
  folder: [p('M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z')],
  upload: [p('M12 15V4'), p('M7.5 8.5L12 4l4.5 4.5'), p('M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3')],
  route: [c(6, 18, 2.5), c(18, 6, 2.5), p('M8.5 18H14a3.5 3.5 0 0 0 0-7h-4a3.5 3.5 0 0 1 0-7h5.5')],
  map: [p('M9 4L3 6.5v13.5L9 17.5l6 2.5 6-2.5V4l-6 2.5z'), p('M9 4v13.5'), p('M15 6.5V20')],
  sos: [c(12, 12, 9), c(12, 12, 3.5), p('M5.6 5.6l3.9 3.9'), p('M14.5 14.5l3.9 3.9'), p('M18.4 5.6l-3.9 3.9'), p('M9.5 14.5l-3.9 3.9')],
  star: [p('M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.8z')],
  play: [p('M8 5l11 7-11 7z', true)],
  pause: [['rect', { x: 6, y: 5, width: 4, height: 14, rx: 1, fill: 'currentColor', stroke: 'none' }], ['rect', { x: 14, y: 5, width: 4, height: 14, rx: 1, fill: 'currentColor', stroke: 'none' }]],
  undo: [p('M9 7L4 12l5 5'), p('M4 12h11a5 5 0 0 1 0 10h-2')],
  swap: [p('M4 8h15'), p('M15 4l4 4-4 4'), p('M20 16H5'), p('M9 12l-4 4 4 4')],
  // מזג אוויר
  'wx-sun': [c(12, 12, 4), p('M12 2.5v2.5'), p('M12 19v2.5'), p('M2.5 12H5'), p('M19 12h2.5'), p('M5.3 5.3l1.8 1.8'), p('M16.9 16.9l1.8 1.8'), p('M18.7 5.3l-1.8 1.8'), p('M7.1 16.9l-1.8 1.8')],
  'wx-moon': [p('M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z')],
  'wx-cloud': [p('M7 18h10a4 4 0 0 0 .5-8 6 6 0 0 0-11.3 1.6A3.3 3.3 0 0 0 7 18z')],
  'wx-partly': [c(8, 8, 3), p('M8 2v1.5'), p('M2 8h1.5'), p('M3.8 3.8l1 1'), p('M12.2 3.8l-1 1'), p('M9 20h8.5a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.5 1.3A3 3 0 0 0 9 20z')],
  'wx-partly-night': [p('M10.5 3a4.5 4.5 0 1 0 4.3 6 3.6 3.6 0 0 1-4.3-6z'), p('M9 20h8.5a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.5 1.3A3 3 0 0 0 9 20z')],
  'wx-fog': [p('M4 8h16'), p('M4 12h16'), p('M6 16h12'), p('M9 20h6')],
  'wx-drizzle': [p('M7 15h10a4 4 0 0 0 .5-8 6 6 0 0 0-11.3 1.6A3.3 3.3 0 0 0 7 15z'), p('M9 18.5v1.5'), p('M15 18.5v1.5')],
  'wx-rain': [p('M7 15h10a4 4 0 0 0 .5-8 6 6 0 0 0-11.3 1.6A3.3 3.3 0 0 0 7 15z'), p('M8 18l-1 3'), p('M12 18l-1 3'), p('M16 18l-1 3')],
  'wx-snow': [p('M7 15h10a4 4 0 0 0 .5-8 6 6 0 0 0-11.3 1.6A3.3 3.3 0 0 0 7 15z'), c(8, 19.5, 1, true), c(12, 20.5, 1, true), c(16, 19.5, 1, true)],
  alert: [p('M12 3.5 2.5 20h19z'), p('M12 10v4.5'), p('M12 17.3v.2')],
  'wx-storm': [p('M7 15h10a4 4 0 0 0 .5-8 6 6 0 0 0-11.3 1.6A3.3 3.3 0 0 0 7 15z'), p('M13 16.5l-3 3.5h3l-1.5 3')],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;

/** סמל כאלמנט SVG. דקורטיבי: התיאור לקורא מסך בא מה-aria-label של הכפתור או מהטקסט שלידו. */
export function icon(name: IconName, size = 24): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  const set = (el: Element, attrs: Record<string, string | number>) => { for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v)); };
  set(svg, { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'ic' });
  for (const [tag, attrs] of ICONS[name] as Shape[]) { const el = document.createElementNS(NS, tag); set(el, attrs); svg.append(el); }
  return svg;
}
