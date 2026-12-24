// בדיקת קובץ PMTiles: מטא-נתונים, ותוכן האריח שמכיל נקודה נתונה. שימוש: node inspect.mjs file.pmtiles lat lon zoom
import fs from 'node:fs';
import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader as Pbf } from 'pbf';

const [file, lat = '33.13', lon = '35.556', zoom = '14'] = process.argv.slice(2);
const fd = fs.openSync(file, 'r');
const source = {
  getKey: () => file,
  getBytes: async (offset, length) => {
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, offset);
    return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + length) };
  },
};
const p = new PMTiles(source);
const h = await p.getHeader();
const meta = await p.getMetadata();
console.log('zoom', h.minZoom, '-', h.maxZoom, 'bounds', [h.minLon, h.minLat, h.maxLon, h.maxLat].map((v) => +v.toFixed(3)), 'tiles', h.numAddressedTiles, 'size', fs.statSync(file).size);
console.log('layers', (meta.vector_layers ?? []).map((l) => `${l.id}[${l.minzoom}-${l.maxzoom}]`).join(' '));
const z = +zoom, n = 2 ** z, r = (+lat * Math.PI) / 180;
const x = Math.floor(((+lon + 180) / 360) * n), y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
const t = await p.getZxy(z, x, y);
if (!t) { console.log(`no tile ${z}/${x}/${y}`); process.exit(0); }
const vt = new VectorTile(new Pbf(new Uint8Array(t.data)));
for (const [name, layer] of Object.entries(vt.layers)) {
  const seen = new Map();
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    const key = JSON.stringify(f.properties);
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  console.log(`-- ${name}: ${layer.length} features in ${z}/${x}/${y} (${t.data.byteLength} bytes)`);
  [...seen].slice(0, 8).forEach(([k, c]) => console.log('  ', c, k.slice(0, 220)));
}
