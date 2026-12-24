import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { Trip } from './types';
import type { Derived } from './route';
import type { PointAssessment } from './assess';
import { indexAtDistance } from './geo';
import { LEVEL_COLORS, MISSING_COLOR, riskSegments } from './segments';

export const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
// ה-worker של MapLibre נארז כקובץ של האפליקציה עצמה, כך שאין טעינת קוד משרת חיצוני
maplibregl.setWorkerUrl(new URL(workerUrl, location.href).href);

export interface RouteMap {
  setRisk(points: PointAssessment[] | null): void;
  setCursor(distM: number | null): void;
  destroy(): void;
}

export function createMap(container: HTMLElement, trip: Trip, d: Derived, onFail: (msg: string) => void): RouteMap {
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (let i = 0; i < trip.lat.length; i++) {
    west = Math.min(west, trip.lon[i]); east = Math.max(east, trip.lon[i]);
    south = Math.min(south, trip.lat[i]); north = Math.max(north, trip.lat[i]);
  }
  const map = new maplibregl.Map({
    container,
    style: STYLE_URL,
    bounds: [west, south, east, north],
    fitBoundsOptions: { padding: 40, maxZoom: 15 },
    attributionControl: { compact: true },
    dragRotate: false,
    pitchWithRotate: false,
    cooperativeGestures: true,
    locale: {
      'CooperativeGesturesHandler.WindowsHelpText': 'Ctrl + גלילה להגדלת המפה',
      'CooperativeGesturesHandler.MacHelpText': '⌘ + גלילה להגדלת המפה',
      'CooperativeGesturesHandler.MobileHelpText': 'הזז את המפה בשתי אצבעות',
    },
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

  let loaded = false;
  let failed = false;
  let pending: PointAssessment[] | null = null;
  const cursor = new maplibregl.Marker({ color: '#111418', scale: 0.7 });

  const segFeatures = (points: PointAssessment[] | null) =>
    riskSegments(d, points).map((s) => {
      const i0 = indexAtDistance(d.dist, s.fromM);
      const i1 = Math.max(i0 + 1, indexAtDistance(d.dist, s.toM));
      const coords: [number, number][] = [];
      for (let i = i0; i <= Math.min(i1, trip.lat.length - 1); i++) coords.push([trip.lon[i], trip.lat[i]]);
      return { type: 'Feature' as const, properties: { level: s.level }, geometry: { type: 'LineString' as const, coordinates: coords } };
    });
  const ptFeatures = (points: PointAssessment[] | null) =>
    (points ?? []).map((p) => {
      const i = indexAtDistance(d.dist, p.distM);
      return {
        type: 'Feature' as const,
        properties: { level: p.missing ? -1 : p.level, peak: p.isPeak ? 1 : 0 },
        geometry: { type: 'Point' as const, coordinates: [trip.lon[i], trip.lat[i]] },
      };
    });
  const color: any = ['match', ['get', 'level'], 0, LEVEL_COLORS[0], 1, LEVEL_COLORS[1], 2, LEVEL_COLORS[2], 3, LEVEL_COLORS[3], MISSING_COLOR];

  const apply = (points: PointAssessment[] | null) => {
    (map.getSource('route') as maplibregl.GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: segFeatures(points) });
    (map.getSource('samples') as maplibregl.GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: ptFeatures(points) });
  };

  map.on('load', () => {
    loaded = true;
    // שמות בעברית כשקיימים בנתוני OpenStreetMap
    for (const layer of map.getStyle().layers ?? []) {
      if (layer.type === 'symbol' && (layer.layout as any)?.['text-field'] && layer.id !== 'highway-shield') {
        try {
          map.setLayoutProperty(layer.id, 'text-field', ['coalesce', ['get', 'name:he'], ['get', 'name:nonlatin'], ['get', 'name']]);
        } catch {
          /* שכבה שאינה תומכת בביטוי נשארת כמו שהיא */
        }
      }
    }
    map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addSource('samples', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'route-case', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 9 } });
    map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': 5 } });
    map.addLayer({
      id: 'samples', type: 'circle', source: 'samples',
      paint: { 'circle-radius': ['case', ['==', ['get', 'peak'], 1], 8, 5], 'circle-color': color, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 },
    });
    apply(pending);
    const last = trip.lat.length - 1;
    new maplibregl.Marker({ color: '#1b7f3b', scale: 0.8 }).setLngLat([trip.lon[0], trip.lat[0]]).addTo(map);
    new maplibregl.Marker({ color: '#111418', scale: 0.8 }).setLngLat([trip.lon[last], trip.lat[last]]).addTo(map);
  });
  map.on('error', (e: unknown) => {
    if (!loaded && !failed) {
      failed = true;
      onFail('המפה לא נטענה (אין חיבור לשרת המפות). המסלול והתחזית מוצגים בלי מפת רקע.');
    }
    console.warn('map error', (e as any)?.error?.message ?? e);
  });

  return {
    setRisk(points) {
      pending = points;
      if (loaded) apply(points);
    },
    setCursor(distM) {
      if (distM == null) return void cursor.remove();
      const i = indexAtDistance(d.dist, distM);
      cursor.setLngLat([trip.lon[i], trip.lat[i]]).addTo(map);
    },
    destroy() {
      map.remove();
    },
  };
}
