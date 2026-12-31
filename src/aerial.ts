import { h } from './dom';

/**
 * קישור לתצלום האוויר של GovMap בנקודה נתונה, לפי "פונקציות URL" שבתיעוד הרשמי שלהם:
 * c = קו אורך,קו רוחב (WGS84), z = רמת פירוט 0 עד 10, b=1 = תצלום אוויר.
 * זהו קישור רגיל לאתר שלהם. האפליקציה אינה מושכת מהם אריחים או נתונים.
 * מחוץ לתחום ש-GovMap מקבל (קו אורך 34 עד 36, קו רוחב 29.4 עד 33.4) מוחזר null.
 */
export function govmapAerialUrl(lat: number, lon: number, zoom: number): string | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lon < 34 || lon > 36 || lat < 29.4 || lat > 33.4) return null;
  // רמות הפירוט של GovMap אינן מתועדות כקנה מידה מדויק. ההמרה מזום המפה שלנו היא הערכה: בערך אותו שטח על המסך.
  const z = Math.max(0, Math.min(10, Math.round((Number.isFinite(zoom) ? zoom : 14) - 8.3)));
  return `https://www.govmap.gov.il/?c=${lon.toFixed(5)},${lat.toFixed(5)}&z=${z}&b=1`;
}

/** כפתור שפותח את תצלום האוויר של GovMap במרכז המפה הנוכחי. */
export function aerialButton(view: () => { lat: number; lon: number; zoom: number } | null): HTMLElement {
  const note = h('div', { class: 'muted small', role: 'status' });
  const btn = h('button', {
    class: 'block', onclick: () => {
      const v = view();
      const url = v ? govmapAerialUrl(v.lat, v.lon, v.zoom) : null;
      if (!url) { note.textContent = 'תצלום האוויר של GovMap מכסה את ישראל בלבד, והמפה כרגע מחוץ לתחום.'; return; }
      note.textContent = '';
      window.open(url, '_blank', 'noopener');
    },
  }, 'תצלום אוויר ב-GovMap (נפתח באתר שלהם, דורש רשת)');
  return h('div', { style: 'margin-bottom:8px' }, btn, note);
}
