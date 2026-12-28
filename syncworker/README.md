# trekweather-sync

Worker נפרד לסנכרון מוצפן בין המכשירים של אותו משתמש. שומר ב-KV רק חבילות מוצפנות. ההגדרה והמגבלות: [docs/sync.md](../docs/sync.md).

הסוד היחיד, `SYNC_TOKEN`, מוזן בלוח הבקרה של Cloudflare כ-Secret ואינו ב-repo.
