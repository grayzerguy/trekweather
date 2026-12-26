/** ניתוב לאורך שבילים ודרכים: גרף מנתוני OpenStreetMap (Overpass), הצמדת נקודה לשביל הקרוב, ומסלול קצר ביותר. */
import { overpassBusy, overpassPost } from './trails';

const R = 6371008.8;
const RAD = Math.PI / 180;

export function distM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * RAD, dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** מקדם "מחיר" לכל סוג דרך: שבילים מועדפים, כבישים ראשיים יקרים. null = לא להולכי רגל. */
/** major: כולל גם כבישים מהירים וראשיים (trunk, motorway). משמש למדידת מרחק, לא לתכנון מסלול הליכה. */
export function wayCost(tags: Record<string, string>, major = false): number | null {
  const hw = tags.highway;
  if (!hw || tags.area === 'yes') return null;
  if (major && /^(motorway|trunk)(_link)?$/.test(hw)) return 4;
  if (!major && (tags.foot === 'no' || tags.access === 'no' || tags.access === 'private')) return tags.foot === 'yes' || tags.foot === 'designated' ? 1 : null;
  if (major && (tags.access === 'no' || tags.access === 'private')) return null;
  switch (hw) {
    case 'path': case 'footway': case 'track': case 'steps': case 'pedestrian': case 'bridleway': case 'cycleway': return 1;
    case 'living_street': case 'service': case 'residential': case 'unclassified': case 'road': return 1.3;
    case 'tertiary': case 'tertiary_link': return 1.7;
    case 'secondary': case 'secondary_link': return 2.5;
    case 'primary': case 'primary_link': return 4;
    default: return null; // motorway, trunk, construction, proposed ועוד
  }
}

export type Bbox = [number, number, number, number]; // דרום, מערב, צפון, מזרח

interface Edge { to: number; len: number; cost: number }
interface Seg { a: number; b: number }
export interface Snap { lat: number; lon: number; offM: number; a: number; b: number; t: number }
export interface RouteResult { coords: [number, number][]; lengthM: number }

const CELL = 0.002; // כ-200 מ'

export class Graph {
  lat: number[] = [];
  lon: number[] = [];
  private adj: Edge[][] = [];
  private ids = new Map<number, number>();
  private grid = new Map<string, Seg[]>();
  edges = 0;
  constructor(public bbox: Bbox) {}

  private node(id: number, lat: number, lon: number): number {
    let i = this.ids.get(id);
    if (i == null) { i = this.lat.length; this.ids.set(id, i); this.lat.push(lat); this.lon.push(lon); this.adj.push([]); }
    return i;
  }

  addWay(nodeIds: number[], geom: { lat: number; lon: number }[], factor: number): void {
    for (let k = 1; k < nodeIds.length && k < geom.length; k++) {
      const a = this.node(nodeIds[k - 1], geom[k - 1].lat, geom[k - 1].lon);
      const b = this.node(nodeIds[k], geom[k].lat, geom[k].lon);
      if (a === b) continue;
      const len = distM(this.lat[a], this.lon[a], this.lat[b], this.lon[b]);
      this.adj[a].push({ to: b, len, cost: len * factor });
      this.adj[b].push({ to: a, len, cost: len * factor });
      this.edges++;
      // כל מקטע נרשם בכל תאי הרשת שהוא עובר בהם (בקירוב: לאורך הקו בצעדים של חצי תא)
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(this.lat[b] - this.lat[a]), Math.abs(this.lon[b] - this.lon[a])) / (CELL / 2)));
      let last = '';
      for (let s = 0; s <= steps; s++) {
        const la = this.lat[a] + ((this.lat[b] - this.lat[a]) * s) / steps, lo = this.lon[a] + ((this.lon[b] - this.lon[a]) * s) / steps;
        const key = `${Math.floor(la / CELL)}:${Math.floor(lo / CELL)}`;
        if (key === last) continue;
        last = key;
        const cell = this.grid.get(key);
        if (cell) cell.push({ a, b }); else this.grid.set(key, [{ a, b }]);
      }
    }
  }

  contains(lat: number, lon: number, marginDeg = 0): boolean {
    const [s, w, n, e] = this.bbox;
    return lat >= s + marginDeg && lat <= n - marginDeg && lon >= w + marginDeg && lon <= e - marginDeg;
  }

  /** הנקודה הקרובה ביותר על שביל או דרך, עד maxM מטרים */
  snap(lat: number, lon: number, maxM = 150): Snap | null {
    const kx = Math.cos(lat * RAD);
    const reach = Math.ceil(maxM / 111195 / CELL) + 1;
    const cy = Math.floor(lat / CELL), cx = Math.floor(lon / CELL);
    let best: Snap | null = null;
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      for (const s of this.grid.get(`${cy + dy}:${cx + dx}`) ?? []) {
        const ax = (this.lon[s.a] - lon) * kx, ay = this.lat[s.a] - lat, bx = (this.lon[s.b] - lon) * kx, by = this.lat[s.b] - lat;
        const vx = bx - ax, vy = by - ay, L = vx * vx + vy * vy;
        const t = L === 0 ? 0 : Math.min(1, Math.max(0, -(ax * vx + ay * vy) / L));
        const px = ax + vx * t, py = ay + vy * t;
        const off = Math.hypot(px, py) * 111195;
        if (off <= maxM && (!best || off < best.offM)) best = { lat: lat + py, lon: lon + px / kx, offM: off, a: s.a, b: s.b, t };
      }
    }
    return best;
  }

  /** המסלול ה"זול" ביותר בין שתי נקודות מוצמדות (דייקסטרה). null כשאין חיבור. */
  route(from: Snap, to: Snap): RouteResult | null {
    const segLen = (s: Snap) => distM(this.lat[s.a], this.lon[s.a], this.lat[s.b], this.lon[s.b]);
    const factorOf = (s: Snap) => { const e = this.adj[s.a].find((x) => x.to === s.b); return e && e.len > 0 ? e.cost / e.len : 1; };
    // שתי הנקודות על אותו מקטע: קו ישר ביניהן
    if ((from.a === to.a && from.b === to.b) || (from.a === to.b && from.b === to.a)) {
      return { coords: [[from.lon, from.lat], [to.lon, to.lat]], lengthM: distM(from.lat, from.lon, to.lat, to.lon) };
    }
    const n = this.lat.length;
    const cost = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n);
    const heap = new MinHeap();
    const Lf = segLen(from), ff = factorOf(from);
    cost[from.a] = Lf * from.t * ff; heap.push(from.a, cost[from.a]);
    if (Lf * (1 - from.t) * ff < cost[from.b]) { cost[from.b] = Lf * (1 - from.t) * ff; heap.push(from.b, cost[from.b]); }
    const Lt = segLen(to), ft = factorOf(to);
    const tail = (node: number) => (node === to.a ? Lt * to.t * ft : Lt * (1 - to.t) * ft);
    let best = Infinity, bestEnd = -1, settled = 0;
    while (heap.size) {
      const [u, c] = heap.pop();
      if (done[u]) continue;
      done[u] = 1;
      if (c >= best) break;
      if (u === to.a || u === to.b) {
        const total = c + tail(u);
        if (total < best) { best = total; bestEnd = u; }
        if (++settled === 2) break;
      }
      for (const e of this.adj[u]) {
        const nc = c + e.cost;
        if (nc < cost[e.to]) { cost[e.to] = nc; prev[e.to] = u; heap.push(e.to, nc); }
      }
    }
    if (bestEnd < 0) return null;
    const path: number[] = [];
    for (let u = bestEnd; u >= 0; u = prev[u]) path.push(u);
    path.reverse();
    const coords: [number, number][] = [[from.lon, from.lat], ...path.map((i) => [this.lon[i], this.lat[i]] as [number, number]), [to.lon, to.lat]];
    let lengthM = 0;
    for (let i = 1; i < coords.length; i++) lengthM += distM(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]);
    return { coords, lengthM };
  }
}

class MinHeap {
  private k: number[] = [];
  private v: number[] = [];
  get size() { return this.k.length; }
  push(key: number, val: number) {
    let i = this.k.length;
    this.k.push(key); this.v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.v[p] <= this.v[i]) break;
      [this.k[p], this.k[i]] = [this.k[i], this.k[p]]; [this.v[p], this.v[i]] = [this.v[i], this.v[p]];
      i = p;
    }
  }
  pop(): [number, number] {
    const top: [number, number] = [this.k[0], this.v[0]];
    const lk = this.k.pop()!, lv = this.v.pop()!;
    if (this.k.length) {
      this.k[0] = lk; this.v[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < this.k.length && this.v[l] < this.v[m]) m = l;
        if (r < this.k.length && this.v[r] < this.v[m]) m = r;
        if (m === i) break;
        [this.k[m], this.k[i]] = [this.k[i], this.k[m]]; [this.v[m], this.v[i]] = [this.v[i], this.v[m]];
        i = m;
      }
    }
    return top;
  }
}

export class RouterError extends Error {}

export function graphFromOverpass(json: any, bbox: Bbox, major = false): Graph {
  if (!json || !Array.isArray(json.elements)) throw new RouterError('התקבלה מ-Overpass תשובה במבנה לא מוכר.');
  const g = new Graph(bbox);
  for (const el of json.elements) {
    if (el.type !== 'way' || !Array.isArray(el.nodes) || !Array.isArray(el.geometry)) continue;
    const factor = wayCost(el.tags ?? {}, major);
    if (factor != null) g.addWay(el.nodes, el.geometry, factor);
  }
  return g;
}

/** המלבן שסביב הנקודות, עם שוליים. null כשהשטח גדול מדי לבקשה אחת. */
export function routingBbox(points: { lat: number; lon: number }[], marginM = 1500, maxKm2 = 200): Bbox | null {
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
  for (const p of points) { s = Math.min(s, p.lat); n = Math.max(n, p.lat); w = Math.min(w, p.lon); e = Math.max(e, p.lon); }
  const dLat = marginM / 111195, dLon = marginM / (111195 * Math.cos(((s + n) / 2) * RAD));
  const box: Bbox = [s - dLat, w - dLon, n + dLat, e + dLon];
  const km2 = ((box[2] - box[0]) * 111.195) * ((box[3] - box[1]) * 111.195 * Math.cos(((s + n) / 2) * RAD));
  return km2 > maxKm2 ? null : box;
}

/** mode: walk = שבילים ודרכים להולכי רגל; all = גם כבישים ראשיים ומהירים (למדידה); roads = כבישים בלבד, לשטח גדול */
export type GraphMode = 'walk' | 'all' | 'roads';
const HW: Record<GraphMode, string> = {
  walk: 'path|footway|track|steps|pedestrian|bridleway|cycleway|living_street|service|residential|unclassified|road|tertiary|tertiary_link|secondary|secondary_link|primary|primary_link',
  all: 'path|footway|track|steps|pedestrian|bridleway|cycleway|living_street|service|residential|unclassified|road|tertiary|tertiary_link|secondary|secondary_link|primary|primary_link|trunk|trunk_link|motorway|motorway_link',
  roads: 'unclassified|tertiary|tertiary_link|secondary|secondary_link|primary|primary_link|trunk|trunk_link|motorway|motorway_link',
};
export const routingQuery = (b: Bbox, mode: GraphMode = 'walk') => `[out:json][timeout:25];way[highway~"^(${HW[mode]})$"](${b.map((x) => x.toFixed(5)).join(',')});out geom qt;`;

export async function fetchGraph(bbox: Bbox, fetchFn: typeof fetch = fetch, mode: GraphMode = 'walk'): Promise<Graph> {
  let res: Response;
  try {
    res = await overpassPost(routingQuery(bbox, mode), fetchFn);
  } catch {
    throw new RouterError('אין חיבור לשרת Overpass, ולכן אי אפשר להצמיד לשבילים כרגע.');
  }
  if (overpassBusy(res.status)) throw new RouterError('שרת השבילים (Overpass) עמוס או לא עונה כרגע, גם בניסיון שני. זו תקלה זמנית אצלם: לחץ שוב בעוד דקה, או עבור לציור חופשי.');
  if (!res.ok) throw new RouterError(`שרת Overpass החזיר שגיאה (HTTP ${res.status}).`);
  let json: any;
  try { json = await res.json(); } catch { throw new RouterError('התקבלה מ-Overpass תשובה שאינה ניתנת לקריאה.'); }
  if (typeof json?.remark === 'string' && /error|timed out/i.test(json.remark)) throw new RouterError('שרת Overpass לא סיים את השאילתה בזמן. נסה מרחק קצר יותר בין הנקודות.');
  return graphFromOverpass(json, bbox, mode !== 'walk');
}
