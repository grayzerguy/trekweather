/** החלקת תמונת רדאר: טשטוש גאוסיאני קטן על פיקסלים עם שקיפות, כך שתאי הרדאר (כ-2 ק"מ) לא ייראו כריבועים. לוגיקה בלבד. */

const K = [1, 4, 6, 4, 1]; // סכום 16, סטיית תקן של כפיקסל אחד

/** מחזיר עותק מטושטש של תמונת RGBA. החישוב נעשה על צבע מוכפל בשקיפות, כדי שהשוליים לא יתכהו. */
export function blurRgba(src: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const n = w * h;
  const a = new Float32Array(n * 4), b = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const al = src[i * 4 + 3] / 255;
    a[i * 4] = src[i * 4] * al; a[i * 4 + 1] = src[i * 4 + 1] * al; a[i * 4 + 2] = src[i * 4 + 2] * al; a[i * 4 + 3] = src[i * 4 + 3];
  }
  const pass = (from: Float32Array, to: Float32Array, dx: number, dy: number) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let r = 0, g = 0, bl = 0, al = 0;
      for (let k = -2; k <= 2; k++) {
        const xx = Math.min(w - 1, Math.max(0, x + k * dx)), yy = Math.min(h - 1, Math.max(0, y + k * dy));
        const j = (yy * w + xx) * 4, wt = K[k + 2];
        r += from[j] * wt; g += from[j + 1] * wt; bl += from[j + 2] * wt; al += from[j + 3] * wt;
      }
      const o = (y * w + x) * 4;
      to[o] = r / 16; to[o + 1] = g / 16; to[o + 2] = bl / 16; to[o + 3] = al / 16;
    }
  };
  pass(a, b, 1, 0);
  pass(b, a, 0, 1);
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const al = a[i * 4 + 3];
    if (al < 1) continue;
    const f = 255 / al;
    out[i * 4] = a[i * 4] * f; out[i * 4 + 1] = a[i * 4 + 1] * f; out[i * 4 + 2] = a[i * 4 + 2] * f; out[i * 4 + 3] = al;
  }
  return out;
}

/**
 * הבהרת תמונת לוויין: האריחים מגיעים אפורים ושקופים למחצה (שקיפות עד כ-65%), ולכן כמעט לא נראים על המפה.
 * כאן העננים הופכים ללבנים ואטומים יותר, ואובך דק מאוד מוסר כדי שלא יכסה את כל המפה. משנה את המערך במקום.
 */
export function enhanceCloud(px: Uint8ClampedArray): Uint8ClampedArray {
  const FLOOR = 12, TOP = 170;
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a === 0) continue;
    const t = Math.min(1, Math.max(0, a - FLOOR) / (TOP - FLOOR));
    const luma = (px[i] + px[i + 1] + px[i + 2]) / 3;
    const v = Math.min(255, 150 + luma * 0.6);
    px[i] = px[i + 1] = px[i + 2] = v;
    px[i + 3] = Math.round(255 * Math.pow(t, 0.75));
  }
  return px;
}
