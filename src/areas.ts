/** בדיקה אם נקודה נמצאת בתוך שטח (Polygon / MultiPolygon של GeoJSON). לוגיקה בלבד. */
type Ring = number[][];

function inRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inPolygon = (lon: number, lat: number, rings: Ring[]) => rings.length > 0 && inRing(lon, lat, rings[0]) && !rings.slice(1).some((hole) => inRing(lon, lat, hole));

export function pointInGeometry(lon: number, lat: number, geom: { type: string; coordinates: any } | null | undefined): boolean {
  if (!geom) return false;
  if (geom.type === 'Polygon') return inPolygon(lon, lat, geom.coordinates);
  if (geom.type === 'MultiPolygon') return (geom.coordinates as Ring[][]).some((p) => inPolygon(lon, lat, p));
  return false;
}

export interface AreaFeature { geometry: { type: string; coordinates: any }; properties?: Record<string, any> | null }

/** שם השטח הראשון שמכיל את הנקודה ('' כשאין לו שם), או null כשהנקודה מחוץ לכל השטחים */
export function areaAt(lat: number, lon: number, features: AreaFeature[]): string | null {
  for (const f of features) if (pointInGeometry(lon, lat, f.geometry)) return String(f.properties?.name ?? '');
  return null;
}
