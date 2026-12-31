/** נתוני סיכום של הקלטה: חישוב בלבד, בלי מסך. */
import { fmt, km } from './dom';
import { trackStats, type Track, type TrackStats } from './nav';
import { fmtDuration } from './tz';

export interface SummaryStats { distanceM: number; elapsedMs: number; movingMs: number; ascentM: number | null; descentM: number | null; avgKmh: number | null }

/** נתוני הסיכום. העלייה והירידה מגובה ה-GPS, עם סף של 10 מ' נגד רעש, כמו בשאר האפליקציה. */
export function summaryStats(track: Track, st: TrackStats = trackStats(track)): SummaryStats {
  let descent = 0, ref: number | null = null;
  for (const e of track.ele) {
    if (e == null) continue;
    if (ref == null) ref = e;
    else if (ref - e >= 10) { descent += ref - e; ref = e; }
    else if (e - ref >= 10) ref = e;
  }
  return {
    distanceM: st.distanceM, elapsedMs: st.elapsedMs, movingMs: st.movingMs, ascentM: st.ascentM,
    descentM: st.ascentM == null ? null : Math.round(descent),
    avgKmh: st.movingMs > 60000 ? st.distanceM / 1000 / (st.movingMs / 3600000) : null,
  };
}

/** שורות הנתונים, כפי שהן מופיעות במסך ובתמונת הסיכום */
export function statLines(s: SummaryStats): [string, string][] {
  const out: [string, string][] = [['מרחק', `${km(s.distanceM)} ק"מ`], ['זמן כולל', fmtDuration(s.elapsedMs)]];
  if (s.movingMs > 0) out.push(['זמן בתנועה', fmtDuration(s.movingMs)]);
  if (s.avgKmh != null) out.push(['קצב בתנועה', `${s.avgKmh.toFixed(1)} קמ"ש`]);
  if (s.ascentM != null) out.push(['עלייה', `${fmt(s.ascentM)} מ'`]);
  if (s.descentM != null) out.push(['ירידה', `${fmt(s.descentM)} מ'`]);
  return out;
}

