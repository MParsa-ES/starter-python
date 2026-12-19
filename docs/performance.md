## ۱. الزام و شرایط آزمون

| مورد | مقدار |
|---|---|
| الزام (شناسه و متن) | `RSK-NFR-01`: زمان پاسخ ارزیابی در صدک ۹۵ کمتر از ۲۰۰ میلی‌ثانیه |
| Endpoint | `POST /api/v1/risk-assessments` |
| نرخ درخواست و مدت | ۵۰ درخواست در ثانیه (`RATE=50`)، ۳ دقیقه اندازه‌گیری پس از ۳۰ ثانیه گرم‌کردن، با فاصله‌ی `COOL_DOWN=90` ثانیه بین اجراها |
| Threshold در k6 | `p(95)<200` (`P95_MS=200`) |
| حجم داده | `1,000,000` ردیف در `rsk_velocity_ledger_entries` و `1,000,000` ردیف در `rsk_velocity_debit_lines` روی `10,000` حساب در ۳۰ روز اخیر + ۱ قانون فعال `AMOUNT_LIMIT` با سقف سرعت روزانه (`perf/seed.sql`) |
| منابع | `s4-rsk`: `cpus: "2"`, `mem_limit: 1g`؛ `s4-rsk-db`: `cpus: "2"`, `mem_limit: 1g` (`shared_preload_libraries=pg_stat_statements`) |
| ماشین | ماشین مجازی `Linux 7.0.0-48-generic x86_64` (۸ هسته، ۱۶ گیگابایت RAM) روی میزبان `Intel Core i5-12400` با ۳۲ گیگابایت RAM |
| همسایه‌ها | ندارد (آدرس HTTP سرویس S2-LDG در محیط آزمون تنظیم نشده؛ تاریخچه‌ی سرعت از جداول محلی `EntryPosted` خوانده می‌شود) |
| دستور اجرا | `COOL_DOWN=90 AUTH_USER=s3-service AUTH_PASS=pass bash perf/run.sh k6/post.js 3 -e NAME=baseline -e BASE_URL=http://s4-rsk:8084/api/v1 -e PATH_TEMPLATE=/risk-assessments -e BODY=data/body.json -e IDS=data/ids.txt -e RATE=50 -e P95_MS=200` |

## ۲. خط مبنا (پیش از هر تغییر)

| متریک | اجرای ۱ | اجرای ۲ | اجرای ۳ | میانه |
|---|---|---|---|---|
| p50 (ms) | 49803.7 | 52919.4 | 51773.9 | 51773.9 |
| p95 (ms) | 60000.6 | 60000.8 | 60000.3 | 60000.6 |
| p99 (ms) | 60001.0 | 60001.0 | 60000.9 | 60001.0 |
| Throughput (req/s) | 11.0 | 9.7 | 10.4 | 10.4 |
| نرخ خطا | 15.26% | 25.74% | 9.43% | 15.26% |
| dropped_iterations | 6859 | 7052 | 7003 | 7003 |

یادداشت: در اجرای کوتاه اولیه (`dryrun`، نرخ `5 req/s`، `WARMUP=5s`، `DURATION=10s`) با خطای `0.00%` و `dropped=0`، مقدار `p50=290.7 ms` و `p95=412.7 ms` ثبت شد؛ بنابراین سرویس پیش از رسیدن به نرخ `50 req/s` هم از سقف ۲۰۰ میلی‌ثانیه عبور می‌کند و در نرخ ۵۰ با سقف حدود ۱۰ درخواست در ثانیه اشباع شده و به Timeout پیش‌فرض ۶۰ ثانیه‌ای k6 می‌خورد. در داشبورد Grafana نیز خطای `5xx` سرور `0%` بود و افت/گسستگی نمودار در اوج هر اجرا ناشی از اشباع کامل Workerها و عقب‌ماندن/Timeout شدن Scrape متریک‌ها است (اعداد دقیق از k6 خوانده شده‌اند).

فایل‌های خروجی خام: `perf/results/baseline-20261218-135734.json`، `perf/results/baseline-20261218-140305.json`، `perf/results/baseline-20261218-140836.json`

تصویر داشبورد Grafana حین خط مبنا: `docs/perf/dashboard-before.png`

## ۳. فرضیه (پیش از تغییر، در Commit جدا)

- **فکر می‌کنیم زمان کجا می‌رود:** بخش عمده‌ی زمان هر درخواست `POST /api/v1/risk-assessments` احتمالاً در پرس‌وجوی تجمیعی `daily_velocity_for_account()` روی جداول یک‌میلیون‌ردیفی `rsk_velocity_debit_lines` و `rsk_velocity_ledger_entries` (و انتظار صف در ۳ Worker همگام Gunicorn برای پاسخ PostgreSQL) مصرف می‌شود.
- **چرا (چه چیزی در کد یا داده این را نشان می‌دهد):**
  1. در `s4_rsk/assessments/ledger_events.py`، این تابع علاوه بر Join روی `entry_id` و فیلتر بازه‌ی زمانی `occurred_at` (که برای یک روز حدود ۱/۳۰ داده‌های ۳۰روزه یعنی نزدیک به ۳۳ هزار ردیف را در بر می‌گیرد)، زیرپرس‌وجوی `.exclude(entry_id__in=reversed_entry_ids)` را روی `rsk_velocity_ledger_entries` اجرا می‌کند.
  2. در `s4_rsk/assessments/models.py` تنها Indexهای تک‌ستونه (`account_id`، `occurred_at`، `reverses_entry_id`) تعریف شده‌اند و Index ترکیبی یا جزئی (مثلاً برای `reverses_entry_id WHERE reverses_entry_id IS NOT NULL` یا پوشش فیلترها روی جداول سرعت) وجود ندارد.
  3. در `dryrun` با نرخ پایین `5 req/s` (بدون صف)، `p50=290.7 ms` ثبت شد؛ با ۳ Worker همگام Gunicorn، سقف نظری تقریبی `3 * (1000 / 290.7) ≈ 10.3 req/s` است که بسیار نزدیک به میانه Throughput خط مبنا (`10.4 req/s`) است.
  4. به‌عنوان عوامل ثانویه، هر درخواست `list_active_rules()`، بررسی اولیه‌ی `AssessmentCreateRequest`، بررسی عضویت گروه در `IsPaymentService` و چندین `INSERT` (شامل `RiskAssessment`، `DecisionReason` و `DecisionEvent`) را هم انجام می‌دهد، اما احتمالاً سهم این موارد در مقایسه با پرس‌وجوی جداول یک‌میلیون‌ردیفی کوچک‌تر است.
- **اگر درست باشد، Profile و EXPLAIN چه چیزی نشان خواهند داد:**
  - در Flame Graph حالت Wall-clock (`py-spy --idle --subprocesses`)، انتظار روی خواندن پاسخ PostgreSQL داخل `daily_velocity_for_account` احتمالاً پهن‌ترین بلوک متعلق به کد خودمان خواهد بود.
  - در `pg_stat_statements`، پرس‌وجوی تجمیعی `COUNT(DISTINCT ...), SUM(...)` روی `rsk_velocity_debit_lines` احتمالاً بیشترین `total_exec_time` و `mean_exec_time` ده‌ها تا چند صد میلی‌ثانیه‌ای دارد (اگر به‌جای آن تعداد `calls` بسیار بالا با زمان کم دیده شود، نشانه‌ی N+1 در مسیر دیگری است).
  - در `EXPLAIN (ANALYZE, BUFFERS)`، انتظار می‌رود `Seq Scan`، `Bitmap Heap Scan` یا `SubPlan` پرهزینه روی `rsk_velocity_ledger_entries` یا `rsk_velocity_debit_lines` با تعداد بالای صفحات خوانده‌شده (`shared hit` / `read`) و `Rows Removed by Filter` دیده شود.

## ۴. شواهد

- Profile (ابزار و حالت: CPU یا Wall-clock): `docs/perf/profile-before.svg`. پهن‌ترین بلوک مال کد خودمان:
- EXPLAIN (ANALYZE, BUFFERS) مهم‌ترین پرس‌وجو، پیش از تغییر:

- pg_stat_statements، پنج پرس‌وجو با بیشترین زمان کل:

| calls | total_ms | mean_ms | پرس‌وجو |
|---|---|---|---|
| | | | |

- فرضیه درست بود؟ اگر نه، فرضیه‌ی جدید چیست؟

## ۵. بهبود (فقط یکی)

- تغییر:
- چرا این و نه گزینه‌های دیگر:
- هزینه‌اش:
- اگر Cache است: کلید، TTL، رخداد بی‌اعتبارسازی، و چه داده‌ای عمداً Cache نمی‌شود:

## ۶. پیش و پس (همان اسکریپت، همان داده، همان ماشین)

| متریک (میانه‌ی سه اجرا) | پیش | پس | تغییر |
|---|---|---|---|
| p50 (ms) | | | |
| p95 (ms) | | | |
| p99 (ms) | | | |
| Throughput (req/s) | | | |
| نرخ خطا | | | |

EXPLAIN یا Profile پس از تغییر:

تست‌های هم‌زمانی جلسه‌ی ۱۰ پس از تغییر:

## ۷. وضعیت الزام

<برآورده شد / برآورده نشد>