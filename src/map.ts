import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import mlcontour from 'maplibre-contour';
import type { Trip } from './types';
import type { Derived } from './route';
import type { PointAssessment } from './assess';
import type { Trails } from './trails';
import { indexAtDistance } from './geo';
import { LEVEL_COLORS, MISSING_COLOR, riskSegments } from './segments';
import { cachedFetch, freshJson } from './mapcache';
import { slopeRgba, type Dem } from './terrain';
import { darkPaint, keepsColors } from './darkmap';
import { blurRgba, enhanceCloud } from './smooth';
import { placesGeoJson } from './places';
import { loadAllPlaces } from './searchui';
import { DEM_MAXZOOM, DEM_MINZOOM, DEM_TILES, STYLE_URL } from './offline';
import { extraRegionIds, hasLocalBase, openRegion, REGION_BOUNDS, regionBaseTile, regionTrailTile } from './regionmap';

// ה-worker של MapLibre נארז כקובץ של האפליקציה עצמה, כך שאין טעינת קוד משרת חיצוני
maplibregl.setWorkerUrl(new URL(workerUrl, location.href).href);

/**
 * כל משאבי המפה נטענים דרך הפרוטוקול tw:// שרץ בדף עצמו: קודם ממטמון האופליין, ואחר כך מהרשת.
 * כך המפה עובדת בלי רשת גם בדפדפנים שבהם בקשות מתוך worker אינן עוברות דרך service worker.
 */
const toHttps = (u: string) => 'https://' + u.slice('tw://'.length);
const toTw = (u: string) => 'tw://' + u.slice('https://'.length);
const OFM_TILE = /^tw:\/\/tiles\.openfreemap\.org\/planet\/[^/]+\/(\d+)\/(\d+)\/(\d+)\.pbf$/;
/** שלג מזוהה מלוויין: שכבת VIIRS (NOAA-20) היומית של NASA GIBS. צבע = שלג; שקוף = אין שלג, ענן, לילה או אין נתון. */
const SNOW_TILES = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_NDSI_Snow_Cover/default/{date}/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png';
/** התמונה היומית המלאה האחרונה: אתמול לפי UTC */
export const snowDate = (now = Date.now()) => new Date(now - 86400000).toISOString().slice(0, 10);
let protocolReady = false;
let dem: InstanceType<typeof mlcontour.DemSource> | null = null;

function setupProtocols() {
  if (protocolReady) return;
  protocolReady = true;
  maplibregl.addProtocol('tw', async (params, abort) => {
    // אריח של מפת הבסיס: קודם מהמפה האזורית שירדה לטלפון, אם האריח בתחומה
    const m = OFM_TILE.exec(params.url);
    if (m) {
      const local = await regionBaseTile(+m[1], +m[2], +m[3], abort.signal);
      if (local) return { data: local };
    }
    const res = await cachedFetch(toHttps(params.url), abort.signal);
    if (res.status === 204 || res.status === 404) return { data: new ArrayBuffer(0) };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { data: params.type === 'json' ? await res.json() : await res.arrayBuffer() };
  });
  maplibregl.addProtocol('twhike', async (params, abort) => {
    const m = /^twhike:\/\/(\d+)\/(\d+)\/(\d+)$/.exec(params.url);
    return { data: m ? await regionTrailTile(+m[1], +m[2], +m[3], abort.signal) : new ArrayBuffer(0) };
  });
  // קווי גובה: נבנים בטלפון מאריחי הגובה. רץ בדף עצמו (בלי worker) כדי שהאריחים ייטענו ממטמון האופליין.
  dem = new mlcontour.DemSource({ url: DEM_TILES, encoding: 'terrarium', maxzoom: DEM_MAXZOOM, worker: false, cacheSize: 60, timeoutMs: 15000 });
  dem.manager = new mlcontour.LocalDemManager({
    demUrlPattern: DEM_TILES, cacheSize: 60, encoding: 'terrarium', maxzoom: DEM_MAXZOOM, timeoutMs: 15000,
    getTile: async (url, abort) => {
      const res = await cachedFetch(url, abort.signal);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { data: await res.blob() };
    },
  });
  // הצללת שיפועים: מחשבים את השיפוע מאריח הגובה ומחזירים תמונת PNG שקופה עם צבע במדרונות התלולים
  maplibregl.addProtocol('twslope', async (params, abort) => {
    const m = /^twslope:\/\/(\d+)\/(\d+)\/(\d+)$/.exec(params.url);
    if (!m) throw new Error('bad slope url');
    const t = await dem!.manager.fetchAndParseTile(+m[1], +m[2], +m[3], abort);
    const c = document.createElement('canvas');
    c.width = t.width; c.height = t.height;
    c.getContext('2d')!.putImageData(new ImageData(slopeRgba(t, +m[1], +m[3]) as any, t.width, t.height), 0, 0);
    const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('png'))), 'image/png'));
    return { data: await blob.arrayBuffer() };
  });
  // רדאר מוחלק: מורידים את האריח, מטשטשים מעט ומחזירים PNG. בכל תקלה מוחזר האריח המקורי.
  const smoothTile = (cloud: boolean) => async (params: { url: string }, abort: AbortController) => {
    const res = await fetch(params.url.replace(/^tw(smooth|cloud):\/\//, ''), { signal: abort.signal });
    if (!res.ok) throw new Error(`radar tile ${res.status}`);
    const raw = await res.arrayBuffer();
    try {
      const bmp = await createImageBitmap(new Blob([raw], { type: 'image/png' }));
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(bmp, 0, 0);
      const img = g.getImageData(0, 0, c.width, c.height);
      // אריח ריק לגמרי: אין מה לטשטש
      let any = false;
      for (let i = 3; i < img.data.length; i += 4) if (img.data[i]) { any = true; break; }
      if (!any) return { data: raw };
      if (cloud) enhanceCloud(img.data);
      g.putImageData(new ImageData(blurRgba(img.data, c.width, c.height) as any, c.width, c.height), 0, 0);
      const blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('png'))), 'image/png'));
      return { data: await blob.arrayBuffer() };
    } catch {
      return { data: raw };
    }
  };
  maplibregl.addProtocol('twsmooth', smoothTile(false));
  // תמונת לוויין: מובהרת ואז מוחלקת
  maplibregl.addProtocol('twcloud', smoothTile(true));
  maplibregl.addProtocol(dem.sharedDemProtocolId, dem.sharedDemProtocolV4);
  maplibregl.addProtocol(dem.contourProtocolId, dem.contourProtocolV4);
}

export interface Layers {
  hillshade: boolean;
  contours: boolean;
  trails: boolean;
  /** הצללת שיפועים תלולים (מעל 27°), מחושבת בטלפון מנתוני הגובה */
  slope?: boolean;
  /** כיסוי שלג מלוויין (NASA GIBS, VIIRS), תמונת אתמול. מקוון בלבד. */
  snow?: boolean;
}

export interface Position {
  lat: number;
  lon: number;
  accuracyM: number;
  /** הנקודה הקרובה על המסלול */
  onRoute?: { lat: number; lon: number } | null;
}

/** שכבת רדאר או עננים: רשימת תמונות, איזו מוצגת, והאם לטעון את כולן מראש להנפשה */
export interface RadarView { frames: string[]; index: number; preload: boolean; maxzoom: number; coverage: string | null; opacity: number;
  /** מכפיל האטימות בזום קרוב (מזום 12.5 ומעלה), כדי שהשכבה לא תסתיר את המסלול בזמן ניווט. 0 = נעלמת, 1 = ללא שינוי. */
  nearFade?: number;
  /** תמונת לוויין: מובהרת במכשיר, כי במקור היא אפורה ושקופה */
  cloud?: boolean;
  /** אריחי גשם מהרדאר שמצוירים מעל תמונת הלוויין, או null */
  overlay?: string | null; overlayMaxzoom?: number }

/** על מה עובר שביל מסומן, לפי התכונה on שבאריחי השבילים: דרך עפר לרכב (track), כביש או דרך סלולה (road), או שביל הליכה */
const ON_TRACK: any = ['==', ['get', 'on'], 'track'];
const ON_ROAD: any = ['==', ['get', 'on'], 'road'];
const ON_VEHICLE: any = ['in', ['coalesce', ['get', 'on'], 'path'], ['literal', ['track', 'road']]];

export interface RouteMap {
  setRisk(points: PointAssessment[] | null): void;
  setCursor(distM: number | null): void;
  setLayers(layers: Layers): void;
  /** מפה כהה: מפת הבסיס מתהפכת, שכבות המידע (רדאר, שלג, שיפועים, המסלול) נשארות בצבעיהן */
  setDark(on: boolean): void;
  /** עובי קו המסלול, כמכפיל של ברירת המחדל */
  setRouteWidth(scale: number): void;
  setTrails(trails: Trails | null): void;
  setPosition(pos: Position | null, follow?: boolean): void;
  /** חץ כיוון על נקודת המיקום, במעלות מהצפון. null מסתיר אותו. */
  setHeading(deg: number | null): void;
  /** סיבוב המפה: 0 = צפון למעלה */
  setBearing(deg: number): void;
  /** המסלול שהוקלט בהליכה */
  setTrack(lat: number[], lon: number[]): void;
  /** מרכז התצוגה הנוכחית: [lat, lon] */
  center(): [number, number];
  /** רמת הזום הנוכחית של המפה */
  zoom(): number;
  /** גבולות התצוגה: [מערב, דרום, מזרח, צפון] */
  bounds(): [number, number, number, number];
  /** סמלי ברק בנקודות שבהן נחזית סופת רעמים. רשימה ריקה מסירה אותם. */
  setThunder(pts: { lat: number; lon: number; label: string }[]): void;
  /** שכבת רדאר גשם. null מסיר אותה. */
  setRadar(r: RadarView | null): void;
  /** תווית קטנה על המפה שמראה שהרדאר דולק ומאיזו שעה התמונה. null מסיר אותה. */
  setRadarLabel(text: string | null, warn?: boolean): void;
  /** טיוטת מסלול בתכנון: הקו ונקודות העיגון, [lon, lat] */
  setDraft(line: [number, number][], anchors: [number, number][]): void;
  /** שטחים שמסומנים כצבאיים ב-OpenStreetMap, מתוך אריחי המפה שנטענו כרגע בלבד */
  militaryAreas(): import('./areas').AreaFeature[];
  /** נקרא פעם אחת כשהמפה סיימה לטעון ולצייר */
  whenIdle(cb: () => void): void;
  /** מוסיף אלמנט שצף מעל המפה, בתוך המסגרת שלה. מגע בו אינו מזיז את המפה. */
  mountOverlay(el: HTMLElement): void;
  /** נקרא בלחיצה על המפה (לא בגרירה) */
  onClick(cb: (lat: number, lon: number) => void): void;
  /** מסמן מקום שנבחר בחיפוש ומתמקד בו; null מסיר את הסימון */
  showPlace(p: { lat: number; lon: number; name: string } | null): void;
  /** נגיעה בנקודת עניין. אם הפונקציה מחזירה true, הנגיעה לא עוברת ל-onClick. */
  onPoi(cb: (p: { name: string; kind: string; lat: number; lon: number; mineId?: string }) => boolean): void;
  /** לחיצה ארוכה על המפה */
  onLongPress(cb: (lat: number, lon: number) => void): void;
  /** נקודות אישיות של המשתמש */
  setMyPoints(points: { id: string; name: string; lat: number; lon: number }[]): void;
  /** נקרא כשהמשתמש מזיז את המפה בעצמו */
  onUserMove(cb: () => void): void;
  /** נקרא כשסיבוב המפה משתנה, עם הכיוון שבראש המסך במעלות */
  onRotate(cb: (bearing: number) => void): void;
  fitRoute(): void;
  /** תצוגת תלת־ממד: השטח מוגבה לפי נתוני הגובה והמפה מוטה. מחזיר false כשאין נתוני גובה במפה. */
  set3d(on: boolean): boolean;
  /** טיסה לאורך קו (בתלת־ממד). onProgress מקבל את המרחק שעברנו במטרים; done נקרא בסיום. מחזיר פונקציה לעצירה. */
  flyAlong(lat: number[], lon: number[], durationMs: number, onProgress: (alongM: number) => void, done: () => void): () => void;
  /** הקנבס של המפה, ורישום לפונקציה שנקראת מיד אחרי כל ציור שלו (להקלטת סרטון). מחזיר ביטול רישום. */
  canvas(): HTMLCanvasElement;
  onRender(cb: () => void): () => void;
  resize(): void;
  destroy(): void;
}

const HE_NAME = ['coalesce', ['get', 'name:he'], ['get', 'name:nonlatin'], ['get', 'name']];

/** בונה את סגנון המפה: הסגנון של OpenFreeMap, עם כתובות דרך tw://, שמות בעברית, תבליט וקווי גובה */
async function buildStyle(): Promise<{ style: any; fromCache: boolean }> {
  const { json: style, fromCache } = await freshJson(STYLE_URL);
  for (const src of Object.values<any>(style.sources ?? {})) {
    if (src.type === 'vector' && typeof src.url === 'string') {
      const tj = (await freshJson(src.url)).json;
      delete src.url;
      src.tiles = (tj.tiles as string[]).map(toTw);
      src.minzoom = tj.minzoom ?? 0;
      src.maxzoom = tj.maxzoom ?? 14;
      src.attribution = tj.attribution;
      if (tj.bounds) src.bounds = tj.bounds;
    } else if (Array.isArray(src.tiles)) {
      src.tiles = src.tiles.map((t: string) => (t.startsWith('https://') ? toTw(t) : t));
    }
  }
  if (typeof style.glyphs === 'string') style.glyphs = toTw(style.glyphs);
  if (typeof style.sprite === 'string') style.sprite = toTw(style.sprite);
  for (const layer of style.layers ?? []) {
    // שמות בעברית כשקיימים בנתוני OpenStreetMap
    if (layer.type === 'symbol' && layer.layout?.['text-field'] && layer.id !== 'highway-shield' && !String(layer.id).startsWith('highway-shield')) {
      layer.layout['text-field'] = HE_NAME;
    }
  }
  style.sources.dem = {
    type: 'raster-dem', tiles: [dem!.sharedDemProtocolUrl], tileSize: 512, encoding: 'terrarium', minzoom: DEM_MINZOOM, maxzoom: DEM_MAXZOOM,
    attribution: '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">© Mapterhorn</a>',
  };
  style.sources.snow = { type: 'raster', tiles: [SNOW_TILES.replace('{date}', snowDate())], tileSize: 256, minzoom: 3, maxzoom: 8,
    attribution: '<a href="https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api" target="_blank" rel="noopener">NASA GIBS</a>' };
  style.sources.slope = { type: 'raster', tiles: ['twslope://{z}/{x}/{y}'], tileSize: 512, minzoom: Math.max(DEM_MINZOOM, 10), maxzoom: Math.min(DEM_MAXZOOM, 13) };
  style.sources.contours = {
    type: 'vector', minzoom: 11, maxzoom: 14,
    // קווי גובה צפופים כמו במפת סימון שבילים: כל 10 מ' בזום קרוב, עם קו מודגש כל 50 מ'
    tiles: [dem!.contourProtocolUrl({ thresholds: { 11: [100, 500], 12: [50, 250], 13: [20, 100], 14: [10, 50] }, overzoom: 1, elevationKey: 'ele', levelKey: 'level', contourLayer: 'contours' })],
  };
  const terrain = [
    { id: 'tw-hillshade', type: 'hillshade', source: 'dem', minzoom: DEM_MINZOOM,
      paint: { 'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 8, 0.4, 12, 0.46, 15, 0.5], 'hillshade-shadow-color': '#6b6455', 'hillshade-highlight-color': '#fffef5', 'hillshade-accent-color': '#7a705c' } },
    { id: 'tw-snow', type: 'raster', source: 'snow', layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.6, 'raster-resampling': 'nearest' } },
    { id: 'tw-slope', type: 'raster', source: 'slope', minzoom: 10, layout: { visibility: 'none' }, paint: { 'raster-opacity': 0.5, 'raster-fade-duration': 0 } },
    { id: 'tw-contour', type: 'line', source: 'contours', 'source-layer': 'contours', minzoom: 11,
      paint: { 'line-color': '#9a6b3a', 'line-opacity': ['match', ['get', 'level'], 1, 0.9, 0.7], 'line-width': ['match', ['get', 'level'], 1, 1.5, 0.75] } },
    { id: 'tw-contour-label', type: 'symbol', source: 'contours', 'source-layer': 'contours', minzoom: 13, filter: ['>', ['get', 'level'], 0],
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 320, 'text-size': 12.5, 'text-field': ['number-format', ['get', 'ele'], {}], 'text-font': ['Noto Sans Bold'] },
      paint: { 'text-color': '#7a4f24', 'text-halo-color': 'rgba(255,251,230,0.95)', 'text-halo-width': 1.6 } },
  ];
  const layers: any[] = style.layers ?? [];
  // התבליט וקווי הגובה מעל כל מילויי השטח (חול, יער, שמורות) ומתחת לדרכים.
  // מילוי החול בסגנון המקורי אטום, ובמדבר הוא כיסה את התבליט כולו; כאן הוא שקוף למחצה.
  const sand = layers.find((l) => l.id === 'landcover_sand');
  if (sand) sand.paint = { ...sand.paint, 'fill-color': 'rgba(250, 240, 190, 0.5)' };
  // רקע צהבהב בהיר כמו במפה טופוגרפית, כדי שהצל וקווי הגובה ייראו עליו בבירור
  const bg = layers.find((l) => l.id === 'background');
  if (bg) bg.paint = { ...bg.paint, 'background-color': '#f7f1d4' };
  for (const id of ['landcover_wood', 'landcover_grass', 'park']) {
    const l = layers.find((x) => x.id === id);
    if (l) l.paint = { ...l.paint, 'fill-opacity': id === 'park' ? 0.35 : 0.28 };
  }
  const firstRoad = layers.findIndex((l) => l['source-layer'] === 'transportation' || l['source-layer'] === 'aeroway');
  const firstLine = firstRoad >= 0 ? firstRoad : layers.findIndex((l) => l.type === 'line');
  layers.splice(firstLine < 0 ? layers.length : firstLine, 0, ...terrain);

  // מראה של מפת טיולים: שבילי הליכה ודרכי עפר בולטים (בסגנון המקורי הם לבנים וכמעט לא נראים)
  const isPath = ['match', ['get', 'class'], ['path', 'pedestrian'], true, false];
  const isTrack = ['==', ['get', 'class'], 'track'];
  const noTunnel = ['!=', ['get', 'brunnel'], 'tunnel'];
  const hikeBase = [
    // דרך עפר לרכב: שני קווים חומים מקווקווים מקבילים (מתאר מקווקו ומילוי בהיר). שביל הליכה: נקודות שחורות.
    { id: 'tw-track', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation', minzoom: 11, filter: ['all', isTrack, noTunnel],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': '#8a5a3c', 'line-dasharray': [4, 1.2], 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.7, 13, 1.6, 14, 4.2, 18, 10] } },
    { id: 'tw-track-fill', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation', minzoom: 13.5, filter: ['all', isTrack, noTunnel],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': '#fffaf0', 'line-width': ['interpolate', ['linear'], ['zoom'], 13.5, 0.4, 14, 1.8, 18, 5.5] } },
    { id: 'tw-path', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation', minzoom: 12, filter: ['all', isPath, noTunnel],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#111111', 'line-dasharray': [0.01, 2], 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.9, 14, 2, 18, 4] } },
  ];
  for (const l of layers) {
    if (l.id === 'waterway_river' || l.id === 'waterway_other') {
      const base = l.filter;
      l.filter = ['all', base, ['!=', ['get', 'intermittent'], 1]];
      l.paint = { 'line-color': '#3f8fe0', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 14, 2.2, 18, 5] };
      l.minzoom = 9;
    }
    if (l.id === 'waterway_line_label') {
      l.minzoom = 12;
      l.layout = { ...l.layout, 'text-size': 13, 'symbol-spacing': 300, 'text-letter-spacing': 0.15 };
      l.paint = { 'text-color': '#1a5fc4', 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.6 };
    }
  }
  const riverIdx = layers.findIndex((l) => l.id === 'waterway_other');
  if (riverIdx >= 0) layers.splice(riverIdx + 1, 0, { id: 'tw-wadi', type: 'line', source: 'openmaptiles', 'source-layer': 'waterway', minzoom: 11,
    filter: ['all', ['==', ['get', 'intermittent'], 1], ['!=', ['get', 'brunnel'], 'tunnel']], layout: { 'line-join': 'round' },
    paint: { 'line-color': '#5aa2ec', 'line-dasharray': [5, 3], 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.8, 14, 2, 18, 4.5] } });
  const pathIdx = layers.findIndex((l) => l.id === 'road_path_pedestrian');
  layers.splice(pathIdx < 0 ? layers.length : pathIdx + 1, 0, ...hikeBase);
  const pathName = layers.find((l) => l.id === 'highway-name-path');
  if (pathName) {
    pathName.minzoom = 14;
    pathName.paint = { 'text-color': '#4a2f18', 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.4 };
  }

  // שבילים מסומנים ונקודות עניין מהמפה האזורית (mapbuild/TrekTrails.java)
  style.sources.hike = {
    type: 'vector', tiles: ['twhike://{z}/{x}/{y}'], minzoom: 7, maxzoom: 14, ...(extraRegionIds().length ? {} : { bounds: REGION_BOUNDS }),
  };
  const poiColor = ['match', ['get', 'kind'], ['spring', 'water', 'waterfall'], '#0b6fd6', ['peak', 'saddle'], '#6b4423', ['camp', 'picnic', 'hut', 'shelter'], '#1b7f3b', 'viewpoint', '#b3261e', 'parking', '#1e63d0', '#555555'];
  const isMil = ['==', ['get', 'kind'], 'military'];
  const areaColor = ['case', isMil, '#d9480f', '#2e7d32'];
  const hike = [
    // שמורות טבע ושטחים צבאיים כפי שהם ממופים ב-OpenStreetMap. אינם שכבה רשמית של שטחי אש.
    { id: 'hike-area', type: 'fill', source: 'hike', 'source-layer': 'area', paint: { 'fill-color': areaColor, 'fill-opacity': ['case', isMil, 0.07, 0.07] } },
    { id: 'hike-area-line', type: 'line', source: 'hike', 'source-layer': 'area', minzoom: 10,
      paint: { 'line-color': areaColor, 'line-opacity': 0.75, 'line-width': 1.4, 'line-dasharray': [4, 2] } },
    // דרכי עפר ושבילים לא מסומנים בזום 11 עד 13 (מזום 14 הם מגיעים ממפת הבסיס)
    { id: 'hike-way-track', type: 'line', source: 'hike', 'source-layer': 'way', maxzoom: 14, filter: ['==', ['get', 'kind'], 'track'],
      layout: { 'line-join': 'round' }, paint: { 'line-color': '#8a5a3c', 'line-dasharray': [4, 1.2], 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.5, 13, 1.1] } },
    { id: 'hike-way-path', type: 'line', source: 'hike', 'source-layer': 'way', maxzoom: 14, filter: ['==', ['get', 'kind'], 'path'],
      layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#111111', 'line-dasharray': [0.01, 2], 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.9, 13, 1.4] } },
    // דרך קשה או לרכב שטח בלבד (tracktype grade4/5, 4wd_only, או משטח גרוע): קו אדום מקווקו במרכז הדרך. קיים רק במפה שנבנתה אחרי 28.12.2026.
    // דרך עפר טובה לרכב רגיל: שני קווים רציפים ורחבים יותר (דרך לא מדורגת נשארת מקווקוות)
    { id: 'hike-way-good', type: 'line', source: 'hike', 'source-layer': 'way', minzoom: 12, filter: ['==', ['get', 'good'], 1], layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': '#4e342e', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.6, 13, 2.4, 14, 5.4, 18, 12] } },
    { id: 'hike-way-good-fill', type: 'line', source: 'hike', 'source-layer': 'way', minzoom: 12, filter: ['==', ['get', 'good'], 1], layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': '#ead9b5', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.5, 13, 0.9, 14, 2.8, 18, 7.5] } },
    { id: 'hike-way-4x4', type: 'line', source: 'hike', 'source-layer': 'way', minzoom: 12, filter: ['==', ['get', 'rough'], 1],
      layout: { 'line-join': 'round' }, paint: { 'line-color': '#c1121f', 'line-dasharray': [2, 2], 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 14, 1.4, 18, 3] } },
    // מצוקים (natural=cliff): קו חום עם שיניים לצד הנמוך. קיים רק במפה שנבנתה אחרי 28.12.2026.
    { id: 'hike-cliff', type: 'line', source: 'hike', 'source-layer': 'cliff', minzoom: 12, layout: { 'line-join': 'round' },
      paint: { 'line-color': '#8d6e63', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 15, 1.8] } },
    { id: 'hike-cliff-ticks', type: 'symbol', source: 'hike', 'source-layer': 'cliff', minzoom: 13,
      layout: { 'symbol-placement': 'line', 'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 13, 9, 16, 16], 'text-field': '|', 'text-size': ['interpolate', ['linear'], ['zoom'], 13, 9, 16, 14], 'text-font': ['Noto Sans Bold'],
        'text-offset': [0, 0.55], 'text-keep-upright': false, 'text-allow-overlap': true, 'text-ignore-placement': true, 'text-padding': 0, 'text-rotate': 0 },
      paint: { 'text-color': '#8d6e63' } },
    // שביל מסומן על שביל הליכה: קו מקווקו בצבע הסימון על רצועה בהירה.
    // שביל מסומן שעובר על דרך לרכב: שני קווים מקבילים בצבע הסימון (כמו דרך עפר, אבל בצבע).
    // 'on' קיים רק במפה שנבנתה אחרי 28.12.2026; בלעדיו הכול מצויר כשביל הליכה.
    { id: 'hike-trail-edge', type: 'line', source: 'hike', 'source-layer': 'trail', minzoom: 12, filter: ['!', ON_VEHICLE], layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': '#b98a4a', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 3.6, 14, 5.6, 17, 9] } },
    { id: 'hike-trail-case', type: 'line', source: 'hike', 'source-layer': 'trail', filter: ['!', ON_VEHICLE], layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2.2, 12, 2.8, 14, 4.4, 17, 7.4] } },
    { id: 'hike-trail', type: 'line', source: 'hike', 'source-layer': 'trail', filter: ['!', ON_VEHICLE], layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-dasharray': [2.2, 1.1], 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.6, 12, 2.2, 14, 3.2, 17, 5.4] } },
    // על דרך עפר לרכב: שני קווים מקווקווים בצבע הסימון (מקווקו = לא סלול)
    { id: 'hike-trail-track', type: 'line', source: 'hike', 'source-layer': 'trail', filter: ON_TRACK, layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-dasharray': [1.1, 0.6], 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2, 12, 3.8, 14, 8, 17, 13] } },
    { id: 'hike-trail-track-fill', type: 'line', source: 'hike', 'source-layer': 'trail', minzoom: 12, filter: ON_TRACK, layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': '#f3e6c8', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 14, 3.2, 17, 6] } },
    // על כביש או דרך סלולה: שני קווים דקים ורציפים בצבע הסימון, עם מילוי לבן (נראה כמו כביש צר בצבע השביל)
    { id: 'hike-trail-road', type: 'line', source: 'hike', 'source-layer': 'trail', filter: ON_ROAD, layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.4, 12, 2.4, 14, 4.6, 17, 9] } },
    { id: 'hike-trail-road-fill', type: 'line', source: 'hike', 'source-layer': 'trail', minzoom: 12, filter: ON_ROAD, layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.6, 14, 2.2, 17, 5.6] } },
    { id: 'hike-trail-label', type: 'symbol', source: 'hike', 'source-layer': 'trail', minzoom: 12, filter: ['any', ['has', 'name'], ['has', 'ref']],
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 400, 'text-field': ['coalesce', ['get', 'name'], ['get', 'ref']], 'text-size': 12, 'text-font': ['Noto Sans Bold'] },
      paint: { 'text-color': '#222222', 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 1.8 } },
    { id: 'hike-poi', type: 'circle', source: 'hike', 'source-layer': 'hike_poi', minzoom: 12, filter: ['!=', ['get', 'kind'], 'guidepost'],
      paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, ['case', ['==', ['get', 'kind'], 'parking'], 6, 3], 15, ['case', ['==', ['get', 'kind'], 'parking'], 7.5, 5.5]], 'circle-color': poiColor, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5 } },
    { id: 'hike-poi-label', type: 'symbol', source: 'hike', 'source-layer': 'hike_poi', minzoom: 13, filter: ['all', ['!=', ['get', 'kind'], 'guidepost'], ['any', ['has', 'name'], ['has', 'ele']]],
      layout: { 'text-field': ['case', ['all', ['has', 'name'], ['has', 'ele']], ['concat', ['get', 'name'], '\n', ['to-string', ['get', 'ele']], ' m'], ['has', 'name'], ['get', 'name'], ['concat', ['to-string', ['get', 'ele']], ' m']],
        'text-size': 11.5, 'text-font': ['Noto Sans Regular'], 'text-anchor': 'top', 'text-offset': [0, 0.6], 'text-max-width': 8, 'text-optional': true },
      paint: { 'text-color': poiColor, 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 1.5 } },
    { id: 'hike-parking', type: 'symbol', source: 'hike', 'source-layer': 'hike_poi', minzoom: 13, filter: ['==', ['get', 'kind'], 'parking'],
      layout: { 'text-field': 'P', 'text-size': 10, 'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true },
      paint: { 'text-color': '#ffffff' } },
    { id: 'hike-area-label', type: 'symbol', source: 'hike', 'source-layer': 'area_label', minzoom: 11,
      layout: { 'text-field': ['case', isMil, ['concat', ['get', 'name'], '\n(שטח צבאי)'], ['get', 'name']], 'text-size': 12, 'text-font': ['Noto Sans Regular'], 'text-max-width': 7 },
      paint: { 'text-color': ['case', isMil, '#a63a0a', '#1f6b2a'], 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.4 } },
  ];
  const firstSym = layers.findIndex((l) => l.type === 'symbol' && l.id !== 'tw-contour-label');
  layers.splice(firstSym < 0 ? layers.length : firstSym, 0, ...hike);
  // פסגות כבר מוצגות בשכבת הטיולים עם גובה; מניעת כפילות בתוך האזור אינה אפשרית בסגנון, לכן נשארות שתיהן רק מחוץ לו
  style.layers = layers;
  return { style, fromCache };
}

function circle(lat: number, lon: number, radiusM: number): [number, number][] {
  const pts: [number, number][] = [];
  const dLat = radiusM / 111195;
  const dLon = radiusM / (111195 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * 2 * Math.PI;
    pts.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return pts;
}

export interface MapOptions {
  /** מסך ניווט: מסך מלא, תנועה באצבע אחת, סיבוב מותר, בלי כפתורי זום */
  nav?: boolean;
  /** מרכז וזום התחלתיים כשאין מסלול */
  center?: [number, number];
  zoom?: number;
}

/** trip ו-d יכולים להיות null: מפה חופשית בלי מסלול */
export async function createMap(container: HTMLElement, trip: Trip | null, d: Derived | null, initial: Layers, onFail: (msg: string) => void, onNote: (msg: string) => void, opts: MapOptions = {}): Promise<RouteMap | null> {
  setupProtocols();
  await openRegion();
  let built: { style: any; fromCache: boolean };
  try {
    built = await buildStyle();
  } catch {
    onFail(navigator.onLine === false
      ? (trip ? 'אין רשת, והמפה של המסלול הזה לא נשמרה לאופליין. המסלול והתחזית מוצגים בלי מפת רקע.' : 'אין רשת, ועדיין לא נשמרה מפה בטלפון. הורד את מפת ישראל ב"מפות שמורות" כשיש רשת.')
      : 'המפה לא נטענה (אין חיבור לשרת המפות). המסלול והתחזית מוצגים בלי מפת רקע.');
    return null;
  }
  if (built.fromCache) onNote(hasLocalBase() ? 'אין רשת. המפה מוצגת ממפת ישראל שבטלפון.' : 'המפה מוצגת מהעותק שנשמר לאופליין. מחוץ לאזור המסלול היא ריקה.');

  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (let i = 0; trip && i < trip.lat.length; i++) {
    west = Math.min(west, trip.lon[i]); east = Math.max(east, trip.lon[i]);
    south = Math.min(south, trip.lat[i]); north = Math.max(north, trip.lat[i]);
  }
  const hasRoute = !!trip && !!d && trip.lat.length > 1;
  const fitPadding = opts.nav ? { top: 90, bottom: 150, left: 50, right: 70 } : 40;
  const map = new maplibregl.Map({
    container,
    style: built.style,
    ...(hasRoute ? { bounds: [west, south, east, north] as [number, number, number, number], fitBoundsOptions: { padding: fitPadding, maxZoom: 15 } }
      : { center: opts.center ?? [35.0, 31.4] as [number, number], zoom: opts.zoom ?? 7.2 }),
    attributionControl: { compact: true },
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    cooperativeGestures: !opts.nav,
    // התרחקות עד מבט על יבשת שלמה (לרדאר ולעננים). האריחים השמורים לאופליין מתחילים בזום MAP_MINZOOM.
    minZoom: 2,
    maxZoom: 18,
    locale: {
      'CooperativeGesturesHandler.WindowsHelpText': 'Ctrl + גלילה להגדלת המפה',
      'CooperativeGesturesHandler.MacHelpText': '⌘ + גלילה להגדלת המפה',
      'CooperativeGesturesHandler.MobileHelpText': 'הזז את המפה בשתי אצבעות',
    },
  });
  // בניווט אפשר לסובב את המפה בשתי אצבעות; במסך הטיול היא תמיד מוצפנת
  if (!opts.nav) map.touchZoomRotate.disableRotation();
  if (!opts.nav) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), opts.nav ? 'bottom-right' : 'bottom-left');

  let loaded = false;
  let dark = false;
  let routeScale = 1;
  let darkApplied = false;
  const lightPaint = new Map<string, unknown>(); // "שכבה|מאפיין" -> הערך המקורי
  function applyDark() {
    if (dark === darkApplied) return;
    if (dark) {
      for (const l of map.getStyle().layers ?? []) {
        if (keepsColors(l.id, l.type)) continue;
        for (const [prop, val] of Object.entries((l as any).paint ?? {})) {
          if (!prop.endsWith('-color') || val == null) continue;
          lightPaint.set(`${l.id}|${prop}`, val);
          try { map.setPaintProperty(l.id, prop as any, darkPaint(val) as any); } catch { /* מאפיין שאינו ניתן לשינוי: נשאר כמו שהוא */ }
        }
      }
    } else {
      for (const [k, val] of lightPaint) {
        const [id, prop] = k.split('|');
        try { if (map.getLayer(id)) map.setPaintProperty(id, prop as any, val as any); } catch { /* השכבה הוסרה */ }
      }
      lightPaint.clear();
    }
    darkApplied = dark;
  }
  let failed = false;
  let pending: PointAssessment[] | null = null;
  let layers = initial;
  let trails: Trails | null = null;
  let position: Position | null = null;
  let placeMarker: maplibregl.Marker | null = null;
  const cursor = new maplibregl.Marker({ color: '#111418', scale: 0.7 });
  const arrowEl = document.createElement('div');
  arrowEl.className = 'me-arrow';
  const arrow = new maplibregl.Marker({ element: arrowEl, rotationAlignment: 'map', pitchAlignment: 'map' });
  let heading: number | null = null;
  let track: [number, number][] = [];
  let userMove: (() => void) | null = null;
  const empty = { type: 'FeatureCollection' as const, features: [] };

  const segFeatures = (points: PointAssessment[] | null) =>
    !trip || !d ? [] : riskSegments(d, points).map((s) => {
      const i0 = indexAtDistance(d.dist, s.fromM);
      const i1 = Math.max(i0 + 1, indexAtDistance(d.dist, s.toM));
      const coords: [number, number][] = [];
      for (let i = i0; i <= Math.min(i1, trip.lat.length - 1); i++) coords.push([trip.lon[i], trip.lat[i]]);
      return { type: 'Feature' as const, properties: { level: s.level }, geometry: { type: 'LineString' as const, coordinates: coords } };
    });
  const ptFeatures = (points: PointAssessment[] | null) =>
    (!trip || !d ? [] : points ?? []).map((p) => {
      const i = indexAtDistance(d!.dist, p.distM);
      return {
        type: 'Feature' as const,
        properties: { level: p.missing ? -1 : p.level, peak: p.isPeak ? 1 : 0 },
        geometry: { type: 'Point' as const, coordinates: [trip!.lon[i], trip!.lat[i]] },
      };
    });
  const color: any = ['match', ['get', 'level'], 0, LEVEL_COLORS[0], 1, LEVEL_COLORS[1], 2, LEVEL_COLORS[2], 3, LEVEL_COLORS[3], opts.nav ? '#6a3df0' : MISSING_COLOR];
  // בניווט, מסלול בלי תחזית מקבל סגול בולט: אפור שקוף נבלע בתבליט
  const src = (id: string) => map.getSource(id) as maplibregl.GeoJSONSource | undefined;

  const applyRisk = (points: PointAssessment[] | null) => {
    src('route')?.setData({ type: 'FeatureCollection', features: segFeatures(points) });
    src('samples')?.setData({ type: 'FeatureCollection', features: ptFeatures(points) });
  };
  const applyLayers = () => {
    const vis = (id: string, on: boolean) => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };
    vis('tw-hillshade', layers.hillshade);
    vis('tw-slope', !!layers.slope);
    vis('tw-snow', !!layers.snow);
    vis('tw-contour', layers.contours);
    vis('tw-contour-label', layers.contours);
    for (const id of ['trails-case', 'trails-line', 'trails-label', 'hike-trail-edge', 'hike-trail-case', 'hike-trail', 'hike-trail-track', 'hike-trail-track-fill', 'hike-trail-road', 'hike-trail-road-fill', 'hike-way-good', 'hike-way-good-fill', 'hike-way-4x4', 'hike-trail-road', 'hike-trail-label', 'hike-cliff', 'hike-cliff-ticks', 'hike-poi', 'hike-poi-label', 'hike-parking', 'hike-place', 'hike-place-label', 'hike-way-track', 'hike-way-path', 'hike-way-4x4']) vis(id, layers.trails);
  };
  const applyTrails = () => src('trails')?.setData(trails ? { type: 'FeatureCollection', features: trails.features } as any : empty);
  const applyPosition = () => {
    const f: any[] = [];
    if (position) {
      f.push({ type: 'Feature', properties: { kind: 'acc' }, geometry: { type: 'Polygon', coordinates: [circle(position.lat, position.lon, Math.max(5, position.accuracyM))] } });
      if (position.onRoute) f.push({ type: 'Feature', properties: { kind: 'link' }, geometry: { type: 'LineString', coordinates: [[position.lon, position.lat], [position.onRoute.lon, position.onRoute.lat]] } });
      f.push({ type: 'Feature', properties: { kind: 'me' }, geometry: { type: 'Point', coordinates: [position.lon, position.lat] } });
    }
    src('me')?.setData({ type: 'FeatureCollection', features: f });
    if (position && heading != null) arrow.setLngLat([position.lon, position.lat]).setRotation(heading).addTo(map);
    else arrow.remove();
  };
  let radar: RadarView | null = null;
  let radarSeq = 0;
  let thunderMarkers: maplibregl.Marker[] = [];
  let radarKey = '';
  let radarCov: string | null = null;
  let radarOver: string | null = null;
  const radarLayers = new Map<string, string>(); // כתובת אריחים -> מזהה שכבה
  const dropRadar = (id: string) => { if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); };
  const applyRadar = () => {
    const key = radar ? `${radar.maxzoom}|${radar.frames.join('|')}` : '';
    if (key !== radarKey) { for (const id of radarLayers.values()) dropRadar(id); radarLayers.clear(); radarKey = key; }
    if (radarCov && radarCov !== radar?.coverage) { dropRadar('radar-cov'); radarCov = null; }
    if (radarOver && radarOver !== (radar?.overlay ?? null)) { dropRadar('radar-over'); radarOver = null; }
    if (!radar) return;
    // מתחת לשבילים ולכיתוב, מעל הרקע והתבליט
    const before = ['hike-trail-case', 'trails-case'].find((id) => map.getLayer(id)) ?? map.getStyle().layers?.find((l) => l.type === 'symbol')?.id;
    if (radar.coverage && !radarCov) {
      map.addSource('radar-cov', { type: 'raster', tiles: [radar.coverage], tileSize: 256, maxzoom: 7 });
      map.addLayer({ id: 'radar-cov', type: 'raster', source: 'radar-cov', paint: { 'raster-opacity': 0.35 } }, before);
      radarCov = radar.coverage;
    }
    // בהנפשה כל התמונות נטענות מראש כשכבות שקופות, כדי שהמעבר ביניהן יהיה חלק
    radar.frames.forEach((url, i) => {
      if (i !== radar!.index && !radar!.preload) return;
      if (radarLayers.has(url)) return;
      const id = `radar-img-${++radarSeq}`;
      map.addSource(id, { type: 'raster', tiles: [(radar!.cloud ? 'twcloud://' : 'twsmooth://') + url], tileSize: 256, maxzoom: radar!.maxzoom });
      map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': 0, 'raster-fade-duration': 0 } }, before);
      radarLayers.set(url, id);
    });
    if (radar.overlay && !radarOver) {
      map.addSource('radar-over', { type: 'raster', tiles: ['twsmooth://' + radar.overlay], tileSize: 256, maxzoom: radar.overlayMaxzoom ?? 7 });
      map.addLayer({ id: 'radar-over', type: 'raster', source: 'radar-over', paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.85, 12.5, 0.3] as any, 'raster-fade-duration': 0 } }, before);
      radarOver = radar.overlay;
    }
    // הגשם תמיד מעל העננים
    if (radarOver && map.getLayer('radar-over')) map.moveLayer('radar-over', before);
    for (const [url, id] of radarLayers) map.setPaintProperty(id, 'raster-opacity', url === radar.frames[radar.index]
      ? (['interpolate', ['linear'], ['zoom'], 10, radar.opacity, 12.5, radar.opacity * (radar.nearFade ?? 1)] as any) : 0);
  };
  let draftLine: [number, number][] = [], draftPts: [number, number][] = [];
  const applyDraft = () => src('draft')?.setData({ type: 'FeatureCollection', features: [
    ...(draftLine.length > 1 ? [{ type: 'Feature', properties: { k: 'line' }, geometry: { type: 'LineString', coordinates: draftLine } }] : []),
    ...draftPts.map((c, i) => ({ type: 'Feature', properties: { k: i === 0 ? 'start' : 'pt' }, geometry: { type: 'Point', coordinates: c } })),
  ] } as any);
  const applyTrack = () => src('rec')?.setData(track.length > 1 ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: track } } as any : empty);

  let alive = true;
  let clickCb: ((lat: number, lon: number) => void) | null = null;
  let poiCb: ((p: { name: string; kind: string; lat: number; lon: number; mineId?: string }) => boolean) | null = null;
  let longCb: ((lat: number, lon: number) => void) | null = null;
  let myPoints: { id: string; name: string; lat: number; lon: number }[] = [];
  const applyMyPoints = () => (map.getSource('tw-mypoints') as maplibregl.GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection',
    features: myPoints.map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: { name: p.name, id: p.id, kind: 'mine' } })) } as any);
  const POI_LAYERS = ['tw-mypoints', 'tw-mypoints-label', 'hike-poi', 'hike-poi-label', 'hike-place', 'hike-place-label'];
  map.on('click', (e) => {
    if (poiCb) {
      const r = 14;
      const hit = map.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]], { layers: POI_LAYERS.filter((id) => map.getLayer(id)) })
        .find((f) => f.geometry.type === 'Point');
      if (hit) {
        const [lon, lat] = (hit.geometry as any).coordinates as [number, number];
        const pr = hit.properties ?? {};
        if (poiCb({ name: typeof pr.name === 'string' ? pr.name : '', kind: typeof pr.kind === 'string' ? pr.kind : '', lat, lon, mineId: typeof pr.id === 'string' ? pr.id : undefined })) return;
      }
    }
    clickCb?.(e.lngLat.lat, e.lngLat.lng);
  });
  // לחיצה ארוכה: בעכבר ובאנדרואיד דרך contextmenu, ובאייפון (שאינו שולח אותו) דרך טיימר מגע
  let pressTimer: number | null = null, pressAt: { x: number; y: number } | null = null, pressFired = 0;
  const cancelPress = () => { if (pressTimer != null) clearTimeout(pressTimer); pressTimer = null; pressAt = null; };
  const fireLong = (lat: number, lon: number) => { if (Date.now() - pressFired < 1000) return; pressFired = Date.now(); longCb?.(lat, lon); };
  map.on('contextmenu', (e) => { e.preventDefault(); fireLong(e.lngLat.lat, e.lngLat.lng); });
  map.on('touchstart', (e) => {
    cancelPress();
    if (e.points.length !== 1) return;
    pressAt = { x: e.point.x, y: e.point.y };
    const ll = e.lngLat;
    pressTimer = window.setTimeout(() => { pressTimer = null; fireLong(ll.lat, ll.lng); }, 650);
  });
  map.on('touchmove', (e) => { if (pressAt && (e.points.length !== 1 || Math.hypot(e.point.x - pressAt.x, e.point.y - pressAt.y) > 10)) cancelPress(); });
  map.on('touchend', cancelPress);
  map.on('touchcancel', cancelPress);
  map.on('load', () => {
    loaded = true;
    applyDark();
    // במסך הניווט הקרדיט מתחיל מכווץ (נפתח בלחיצה על ⓘ), כדי לא להסתיר את המפה והכפתורים
    if (opts.nav) {
      const attrib = container.querySelector('.maplibregl-ctrl-attrib');
      attrib?.classList.remove('maplibregl-compact-show');
      attrib?.removeAttribute('open');
    }
    const firstSymbol = map.getStyle().layers?.find((l) => l.type === 'symbol' && l.id !== 'tw-contour-label')?.id;
    map.addSource('trails', { type: 'geojson', data: empty });
    map.addLayer({ id: 'trails-case', type: 'line', source: 'trails', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 4.5, 'line-opacity': 0.8 } }, firstSymbol);
    map.addLayer({ id: 'trails-line', type: 'line', source: 'trails', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 2.5, 'line-dasharray': [3, 1.5] } }, firstSymbol);
    map.addLayer({
      id: 'trails-label', type: 'symbol', source: 'trails', minzoom: 12,
      layout: { 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'name'], ['get', 'ref']], 'text-size': 12, 'text-font': ['Noto Sans Regular'], 'symbol-spacing': 350 },
      paint: { 'text-color': '#222222', 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.5 },
    });
    map.addSource('route', { type: 'geojson', data: empty });
    map.addSource('samples', { type: 'geojson', data: empty });
    map.addSource('me', { type: 'geojson', data: empty });
    map.addSource('rec', { type: 'geojson', data: empty });
    if (opts.nav) {
      // בניווט המסלול הוא פס רחב ושקוף מתחת לשבילים המסומנים, כדי שצבע הסימון של השביל יישאר גלוי
      const under = map.getLayer('hike-trail-case') ? 'hike-trail-case' : firstSymbol;
      map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': color, 'line-opacity': 0.42, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 9, 14, 16, 17, 26] } }, under);
    } else {
      map.addLayer({ id: 'route-case', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 9 } });
      map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': 5 } });
    }
    if (routeScale !== 1) applyRouteWidth();
    map.addLayer({
      id: 'samples', type: 'circle', source: 'samples',
      paint: { 'circle-radius': opts.nav ? ['case', ['==', ['get', 'peak'], 1], 6, 3.5] : ['case', ['==', ['get', 'peak'], 1], 8, 5], 'circle-color': color, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 },
    });
    // חצי כיוון לאורך המסלול: מצביעים מההתחלה אל הסוף
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 48;
      const g = c.getContext('2d')!;
      g.lineJoin = 'round';
      g.beginPath(); g.moveTo(12, 8); g.lineTo(38, 24); g.lineTo(12, 40); g.lineTo(19, 24); g.closePath();
      // צהוב עם מתאר כהה: נראה על כל צבעי הסימון, כולל שביל שחור
      g.lineWidth = 8; g.strokeStyle = '#ffffff'; g.stroke();
      g.lineWidth = 4; g.strokeStyle = '#16213a'; g.stroke();
      g.fillStyle = '#ffd60a'; g.fill();
      map.addImage('tw-arrow', g.getImageData(0, 0, 48, 48), { pixelRatio: 2 });
      map.addLayer({ id: 'route-arrows', type: 'symbol', source: 'route', minzoom: 11,
        layout: { 'symbol-placement': 'line', 'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 11, 70, 15, 110], 'icon-image': 'tw-arrow', 'icon-size': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 15, 0.9],
          'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 0 } });
    } catch {
      /* בלי חצים: המסלול עדיין מוצג */
    }
    map.addLayer({ id: 'rec-case', type: 'line', source: 'rec', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 6, 'line-opacity': 0.9 } });
    map.addLayer({ id: 'rec-line', type: 'line', source: 'rec', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#d100b8', 'line-width': 3.5 } });
    map.addLayer({ id: 'me-acc', type: 'fill', source: 'me', filter: ['==', ['get', 'kind'], 'acc'], paint: { 'fill-color': '#0a84ff', 'fill-opacity': 0.15 } });
    map.addLayer({ id: 'me-link', type: 'line', source: 'me', filter: ['==', ['get', 'kind'], 'link'], paint: { 'line-color': '#0a84ff', 'line-width': 2, 'line-dasharray': [1, 1.5] } });
    map.addLayer({ id: 'me-dot', type: 'circle', source: 'me', filter: ['==', ['get', 'kind'], 'me'], paint: { 'circle-radius': 8, 'circle-color': '#0a84ff', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 } });
    map.addSource('draft', { type: 'geojson', data: empty });
    // נקודות עניין מרשימת המקומות (אתרים, בורות מים ומקומות בעלי שם), שאינן בשכבת הנקודות של אריחי המפה
    map.addSource('tw-places', { type: 'geojson', data: empty });
    const placeColor = ['match', ['get', 'kind'], 'water', '#0b6fd6', 'site', '#8a4b00', '#444444'];
    map.addLayer({ id: 'hike-place', type: 'circle', source: 'tw-places', minzoom: 12,
      paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 2.5, 15, 5], 'circle-color': placeColor as any, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5 } });
    map.addLayer({ id: 'hike-place-label', type: 'symbol', source: 'tw-places', minzoom: 12.5,
      layout: { 'text-field': ['get', 'name'], 'text-size': 11.5, 'text-font': ['Noto Sans Regular'], 'text-anchor': 'top', 'text-offset': [0, 0.6], 'text-max-width': 8, 'text-optional': true },
      paint: { 'text-color': placeColor as any, 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 1.5 } });
    map.addSource('tw-mypoints', { type: 'geojson', data: empty });
    map.addLayer({ id: 'tw-mypoints', type: 'circle', source: 'tw-mypoints',
      paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 4, 14, 7], 'circle-color': '#d81b60', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
    map.addLayer({ id: 'tw-mypoints-label', type: 'symbol', source: 'tw-mypoints', minzoom: 10,
      layout: { 'text-field': ['concat', '★ ', ['get', 'name']], 'text-size': 12.5, 'text-font': ['Noto Sans Bold'], 'text-anchor': 'top', 'text-offset': [0, 0.7], 'text-max-width': 8, 'text-optional': true },
      paint: { 'text-color': '#ad1457', 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 1.6 } });
    applyMyPoints();
    void loadAllPlaces().then((idx) => { if (alive) (map.getSource('tw-places') as maplibregl.GeoJSONSource | undefined)?.setData(placesGeoJson(idx) as any); }).catch(() => { /* בלי רשימת מקומות המפה נשארת כמו שהיא */ });
    map.addLayer({ id: 'draft-casing', type: 'line', source: 'draft', filter: ['==', ['get', 'k'], 'line'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 7, 'line-opacity': 0.8 } });
    map.addLayer({ id: 'draft-line', type: 'line', source: 'draft', filter: ['==', ['get', 'k'], 'line'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#6a3df0', 'line-width': 4 } });
    map.addLayer({ id: 'draft-pts', type: 'circle', source: 'draft', filter: ['!=', ['get', 'k'], 'line'], paint: { 'circle-radius': ['match', ['get', 'k'], 'start', 8, 6], 'circle-color': ['match', ['get', 'k'], 'start', '#1b7f3b', '#ffffff'], 'circle-stroke-color': ['match', ['get', 'k'], 'start', '#ffffff', '#6a3df0'], 'circle-stroke-width': 3 } });
    applyDraft();
    applyRadar();
    applyRisk(pending);
    applyTrails();
    applyLayers();
    applyPosition();
    applyTrack();
    if (hasRoute) {
      const last = trip!.lat.length - 1;
      new maplibregl.Marker({ color: '#1b7f3b', scale: 0.8 }).setLngLat([trip!.lon[0], trip!.lat[0]]).addTo(map);
      new maplibregl.Marker({ color: '#111418', scale: 0.8 }).setLngLat([trip!.lon[last], trip!.lat[last]]).addTo(map);
    }
  });
  // תזוזה שמקורה במגע (ולא בקוד) מפסיקה את המעקב אחרי המיקום
  map.on('movestart', (e: any) => { if (e.originalEvent) userMove?.(); });
  map.on('error', (e: unknown) => {
    if (!loaded && !failed && navigator.onLine !== false) {
      failed = true;
      onNote('חלק מהמפה לא נטען (תקלה בחיבור לשרת המפות).');
    }
    if (import.meta.env.DEV) console.warn('map error', (e as any)?.error?.message ?? e);
  });

  function applyRouteWidth() {
    const k = routeScale;
    if (!map.getLayer('route-line')) return;
    if (opts.nav) map.setPaintProperty('route-line', 'line-width', ['interpolate', ['linear'], ['zoom'], 10, 9 * k, 14, 16 * k, 17, 26 * k]);
    else { map.setPaintProperty('route-line', 'line-width', 5 * k); if (map.getLayer('route-case')) map.setPaintProperty('route-case', 'line-width', 5 * k + 4); }
  }
  return {
    setRisk(points) {
      pending = points;
      if (loaded) applyRisk(points);
    },
    setCursor(distM) {
      if (distM == null || !trip || !d) return void cursor.remove();
      const i = indexAtDistance(d.dist, distM);
      cursor.setLngLat([trip.lon[i], trip.lat[i]]).addTo(map);
    },
    setLayers(l) {
      layers = l;
      if (loaded) applyLayers();
    },
    setDark(on) {
      dark = on;
      if (loaded) applyDark();
    },
    setRouteWidth(scale) {
      routeScale = scale;
      if (loaded) applyRouteWidth();
    },
    setTrails(t) {
      trails = t;
      if (loaded) applyTrails();
    },
    setPosition(pos, follow) {
      position = pos;
      if (loaded) applyPosition();
      if (pos && follow) map.easeTo({ center: [pos.lon, pos.lat], zoom: Math.max(map.getZoom(), opts.nav ? 15 : 14), duration: 500 });
    },
    setHeading(deg) {
      heading = deg;
      if (position && deg != null) arrow.setLngLat([position.lon, position.lat]).setRotation(deg).addTo(map);
      else arrow.remove();
    },
    setBearing(deg) {
      if (Math.abs(((map.getBearing() - deg + 540) % 360) - 180) > 4) map.easeTo({ bearing: deg, duration: 400 });
    },
    setTrack(lat, lon) {
      track = lat.map((v, i) => [lon[i], v] as [number, number]);
      if (loaded) applyTrack();
    },
    center() {
      const c = map.getCenter();
      return [c.lat, c.lng];
    },
    zoom() { return map.getZoom(); },
    bounds() { const b = map.getBounds(); return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]; },
    setThunder(pts) {
      for (const m of thunderMarkers) m.remove();
      thunderMarkers = pts.map((p) => {
        const el = document.createElement('div');
        el.className = 'thunder-mark'; el.setAttribute('role', 'img'); el.setAttribute('aria-label', p.label); el.title = p.label;
        el.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M13 2 5 13.5h5.5L9.5 22 19 9.5h-6z" fill="#ffd60a" stroke="#111418" stroke-width="1.6" stroke-linejoin="round"/></svg>';
        return new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map);
      });
    },
    setRadarLabel(text, warn = false) {
      const box = map.getContainer();
      let el = box.querySelector<HTMLElement>('.radar-tag');
      if (text == null) { el?.remove(); return; }
      if (!el) { el = document.createElement('div'); el.className = 'radar-tag'; el.setAttribute('role', 'status'); box.append(el); }
      el.textContent = text;
      el.classList.toggle('warn', warn);
    },
    setRadar(r) {
      radar = r;
      if (loaded) applyRadar();
    },
    setDraft(line, anchors) {
      draftLine = line; draftPts = anchors;
      if (loaded) applyDraft();
    },
    onClick(cb) {
      clickCb = cb;
    },
    onPoi(cb) {
      poiCb = cb;
    },
    onLongPress(cb) {
      longCb = cb;
    },
    setMyPoints(points) {
      myPoints = points;
      applyMyPoints();
    },
    militaryAreas() {
      try {
        if (!map.getSource('hike')) return [];
        return map.querySourceFeatures('hike', { sourceLayer: 'area', filter: ['==', ['get', 'kind'], 'military'] }).map((f) => ({ geometry: f.geometry as any, properties: f.properties }));
      } catch {
        return [];
      }
    },
    mountOverlay(el) {
      for (const t of ['pointerdown', 'mousedown', 'touchstart', 'touchmove', 'wheel', 'dblclick', 'click', 'contextmenu']) el.addEventListener(t, (e) => e.stopPropagation());
      map.getContainer().append(el);
    },
    whenIdle(cb) {
      map.once('idle', cb);
    },
    showPlace(p) {
      placeMarker?.remove();
      placeMarker = null;
      if (!p) return;
      const el = document.createElement('div');
      el.className = 'place-pin';
      const label = document.createElement('span');
      label.textContent = p.name;
      el.append(document.createElement('i'), label);
      placeMarker = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lon, p.lat]).addTo(map);
      map.easeTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 13), duration: 600 });
    },
    onUserMove(cb) {
      userMove = cb;
    },
    onRotate(cb) {
      map.on('rotate', () => cb(map.getBearing()));
    },
    fitRoute() {
      if (hasRoute) map.fitBounds([west, south, east, north], { padding: fitPadding, maxZoom: 15, bearing: 0, duration: 500 });
    },
    set3d(on) {
      try {
        if (on) {
          if (!map.getSource('dem')) return false;
          map.setTerrain({ source: 'dem', exaggeration: 1.5 });
          map.touchPitch.enable(); map.touchZoomRotate.enableRotation();
          map.easeTo({ pitch: 60, duration: 700 });
        } else {
          map.easeTo({ pitch: 0, bearing: 0, duration: 500 });
          map.setTerrain(null);
          map.touchPitch.disable(); if (!opts.nav) map.touchZoomRotate.disableRotation();
        }
        return true;
      } catch {
        return false;
      }
    },
    flyAlong(lat, lon, durationMs, onProgress, done) {
      const n = lat.length;
      const cum = [0];
      const R = 6371000, rad = Math.PI / 180;
      for (let i = 1; i < n; i++) {
        const dy = (lat[i] - lat[i - 1]) * rad, dx = (lon[i] - lon[i - 1]) * rad * Math.cos(lat[i] * rad);
        cum.push(cum[i - 1] + R * Math.hypot(dx, dy));
      }
      const total = cum[n - 1];
      const at = (m: number): [number, number] => {
        let i = 1;
        while (i < n - 1 && cum[i] < m) i++;
        const span = cum[i] - cum[i - 1], f = span > 0 ? Math.min(1, Math.max(0, (m - cum[i - 1]) / span)) : 0;
        return [lon[i - 1] + (lon[i] - lon[i - 1]) * f, lat[i - 1] + (lat[i] - lat[i - 1]) * f];
      };
      let raf = 0, stopped = false, start = 0, bearing: number | null = null;
      // מבט קדימה לאורך המסלול, כדי שהמצלמה לא תקפוץ בכל פיתול קטן
      const lookM = Math.max(150, total / 25);
      const zoom = Math.max(12.5, Math.min(15.5, 16.5 - Math.log2(Math.max(1, total / 1500))));
      const frame = (now: number) => {
        if (stopped || !alive) return;
        if (!start) start = now;
        const f = Math.min(1, (now - start) / durationMs), m = total * f;
        const c = at(m), a = at(Math.min(total, m + lookM));
        if (m + 1 < total) {
          const target = (Math.atan2((a[0] - c[0]) * Math.cos(c[1] * rad), a[1] - c[1]) / rad + 360) % 360;
          bearing = bearing == null ? target : (bearing + (((target - bearing + 540) % 360) - 180) * 0.05 + 360) % 360;
        }
        map.jumpTo({ center: c, zoom, pitch: 60, bearing: bearing ?? 0 });
        onProgress(m);
        if (f < 1) raf = requestAnimationFrame(frame); else { stopped = true; done(); }
      };
      raf = requestAnimationFrame(frame);
      return () => { if (stopped) return; stopped = true; cancelAnimationFrame(raf); };
    },
    canvas() {
      return map.getCanvas();
    },
    onRender(cb) {
      map.on('render', cb);
      return () => { map.off('render', cb); };
    },
    resize() {
      map.resize();
    },
    destroy() {
      alive = false;
      map.remove();
    },
  };
}

/** אריח גובה מפוענח (מהמטמון או מהרשת), לחישובים שמחוץ למפה */
export async function fetchDemTile(z: number, x: number, y: number): Promise<Dem> {
  setupProtocols();
  return dem!.manager.fetchAndParseTile(z, x, y, new AbortController());
}
