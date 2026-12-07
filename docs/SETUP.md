# הקמה ופריסה — Stock Tracker

מסמך זה מתעדכן בכל אבן דרך. כרגע הוא מכסה את מה שנדרש ל-M0.

## 1. יצירת המאגר ב-GitHub

1. היכנס ל-GitHub ← **New repository**.
2. שם מוצע: `stock-tracker`. סוג: **Public** (ב-GitHub Free, Pages עובד רק ממאגר ציבורי).
3. **אל תסמן** "Add a README", ‏`.gitignore` או License — המאגר צריך להיות ריק.
4. בתיקיית הפרויקט במחשב (`C:\Users\shavitk\stock-tracker`) הרץ, עם שם המשתמש שלך במקום `<USER>`:

   ```
   git remote add origin https://github.com/<USER>/stock-tracker.git
   git push -u origin main
   ```

הקוד וקובצי ה-workflow יהיו ציבוריים. קובצי הנתונים האמיתיים שלך (`fixtures/stocks_2026-11-15.csv`, `fixtures/transactions_2026-11-15.csv`) מוחרגים ב-`.gitignore` ולא יעלו.

## 2. הפעלת Pages

1. במאגר: **Settings ← Pages ← Build and deployment ← Source: GitHub Actions**.
2. לשונית **Actions**: ה-workflow בשם `deploy` רץ אוטומטית אחרי ה-push. אם הוא רץ לפני שהפעלת את Pages ונכשל, פתח אותו ולחץ **Re-run all jobs**.
3. כתובת האתר: `https://<USER>.github.io/stock-tracker/`.

## 3. הפעלת עדכון המחירים

1. לשונית **Actions** ← בחר `quotes` ← **Run workflow** (ענף `main`).
2. בריצה הראשונה ה-workflow יוצר את הענף `data` עם `symbols.json` ריק ו-`quotes.json` שמכיל רק את שער הדולר.
3. מכאן הוא רץ לבד פעם בשעה (בדקה 17). לשינוי התדירות עורכים את שורת ה-`cron` ב-`.github/workflows/quotes.yml`.

## 4. יצירת טוקן

1. GitHub ← **Settings** (של המשתמש) ← **Developer settings ← Personal access tokens ← Fine-grained tokens ← Generate new token**.
2. **Repository access: Only select repositories** ← בחר רק את `stock-tracker`.
3. **Repository permissions:** ‏**Contents: Read and write**, ‏**Actions: Read and write**. שום הרשאה אחרת.
4. העתק את הטוקן והדבק אותו בשדה "טוקן" באפליקציה. הטוקן נשמר רק בדפדפן שלך.

## 5. בדיקות M0 על האתר החי

בצע במחשב (Chrome) ובטלפון (Chrome באנדרואיד):

| # | פעולה | תוצאה צפויה |
|---|---|---|
| 1 | פתח את האתר | "מנוע: sqlite-wasm/opfs-sahpool", מספר פתיחות 1 |
| 2 | סגור את הדפדפן לגמרי ופתח שוב | מספר הפתיחות עלה ב-1 (הנתונים שרדו) |
| 3 | פתח את האתר בלשונית שנייה | שתי הלשוניות עובדות; שינוי באחת מופיע בשנייה. סגירת הלשונית הראשונה לא מפריעה לשנייה |
| 4 | "בדיקת חיבור" (אחרי הזנת הטוקן) | `repoFound: true`, ‏`canWrite: true` |
| 5 | "כתיבת סימולים" | OK; בענף `data` הקובץ `symbols.json` מכיל NVDA, SPY, TEVA.TA |
| 6 | "עדכון עכשיו" | תוך דקה–שתיים מוצגים שלושת המחירים ושער הדולר |
| 7 | "קריאת מחירים" | אותו תוכן, נקרא מ-`raw.githubusercontent.com` |

## התנהגות ידועה של GitHub

- ריצות מתוזמנות עלולות להתעכב בכמה דקות.
- GitHub משבית workflows מתוזמנים במאגר ציבורי אחרי 60 יום בלי פעילות במאגר. אם המחירים מפסיקים להתעדכן: **Actions ← quotes ← Enable workflow**.
- `raw.githubusercontent.com` שומר עותק במטמון עד 5 דקות, ולכן "עדכון עכשיו" קורא דרך ה-API של GitHub.
- כל אתרי Pages של אותו משתמש חולקים את אותו origin‏ (`<USER>.github.io`), כך שאתר Pages אחר שלך יכול טכנית לקרוא את האחסון של האפליקציה. דומיין מותאם אישית מבטל זאת.
