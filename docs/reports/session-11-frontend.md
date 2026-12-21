# جلسه ۱۱ — عملکرد فرانت‌اند S4-RSK

## ۵. فرانت‌اند

| مورد | پیش | پس |
|---|---|---|
| حجم Bundle اصلی (gzip، کیلوبایت) | 87.54 | 73.54 |
| امتیاز Performance در Lighthouse (Mobile) | 92 | 92 |
| فهرست طولانی با Cursor | تاریخچهٔ تصمیم‌ها | `/history`، هر بار حداکثر ۵۰ ردیف با Load more |
| درخواست زنجیره‌ای حذف‌شده | دو درخواست مستقل در `/health` | صفر؛ اجرای موازی `/health` و `/ready` حفظ شد |

[گزارش و شواهد فرانت‌اند](./session-11-frontend.md) · Waterfall در DevTools: [پیش](../perf/frontend/waterfall-before.png) و [پس](../perf/frontend/waterfall-after.png)

## چه چیزی تغییر کرد؟

برای نمایش `/health` نیازی به کد همهٔ صفحات نیست. در مقایسه با `8fbc0b9`، صفحهٔ سلامت همچنان مستقیم بارگذاری می‌شود، اما `App.tsx` کد ۹ صفحهٔ دیگر را با `React.lazy` و `Suspense` هنگام نیاز می‌گیرد. در عوض، نخستین بازدید از صفحهٔ فرعی ممکن است منتظر دریافت فایل آن بماند. در صورت شکست بارگذاری، کاربر می‌تواند صفحه را دوباره بارگذاری کند.

در خروجی `npm run build`، فایل ورودی از `index-CbnsMiOE.js` به `index-DPT5KXMj.js` تغییر کرد. حجم خام از 299.55 به 234.94 kB رسید و حجم gzip **14.00 kB (15.99٪)** کمتر شد. این مقایسه فقط مربوط به فایل ورودی است، نه مجموع فایل‌های همهٔ مسیرها یا حجم انتقال واقعی شبکه.

![خروجی ساخت پیش از تغییر](../perf/frontend/bundle-before.png)
![خروجی ساخت پس از تغییر](../perf/frontend/bundle-after.png)

## Lighthouse Mobile و شبکه

محیط: پیش‌نمایش production در `http://localhost:5173/health`، سرویس در `http://localhost:8084`. در گزارش دستی Lighthouse 13.5.0، مقادیر نمایشی هر دو نسخه یکسان بود: Performance برابر 92، ‏FCP و Speed Index برابر 1.4 s، ‏LCP برابر 1.9 s، ‏TBT برابر 0 ms و CLS برابر 0.164. کاهش حجم ورودی به افزایش امتیاز منجر نشد و جابه‌جایی چیدمان همچنان قابل بهبود است.

![Lighthouse پیش از تغییر](../perf/frontend/lighthouse-before.png)
![Lighthouse پس از تغییر](../perf/frontend/lighthouse-after.png)

در HAR هر دو نسخه، درخواست‌های API به `/health` و `/ready` در یک میلی‌ثانیهٔ ثبت‌شده آغاز شدند و هر دو پاسخ 200 داشتند. برای جلوگیری از ایجاد وابستگی در آینده، تست `App.test.tsx` پاسخ health را معطل نگه می‌دارد و نمایش نتیجهٔ ready را بررسی می‌کند.

![Waterfall واقعی پیش از تغییر](../perf/frontend/waterfall-before.png)
![Waterfall واقعی پس از تغییر](../perf/frontend/waterfall-after.png)

### اجرای خودکار مستقل

[خروجی ابزار و نمودارهای شبکه](../perf/frontend/results.md) مربوط به Lighthouse 12.8.2 و اجرای دوم از دو بار پیمایش هر نسخه است. امتیاز 92، ‏TBT برابر 0 ms و CLS برابر 0.1651 در هر دو ثبت شد. LCP از 1843 به 1696 ms رسید؛ یک نمونهٔ منتخب برای نتیجه‌گیری دربارهٔ بهبود پایدار کافی نیست. اعداد gzip ابزار (86.69 و 72.79 kB) حاصل `gzipSync` در Node هستند؛ جدول اصلی فقط از ستون gzip خروجی Vite استفاده می‌کند.

نمودارهای [پیش](../perf/frontend/before.svg) و [پس](../perf/frontend/after.svg) از رکوردهای شبکه ساخته شده‌اند و جای تصاویر DevTools را نمی‌گیرند. پیش از تغییر، ready در 132.5 ms و پیش از پایان health در 155.2 ms آغاز شد؛ پس از تغییر نیز شروع ready در 124.5 ms پیش از پایان health در 138.0 ms بود.

## صفحه‌بندی و اعتبارسنجی

در تاریخچهٔ تصمیم‌ها (GEN-09)، صفحه‌بندی مبتنی بر Cursor از قبل وجود داشت. تست `HistoryPage.test.tsx` بررسی می‌کند که درخواست بعدی تا انتخاب Load more ارسال نشود، `next_cursor` به‌عنوان `cursor` فرستاده شود، نتایج به ردیف‌های قبلی افزوده شوند و با پایان صفحات امکان بارگذاری بیشتر متوقف شود.

ساخت TypeScript و Vite موفق بود. هر ۶۴ تست در ۱۵ فایل گذشت. `oxlint` خطایی نداشت و یک هشدار `react(set-state-in-effect)` در `DeliveriesPage.tsx:72` داد؛ این فایل در تغییر حاضر دست نخورده است.

![نتیجهٔ آزمون‌ها](../perf/frontend/tests-after.png)

## بازتولید

از ریشهٔ پروژه با وابستگی‌های قفل‌شده، Node 22.12+ و Chrome، در حالی که پورت 5173 آزاد، سرویس و پایگاه داده آماده و شناسهٔ `8fbc0b9` در Git محلی موجود است:

```powershell
cd frontend
npm ci
npm run lint
npm run build
npm test
node session11-perf.mjs
```

ابزار برای نسخهٔ پیشین فقط `App.tsx` را در حافظه از Git می‌خواند. اجرای کامل، `results.md` و دو SVG را بازنویسی می‌کند؛ برای مقایسهٔ حجم بدون بازنویسی شواهد از `node session11-perf.mjs --bundle-only` استفاده کنید. برای ثبت دستی، هر نسخه را جداگانه با `npm run build` و `npm run preview -- --port 5173 --strictPort` اجرا کنید. در `/health` با تنظیمات یکسان، Lighthouse را در حالت Mobile / Navigation اجرا کنید و در Network با Disable cache پس از بارگذاری مجدد، ستون Waterfall را ثبت کنید.
