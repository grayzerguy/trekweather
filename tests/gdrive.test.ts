// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DriveError, readRecovery, RECOVERY_FILE, saveRecovery } from '../src/gdrive';

/** Drive מדומה: קובץ אחד לכל היותר בתיקיית הנתונים של האפליקציה */
function fakeDrive(opts: { status?: number } = {}) {
  const files = new Map<string, string>();
  const log: string[] = [];
  const f = (async (url: any, init: any = {}) => {
    const u = new URL(String(url)), m = init.method ?? 'GET';
    log.push(`${m} ${u.pathname}`);
    if (init.headers?.Authorization !== 'Bearer tok') return new Response('{}', { status: 401 });
    if (opts.status) return new Response('{}', { status: opts.status });
    if (m === 'GET' && u.pathname === '/drive/v3/files') {
      expect(u.searchParams.get('spaces')).toBe('appDataFolder');
      expect(u.searchParams.get('q')).toContain(RECOVERY_FILE);
      return Response.json({ files: [...files.keys()].map((id) => ({ id })) });
    }
    if (m === 'GET') { const id = u.pathname.split('/').pop()!; return files.has(id) ? new Response(files.get(id)!) : new Response('{}', { status: 404 }); }
    if (m === 'POST') {
      const body = String(init.body);
      expect(body).toContain('"parents":["appDataFolder"]');
      files.set('f1', body.split('\r\n\r\n')[2].split('\r\n')[0]);
      return Response.json({ id: 'f1' });
    }
    if (m === 'PATCH') { files.set(u.pathname.split('/').pop()!, String(init.body)); return Response.json({}); }
    return new Response('{}', { status: 400 });
  }) as typeof fetch;
  return { f, files, log };
}

describe('מפתח שחזור ב-Google Drive', () => {
  it('אין קובץ: מחזיר null, לא תקלה', async () => {
    expect(await readRecovery('tok', fakeDrive().f)).toBeNull();
  });
  it('שמירה יוצרת קובץ בתיקיית האפליקציה, וקריאה מחזירה את אותו קוד', async () => {
    const d = fakeDrive();
    await saveRecovery('tok', 'CODE-1', d.f, 1000);
    expect(d.files.size).toBe(1);
    expect(await readRecovery('tok', d.f)).toBe('CODE-1');
  });
  it('שמירה שנייה מעדכנת את אותו קובץ ואינה יוצרת כפילות', async () => {
    const d = fakeDrive();
    await saveRecovery('tok', 'CODE-1', d.f);
    await saveRecovery('tok', 'CODE-2', d.f);
    expect(d.files.size).toBe(1);
    expect(d.log.filter((l) => l.startsWith('POST')).length).toBe(1);
    expect(await readRecovery('tok', d.f)).toBe('CODE-2');
  });
  it('אישור שפג, סירוב ושגיאת שרת הם תקלות ברורות, לא "אין גיבוי"', async () => {
    await expect(readRecovery('bad', fakeDrive().f)).rejects.toThrow(/פג/);
    await expect(readRecovery('tok', fakeDrive({ status: 403 }).f)).rejects.toThrow(/403/);
    await expect(readRecovery('tok', fakeDrive({ status: 500 }).f)).rejects.toThrow(DriveError);
    await expect(saveRecovery('tok', 'x', fakeDrive({ status: 500 }).f)).rejects.toThrow(/500/);
  });
  it('קובץ פגום אינו מוחזר כקוד', async () => {
    const d = fakeDrive(); d.files.set('f1', '{"v":1}');
    await expect(readRecovery('tok', d.f)).rejects.toThrow(/אינו קריא/);
  });
  it('אין רשת: תקלה ברורה', async () => {
    await expect(readRecovery('tok', (async () => { throw new TypeError('net'); }) as any)).rejects.toThrow(/אין חיבור/);
  });
});
