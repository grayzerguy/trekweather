import { describe, expect, it } from 'vitest';
import { fetchPhotos, isWikiUrl, parseArticles, parsePhotos, photosUrl, plain, WikiError } from '../src/wiki';
import { validPoints } from '../src/mypoints';

const photoJson = { query: { pages: {
  1: { title: 'File:Far.jpg', coordinates: [{ lat: 30.73, lon: 34.92 }], imageinfo: [{ thumburl: 'https://upload.wikimedia.org/a/far.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:Far.jpg', extmetadata: { Artist: { value: '<a href="x">Dana</a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } } }] },
  2: { title: 'File:Near.jpeg', coordinates: [{ lat: 30.7249, lon: 34.9131 }], imageinfo: [{ thumburl: 'https://thumb.wikimedia.org/a/near.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:Near.jpeg', extmetadata: {} }] },
  3: { title: 'File:Evil.jpg', imageinfo: [{ thumburl: 'https://evil.example/x.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:Evil.jpg' }] },
  4: { title: 'File:Doc.pdf', imageinfo: [{ thumburl: 'https://upload.wikimedia.org/a/doc.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:Doc.pdf' }] },
} } };

describe('תמונות ותיאור מוויקימדיה', () => {
  it('מקבל רק כתובות https של ויקימדיה', () => {
    expect(isWikiUrl('https://upload.wikimedia.org/x.jpg')).toBe(true);
    expect(isWikiUrl('https://he.wikipedia.org/wiki/X')).toBe(true);
    expect(isWikiUrl('http://upload.wikimedia.org/x.jpg')).toBe(false);
    expect(isWikiUrl('https://wikimedia.org.evil.example/x.jpg')).toBe(false);
    expect(isWikiUrl('javascript:alert(1)')).toBe(false);
    expect(isWikiUrl(null)).toBe(false);
  });
  it('מנקה HTML משם היוצר', () => {
    expect(plain('<a href="x">Dana</a> <script>1</script>')).toBe('Dana 1');
    expect(plain(undefined)).toBe('');
  });
  it('ממיין תמונות לפי קרבה, מסנן כתובות זרות וקבצים שאינם תמונה, ואינו ממציא יוצר', () => {
    const p = parsePhotos(photoJson, 30.7248, 34.9131);
    expect(p.map((x) => x.title)).toEqual(['Near', 'Far']);
    expect(p[0].author).toBe('יוצר לא צוין');
    expect(p[1].author).toBe('Dana');
    expect(p[1].license).toBe('CC BY-SA 4.0');
    expect(p[0].distM).toBeLessThan(50);
  });
  it('תשובה ריקה או משובשת מחזירה רשימה ריקה', () => {
    expect(parsePhotos({}, 0, 0)).toEqual([]);
    expect(parsePhotos(null, 0, 0)).toEqual([]);
    expect(parseArticles({ query: { pages: { 1: { title: 'X', fullurl: 'https://evil.example/' , coordinates: [{ lat: 0, lon: 0 }] } } } }, 0, 0)).toEqual([]);
  });
  it('ערכים ממוינים לפי קרבה', () => {
    const a = parseArticles({ query: { pages: {
      1: { title: 'רחוק', fullurl: 'https://he.wikipedia.org/wiki/A', extract: 'א', coordinates: [{ lat: 30.8, lon: 34.9 }] },
      2: { title: 'קרוב', fullurl: 'https://he.wikipedia.org/wiki/B', extract: 'ב', coordinates: [{ lat: 30.725, lon: 34.913 }] } } } }, 30.7248, 34.9131);
    expect(a.map((x) => x.title)).toEqual(['קרוב', 'רחוק']);
  });
  it('הגבלת קצב ותקלה מוצגות כתקלה, לא כ"אין תמונות"', async () => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await expect(fetchPhotos(30, 34, 300, (async () => new Response('x', { status: 429 })) as any)).rejects.toThrow(WikiError);
    await expect(fetchPhotos(30, 34, 300, (async () => { throw new Error('net'); }) as any)).rejects.toThrow(WikiError);
    await expect(fetchPhotos(30, 34, 300, (async () => new Response('<html>', { status: 200 })) as any)).rejects.toThrow(WikiError);
    expect(photosUrl(30.72481234, 34.9131, 300)).toContain('ggscoord=30.72481%7C34.91310');
  });
});

describe('נקודות אישיות', () => {
  it('מסנן רשומות פגומות ומקצר שדות', () => {
    const v = validPoints([{ id: 'a', name: 'x'.repeat(200), lat: 31, lon: 35, note: 5 }, { id: 'b', name: 'y', lat: 131, lon: 35 }, null, { name: 'z', lat: 1, lon: 1 }]);
    expect(v).toHaveLength(1);
    expect(v[0].name).toHaveLength(80);
    expect(v[0].note).toBe('');
    expect(validPoints('x')).toEqual([]);
  });
});
