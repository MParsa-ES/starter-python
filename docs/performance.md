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

- **Profile (ابزار و حالت: Wall-clock، `py-spy record --idle --subprocesses --duration 30 --pid 1`):** `docs/perf/profile-before.svg` (`14,995` نمونه، `0` خطا؛ سه Worker همگام Gunicorn مجموعاً `8,997` نمونه یعنی `60.0%` کل را داشتند).
  - پهن‌ترین بلوک متعلق به کد خودمان **`assess_ledger_history` (`integrations/ledger_client.py:190`)** با `8,691` نمونه (**`96.6%` زمان سه Worker** / `58.0%` کل SVG) است:
    - `socket.getaddrinfo` از طریق `LedgerClient.recent_debits` (`line 140`): `5,632` نمونه (`62.6%` زمان Workerها / `37.6%` کل) — انتظار روی DNS ناموفق برای `s2-ldg` در سه تلاش.
    - `time.sleep` برای backoff بین retryها در `LedgerClient.recent_debits` (`line 159`): `2,891` نمونه (`32.1%` زمان Workerها / `19.3%` کل).
    - ساخت مجدد `httpx.Client` و `ssl.create_default_context()` در `LedgerClient.recent_debits` (`line 133`): `116` نمونه (`1.3%` زمان Workerها / `0.8%` کل).
  - کل مسیر ذخیره‌سازی پایگاه‌داده (`with_db_retry` در `common/concurrency.py:67`) تنها `215` نمونه (**`2.4%` زمان Workerها** / `1.4%` کل) مصرف کرده است.
- **وضعیت هم‌زمان پایگاه‌داده (`pg_stat_activity`):** `6` اتصال `idle` (`ClientRead`) و تنها `1` اتصال `active` حین بار `50 req/s` — PostgreSQL عملاً بیکار بود.
- **تأیید محیط و نتایج ثبت‌شده:** متغیر `S2_LDG_BASE_URL=http://s2-ldg:8082` از `s4_rsk/.env` وارد Container شده بود در حالی که هیچ Containerای برای `s2-ldg` در `docker-compose.yaml` اجرا نیست؛ در جدول `rsk_decision_reasons` مقدار `LEDGER_UNAVAILABLE` برابر `14,983` ردیف (و `DAILY_VELOCITY_LIMIT_EXCEEDED` برابر `1,025` ردیف) بود، که باعث تبدیل همهٔ درخواست‌ها به `REVIEW` و اجرای یک `INSERT INTO rsk_manual_review_items` اضافه در هر درخواست شد.
- **EXPLAIN (ANALYZE, BUFFERS) مهم‌ترین پرس‌وجو، پیش از تغییر:**
  - در بازه‌ی امروز (۱۹ دسامبر، پس از گذشتن نیمه‌شب از زمان اجرای `seed.sql` در ۱۸ دسامبر)، `today_tehran_rows = 0` بود و اجرای سوم تنها `0.064 ms` (`shared hit=3`) زمان برد.
  - بنابراین برای بررسی واقعی روی داده‌ی پر، همان پرس‌وجو سه بار روی بازه‌ی تهران ۱۸ دسامبر (`22,088` ردیف) اجرا شد؛ اجرای اول سرد (`read=322`) برابر `1365.196 ms` و اجرای دوم گرم `0.516 ms` بود. خروجی اجرای سوم (گرم):

```text
Aggregate  (cost=803.99..804.00 rows=1 width=40) (actual time=0.282..0.283 rows=1 loops=1)
  Buffers: shared hit=506
  ->  Sort  (cost=803.97..803.98 rows=1 width=24) (actual time=0.279..0.279 rows=2 loops=1)
        Sort Key: d.entry_id
        Sort Method: quicksort  Memory: 25kB
        Buffers: shared hit=506
        ->  Nested Loop  (cost=10.06..803.96 rows=1 width=24) (actual time=0.047..0.271 rows=2 loops=1)
              Buffers: shared hit=506
              ->  Bitmap Heap Scan on rsk_velocity_debit_lines d  (cost=9.63..381.59 rows=50 width=24) (actual time=0.038..0.091 rows=100 loops=1)
                    Recheck Cond: (account_id = '00000000-0000-7000-8000-000000000042'::uuid)
                    Filter: (NOT (hashed SubPlan 1))
                    Heap Blocks: exact=100
                    Buffers: shared hit=106
                    ->  Bitmap Index Scan on rsk_velocity_debit_lines_account_id_c3791bd7  (cost=0.00..5.17 rows=100 width=0) (actual time=0.013..0.013 rows=100 loops=1)
                          Index Cond: (account_id = '00000000-0000-7000-8000-000000000042'::uuid)
                          Buffers: shared hit=3
                    SubPlan 1
                      ->  Index Only Scan using rsk_velocity_ledger_entries_reverses_entry_id_0b6a534c on rsk_velocity_ledger_entries u0  (cost=0.42..4.44 rows=1 width=16) (actual time=0.009..0.009 rows=0 loops=1)
                            Index Cond: (reverses_entry_id IS NOT NULL)
                            Heap Fetches: 0
                            Buffers: shared hit=3
              ->  Index Scan using rsk_velocity_ledger_entries_pkey on rsk_velocity_ledger_entries e  (cost=0.42..8.45 rows=1 width=16) (actual time=0.002..0.002 rows=0 loops=100)
                    Index Cond: (entry_id = d.entry_id)
                    Filter: (counts_toward_velocity AND (occurred_at >= '2026-12-17 20:30:00+00'::timestamp with time zone) AND (occurred_at < '2026-12-18 14:00:00+00'::timestamp with time zone))
                    Rows Removed by Filter: 1
                    Buffers: shared hit=400
Planning:
  Buffers: shared hit=20
Planning Time: 0.281 ms
Execution Time: 0.367 ms
```

- **pg_stat_statements، پنج پرس‌وجو با بیشترین زمان کل** (مجموع کل پنج پرس‌وجو روی `908` درخواست برابر `9,199 ms` یعنی حدود `10.1 ms` به‌ازای هر درخواست؛ پرس‌وجوی `daily_velocity_for_account` با `908` فراخوانی تنها `20 ms` کل و `0.022 ms` میانگین داشت):

| calls | total_ms | mean_ms | پرس‌وجو |
|---|---|---|---|
| 908 | 4463 | 4.915 | `INSERT INTO "risk_assessments" (...)` |
| 908 | 2117 | 2.332 | `INSERT INTO "rsk_manual_review_items" (...)` |
| 908 | 1663 | 1.832 | `INSERT INTO "rsk_decision_events" (...)` |
| 908 | 551 | 0.607 | `INSERT INTO "rsk_decision_reasons" (...)` |
| 908 | 405 | 0.446 | `INSERT INTO rsk_assessment_create_requests (...)` |

- **فرضیه درست بود؟ اگر نه، فرضیه‌ی جدید چیست؟**
  **خیر — فرضیه‌ی اولیه رد شد.** در شرایط خط مبنا، پرس‌وجوی `daily_velocity_for_account()` گلوگاه نبود (و حتی روی بازه‌ی پر ۱۸ دسامبر در حالت گرم `0.367 ms` طول کشید)؛ بلکه `96.6%` زمان Workerها صرف فراخوانی همگام و ناموفق به `S2_LDG_BASE_URL=http://s2-ldg:8082` (DNS ناموفق در سه تلاش، `time.sleep` بین retryها و ساخت مجدد `httpx.Client`) و `INSERT` اضافه‌ی صف بازبینی دستی (`LEDGER_UNAVAILABLE`) می‌شد.
  **فرضیه‌ی جدید:** اگر فراخوانی HTTP ناموفق به `s2-ldg` در محیطی که سرویس S2-LDG اجرا نیست حذف شود (از طریق خالی گذاشتن `S2_LDG_BASE_URL` در Compose محلی، مطابق توضیح بخش ۱)، زمان پاسخ از ~`290 ms` / `60s` به‌شدت افت کرده و ظرفیت سرویس به محدوده‌ی ده‌ها درخواست در ثانیه می‌رسد؛ پس از آن با دادهٔ تازه (شامل روز جاری) مشخص می‌شود آیا در نرخ `50 req/s` (یا بالاتر) گلوگاه بعدی نوشتن‌های پایگاه‌داده (`INSERT INTO risk_assessments`)، خواندن ۵۰۶ صفحه در `daily_velocity_for_account`، یا تعداد Workerها است.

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