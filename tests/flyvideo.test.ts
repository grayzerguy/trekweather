import { describe, expect, it } from 'vitest';
import { videoExt, videoMime, videoSize } from '../src/flyvideo';

describe('סרטון טיסה', () => {
  it('MP4 עדיף כשהדפדפן תומך בו', () => {
    expect(videoMime(() => true)).toMatch(/^video\/mp4/);
    expect(videoMime((m) => m.startsWith('video/webm'))).toMatch(/^video\/webm/);
    expect(videoMime(() => false)).toBeNull();
    expect(videoMime(() => { throw new Error('x'); })).toBeNull();
  });
  it('סיומת הקובץ לפי הסוג', () => {
    expect(videoExt('video/mp4;codecs=avc1.42E01E')).toBe('mp4');
    expect(videoExt('video/webm;codecs=vp9')).toBe('webm');
  });
  it('מידות זוגיות, רוחב עד 720, אותו יחס', () => {
    expect(videoSize(780, 1170)).toEqual({ w: 720, h: 1080 });
    expect(videoSize(701, 333)).toEqual({ w: 702, h: 334 });
    const s = videoSize(1179, 1293);
    expect(s.w).toBe(720); expect(s.h % 2).toBe(0);
    expect(videoSize(0, 0).w).toBe(720);
  });
});
