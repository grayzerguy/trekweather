import type { Derived } from './route';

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
  g.strokeStyle = fg; g.lineWidth = 2; g.stroke();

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
