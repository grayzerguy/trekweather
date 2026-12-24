# שירות האזהרות של TrekWeather

Cloudflare Worker שקורא כל 10 דקות את אזהרות השירות המטאורולוגי ואת מבזקי רשות הטבע והגנים, שולח פוש דרך ntfy, ומגיש לאפליקציה את המצב האחרון.

## התקנה

1. **צור שני ערכים אקראיים.** באפליקציה: הגדרות ← "שירות האזהרות" ← "צור מפתחות אקראיים". אלה `NTFY_TOPIC` ו-`APP_KEY`.
2. **חבר את ה-repo.** בלוח הבקרה של Cloudflare: Workers & Pages ← Create application ← GitHub ← בחר את ה-repo.
   - שם הפרויקט: `trekweather-alerts` (חייב להיות זהה לשם שב-`wrangler.toml`).
   - Root directory: `worker`
   - Deploy command: `npx wrangler deploy`
3. **הזן את הסודות.** ב-Worker: Settings ← Variables and Secrets ← Add, מסוג Secret: `NTFY_TOPIC` ו-`APP_KEY`.
4. **התקן את ntfy בטלפון** והירשם לנושא ששמו הוא הערך של `NTFY_TOPIC`.
5. **חבר את האפליקציה.** הגדרות ← "שירות האזהרות": כתובת ה-Worker (`https://trekweather-alerts.<חשבון>.workers.dev`) וה-`APP_KEY`. לחץ "שמור ובדוק חיבור" ואז "שלח פוש בדיקה".

## הגדרות (ב-`wrangler.toml`)

| משתנה | ברירת מחדל | משמעות |
|---|---|---|
| `PUSH_AREAS` | `south,center,north,country` | האזורים שעליהם נשלח פוש |
| `PUSH_TYPES` | `flood,storm,general` | סוגי האזהרות. קיימים גם `fire`, `visibility`, `sea` |
| `DAILY_TEST_HOUR` | `7` | שעת פוש הבדיקה היומי, שעון ישראל |
| `ALLOWED_ORIGIN` | כתובת האפליקציה | מי רשאי לקרוא את `/alerts` מדפדפן |

## מגבלות המסלול החינמי (נבדק בתיעוד של Cloudflare, 12.2026)

- 100,000 בקשות ביום, 10 אלפיות שנייה CPU לריצה, 50 בקשות יוצאות לריצה, 5 Cron Triggers לחשבון.
- KV: 1,000 כתיבות ביום. השירות כותב פעם בריצה, כלומר 144 ביום.

## בדיקות

הבדיקות רצות מה-repo הראשי (`npm test`), מול רשת מדומה: `tests/alerts.test.ts`.
