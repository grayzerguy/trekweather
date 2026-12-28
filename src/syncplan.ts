/** תכנון סנכרון: משווה את המצב במכשיר, את המצב בסנכרון הקודם ואת הרשימה שבשירות, ומחליט מה לשלוח ומה למשוך. לוגיקה בלבד. */
export interface LocalEntry { hash: string; /** מתי השתנה לאחרונה במכשיר, אם ידוע */ mtime: number | null }
export interface StateEntry { hash: string; rev: number }
export interface RemoteEntry { rev: number; del: boolean }
export type Action =
  | { op: 'push'; id: string; rev: number }
  | { op: 'pushDelete'; id: string; rev: number }
  | { op: 'pull'; id: string; rev: number }
  | { op: 'applyDelete'; id: string; rev: number }
  | { op: 'forget'; id: string };

/**
 * כלל ההכרעה כשאותו פריט השתנה בשני מכשירים: השינוי המאוחר מנצח, לפי שעוני המכשירים.
 * פריט מקומי לעולם אינו נמחק רק כי הוא חסר בשירות; מחיקה דורשת סימון מחיקה מפורש.
 */
export function planSync(local: Map<string, LocalEntry>, state: Map<string, StateEntry>, remote: Map<string, RemoteEntry>, now: number): Action[] {
  const out: Action[] = [];
  for (const id of new Set([...local.keys(), ...state.keys(), ...remote.keys()])) {
    const L = local.get(id), S = state.get(id), R = remote.get(id);
    const after = (base: number, t: number | null) => Math.max(t ?? now, base + 1);
    if (L) {
      if (!R) { out.push({ op: 'push', id, rev: after(S?.rev ?? 0, L.mtime) }); continue; }
      if (!S) {
        // אותו פריט קיים בשני הצדדים בלי סנכרון קודם (למשל מכשיר חדש): הצד שבשירות גובר, אלא אם הפריט המקומי נערך אחריו
        if (L.mtime != null && L.mtime >= R.rev) out.push({ op: 'push', id, rev: after(R.rev, L.mtime) });
        else out.push(R.del ? { op: 'applyDelete', id, rev: R.rev } : { op: 'pull', id, rev: R.rev });
        continue;
      }
      const localChanged = S.hash !== L.hash, remoteChanged = R.rev !== S.rev;
      if (!localChanged && !remoteChanged) continue;
      if (localChanged && (!remoteChanged || (L.mtime ?? now) >= R.rev)) { out.push({ op: 'push', id, rev: after(R.rev, L.mtime) }); continue; }
      out.push(R.del ? { op: 'applyDelete', id, rev: R.rev } : { op: 'pull', id, rev: R.rev });
    } else if (S) {
      // נמחק במכשיר הזה מאז הסנכרון הקודם
      if (!R || R.del) out.push({ op: 'forget', id });
      else if (R.rev === S.rev) out.push({ op: 'pushDelete', id, rev: Math.max(now, R.rev + 1) });
      else out.push({ op: 'pull', id, rev: R.rev }); // נערך במכשיר אחר מאז: העריכה גוברת על המחיקה
    } else if (R && !R.del) {
      out.push({ op: 'pull', id, rev: R.rev });
    }
  }
  return out;
}
