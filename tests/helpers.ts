/** בונה GPX סינתטי לבדיקות */
export function makeGpx(
  pts: { lat: number; lon: number; ele?: number | null; time?: string }[],
  opt: { segments?: number; name?: string; wpts?: string; asRoute?: boolean } = {},
): string {
  const tag = opt.asRoute ? 'rtept' : 'trkpt';
  const body = (list: typeof pts) =>
    list
      .map(
        (p) =>
          `<${tag} lat="${p.lat}" lon="${p.lon}">${p.ele != null ? `<ele>${p.ele}</ele>` : ''}${p.time ? `<time>${p.time}</time>` : ''}</${tag}>`,
      )
      .join('');
  const segs = opt.segments ?? 1;
  const per = Math.ceil(pts.length / segs);
  let inner = '';
  if (opt.asRoute) inner = `<rte><name>${opt.name ?? 'route'}</name>${body(pts)}</rte>`;
  else {
    inner = `<trk><name>${opt.name ?? 'track'}</name>`;
    for (let s = 0; s < segs; s++) inner += `<trkseg>${body(pts.slice(s * per, (s + 1) * per))}</trkseg>`;
    inner += '</trk>';
  }
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">${opt.wpts ?? ''}${inner}</gpx>`;
}

/** קו ישר צפונה מנקודה נתונה, בצעדים של stepM מטרים */
export function line(n: number, stepM: number, ele: (i: number) => number | null, lat0 = 31.5, lon0 = 35.3) {
  const dLat = stepM / 111195;
  return Array.from({ length: n }, (_, i) => ({ lat: lat0 + i * dLat, lon: lon0, ele: ele(i) }));
}
