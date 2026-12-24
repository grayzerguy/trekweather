# TrekWeather

אפליקציית טיולים ומזג אוויר אישית: PWA בעברית, לשימוש אישי ולא מסחרי.

**מצב: שלב 1 מתוך 5 (מסלול ותחזית).** אופליין, אזהרות בישראל, תכנון חכם, רדאר וחירום ייבנו בשלבים הבאים.

## מה יש בשלב 1

- טעינת GPX מהטלפון (track, route, waypoints, כמה מקטעים), עם קריאת XML בטוחה.
- מפה, פרופיל גובה, אורך, עלייה וירידה. גבהים חסרים מושלמים, ורעשי GPS מוחלקים.
- תכנון: תאריך ושעת יציאה, קצב, הפסקות ולינה. ברירת מחדל 4 קמ"ש ועוד שעה לכל 600 מ' עלייה, וכיול מטיול קודם.
- תחזית מ-Open-Meteo כל 2 ק"מ בערך ובפסגות, לפי שעת ההגעה והגובה, בהשוואת ECMWF, GFS ו-ICON.
- בפסגות מעל 1,500 מ': רוח וטמפרטורה מאינטרפולציה של שכבות לחץ לפי geopotential height, וקו האפס.
- צביעת המסלול לפי סיכון ומשפט סיכום אחד. ספי הסיכון ומקורותיהם במסך ההגדרות.

## פרטיות

אין שרת ואין חשבון. המסלולים נשמרים רק בטלפון (IndexedDB), עם ייצוא וייבוא לגיבוי. ב-repo אין מיקומים, קובצי GPX או סודות.
כדי לקבל תחזית ומפה נשלחות קואורדינטות של נקודות לאורך המסלול ל-Open-Meteo ול-OpenFreeMap.

## פיתוח

```
npm install
npm test        # בדיקות אוטומטיות
npm run dev     # שרת פיתוח
npm run build   # בנייה ל-dist
```

הפריסה ל-GitHub Pages נעשית ב-GitHub Actions בכל דחיפה ל-main (Settings → Pages → Source: GitHub Actions).

## קרדיטים

- תחזית: [Weather data by Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0), מודלים ECMWF IFS, NOAA GFS, DWD ICON. גבהים: Copernicus DEM GLO-90.
- מפה: [OpenFreeMap](https://openfreemap.org) © [OpenMapTiles](https://www.openmaptiles.org/), נתונים מ-[OpenStreetMap](https://www.openstreetmap.org/copyright).
- [MapLibre GL JS](https://maplibre.org/), tz-lookup.

התחזית היא הערכה ואינה תחליף לשיקול דעת, לאזהרות רשמיות ולבדיקה בשטח.
