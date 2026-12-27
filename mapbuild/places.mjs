// בונה את אינדקס חיפוש המקומות מנתוני OpenStreetMap.
// קלט (stdin): GeoJSON Text Sequence מ-`osmium export -f geojsonseq`. פלט: קובץ JSON דחוס (gzip).
// שימוש: osmium export filtered.osm.pbf -f geojsonseq -o - | node mapbuild/places.mjs data/places.json.gz
import fs from 'node:fs';
import zlib from 'node:zlib';
import readline from 'node:readline';

export const KINDS = ['city', 'town', 'village', 'locality', 'peak', 'spring', 'water', 'stream', 'reserve', 'viewpoint', 'camp', 'site', 'cave', 'junction'];

export function kindOf(p) {
  if (['city'].includes(p.place)) return 'city';
  if (['town'].includes(p.place)) return 'town';
  if (['village', 'hamlet', 'suburb', 'neighbourhood', 'isolated_dwelling'].includes(p.place)) return 'village';
  if (p.place === 'locality') return 'locality';
  if (['peak', 'volcano', 'saddle', 'ridge'].includes(p.natural)) return 'peak';
  if (p.natural === 'spring') return 'spring';
  if (p.natural === 'water' || p.waterway === 'waterfall' || p.landuse === 'reservoir') return 'water';
  // בורות מים, מאגורות ובארות
  if (['cistern', 'water_well', 'reservoir_covered'].includes(p.man_made) || p.historic === 'cistern' || p.water === 'cistern') return 'water';
  if (['river', 'stream', 'wadi'].includes(p.waterway) || p.natural === 'valley') return 'stream';
  if (p.leisure === 'nature_reserve' || ['national_park', 'protected_area'].includes(p.boundary)) return 'reserve';
  if (p.tourism === 'viewpoint') return 'viewpoint';
  if (['camp_site', 'picnic_site', 'alpine_hut', 'wilderness_hut'].includes(p.tourism)) return 'camp';
  if (p.natural === 'cave_entrance') return 'cave';
  if (p.tourism === 'attraction' || p.historic) return 'site';
  // תצורות נוף בעלות שם: קשתות, סלעים, בולענים, מצוקים, קניונים
  if (['arch', 'rock', 'stone', 'sinkhole', 'cliff', 'gorge', 'canyon'].includes(p.natural) || p.geological || p.ruins) return 'site';
  if (p.highway === 'motorway_junction' || p.junction === 'yes') return 'junction';
  return null;
}

/** נקודה מייצגת: הנקודה עצמה, אמצע הקו, או מרכז התיבה החוסמת של פוליגון */
export function pointOf(g) {
  if (!g) return null;
  if (g.type === 'Point') return g.coordinates;
  if (g.type === 'LineString') return g.coordinates[Math.floor(g.coordinates.length / 2)];
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  const walk = (c) => { if (typeof c[0] === 'number') { x0 = Math.min(x0, c[0]); x1 = Math.max(x1, c[0]); y0 = Math.min(y0, c[1]); y1 = Math.max(y1, c[1]); } else c.forEach(walk); };
  walk(g.coordinates);
  return x1 < x0 ? null : [(x0 + x1) / 2, (y0 + y1) / 2];
}

const clean = (s) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80) : '');

export function build(features) {
  const seen = new Map();
  for (const f of features) {
    const p = f.properties ?? {};
    const kind = kindOf(p);
    const name = clean(p['name:he']) || clean(p.name);
    if (!kind || !name) continue;
    const pt = pointOf(f.geometry);
    if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
    const alt = [clean(p.name), clean(p['name:en'])].filter((a) => a && a !== name);
    // אותו שם ואותו סוג בתא של כ-5 ק"מ נחשבים לאותו מקום (נחל שמפוצל למקטעים רבים)
    const key = `${name}|${kind}|${Math.round(pt[1] * 20)}|${Math.round(pt[0] * 20)}`;
    if (seen.has(key)) continue;
    const row = [name, KINDS.indexOf(kind), Math.round(pt[1] * 1e5), Math.round(pt[0] * 1e5)];
    if (alt.length) row.push([...new Set(alt)].join('|'));
    seen.set(key, row);
  }
  const items = [...seen.values()].sort((a, b) => a[0].localeCompare(b[0], 'he'));
  return { format: 'trekweather-places-1', kinds: KINDS, items };
}

if (process.argv[1] && process.argv[1].endsWith('places.mjs')) {
  const out = process.argv[2];
  const features = [];
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const t = line.replace(/^\u001e/, '').trim();
    if (!t) continue;
    try { features.push(JSON.parse(t)); } catch { /* שורה פגומה: מדלגים */ }
  }
  const data = build(features);
  fs.writeFileSync(out, zlib.gzipSync(JSON.stringify(data), { level: 9 }));
  const counts = {};
  for (const it of data.items) counts[KINDS[it[1]]] = (counts[KINDS[it[1]]] ?? 0) + 1;
  console.log('places', data.items.length, 'bytes', fs.statSync(out).size, JSON.stringify(counts));
}
