# بخش‌های بحرانی — سرویس S4-RSK (Risk & Fraud Decisioning)

> این سند هم‌زمان با پیاده‌سازی، تست‌های هم‌زمانی و آزمون دو نمونه تکمیل شده است.

---

## بخش بحرانی ۱: قانون سرعت و شمارنده‌ی برداشت از رخداد `EntryPosted`

**قاعده‌ی سند پروژه:** `RSK-FR-04`: «بیش از پنج برداشت در ده دقیقه از یک حساب منجر به REVIEW می‌شود.»
در معماری سرویس S4-RSK (پیاده‌سازی‌شده در جلسه‌ی ۹)، تاریخچه و شمارنده‌ی سرعت برداشت هر حساب از مصرف رخدادهای `EntryPosted` سرویس دفترکل (S2-LDG) در RabbitMQ ساخته می‌شود و در ارزیابی قواعد سرعت (`max_daily_count` و `max_daily_amount`) استفاده می‌گردد. مطابق جدول بخش ۱ تمرین برای S4، وقتی شمارنده از رخداد `EntryPosted` ساخته می‌شود، سناریوی هم‌زمانی پردازش ۲۰ رخداد متفاوت هم‌زمان برای یک حساب (و همچنین تحویل تکراری/متعارض هم‌زمان) است تا شمارنده دقیقاً ۲۰ باشد و هیچ رخدادی گم یا دوبار شمارش نشود.

**منبع مشترک:**
- جدول `rsk_processed_ledger_events` (کلید اصلی `event_id` — صندوق ورودی ماندگار برای تحویل دست‌کم یک‌باره)
- جدول `rsk_velocity_ledger_entries` (کلید اصلی `entry_id`)
- جدول `rsk_velocity_debit_lines` (خطوط برداشت هر `account_id` با قید یکتایی `(entry_id, line_number)`)
- ردیف مشترک وضعیت مصرف‌کننده در `rsk_velocity_consumer_state` (`consumer = 'risk.velocity-counters'`)

**Invariant به زبان پایگاه‌داده:**
1. پس از پردازش هم‌زمان ۲۰ رخداد `EntryPosted` متفاوت و معتبر برای حساب `X` (هر کدام با یک خط `DEBIT` و بدون `REVERSAL`)، تعداد سندهای برداشت شمارش‌شده برای حساب `X` دقیقاً ۲۰ است:
   ```sql
   SELECT COUNT(DISTINCT d.entry_id) AS debit_count, COALESCE(SUM(d.amount), 0) AS debit_amount
     FROM rsk_velocity_debit_lines d
     JOIN rsk_velocity_ledger_entries e ON e.entry_id = d.entry_id
    WHERE d.account_id = '<account_id>'
      AND e.counts_toward_velocity = TRUE
      AND NOT EXISTS (
          SELECT 1 FROM rsk_velocity_ledger_entries r
           WHERE r.reverses_entry_id = e.entry_id
      );
   ```
2. هر `event_id` حداکثر یک بار در `rsk_processed_ledger_events` و هر `entry_id` حداکثر یک بار در `rsk_velocity_ledger_entries` ثبت می‌شود؛ دو رخداد هم‌زمان با `event_id` متفاوت و `entry_id` یکسان هرگز خطای مدیریت‌نشده‌ی `IntegrityError (23505)` تولید نمی‌کنند (باید `InvalidLedgerEvent` داده و پیام نامعتبر به DLQ برود).
3. دو نمونه‌ی هم‌زمان از Consumer (`s4-rsk-velocity-consumer` و `s4-rsk-velocity-consumer-2`) می‌توانند بدون خطای `exclusive` از صف `risk.velocity-counters` بخوانند و وضعیت `rsk_velocity_consumer_state` را به‌صورت اتمیک به‌روزرسانی کنند.

**سناریوی Race:**

الف) الگوی Check-then-Act در `process_entry_posted` (`s4_rsk/assessments/ledger_events.py`) هنگام رسیدن دو رخداد هم‌زمان با `event_id` متفاوت ولی `entry_id` یکسان (و رقابت روی `VelocityConsumerState`):

| زمان | مصرف‌کننده A (`event_id = E1`, `entry_id = X`) | مصرف‌کننده B (`event_id = E2`, `entry_id = X`) |
|---|---|---|
| t1 | `BEGIN`; `ProcessedLedgerEvent` برای `E1` درج می‌شود | `BEGIN`; `ProcessedLedgerEvent` برای `E2` درج می‌شود |
| t2 | `SELECT EXISTS (... WHERE entry_id = X)` ← `False` | `SELECT EXISTS (... WHERE entry_id = X)` ← `False` |
| t3 | `INSERT INTO rsk_velocity_ledger_entries (entry_id = X, ...)` و `COMMIT` | `INSERT INTO rsk_velocity_ledger_entries (entry_id = X, ...)` ← منتظر قفل ایندکس PK می‌ماند |
| t4 | تمام و ACK به RabbitMQ | پس از Commit تراکنش A، با خطای خام PostgreSQL `23505` (`IntegrityError`) می‌شکند؛ Consumer پیام را `requeue=True` کرده و وارد حلقه‌ی تکرار بی‌نهایت می‌شود به‌جای ارسال به DLQ |

ب) رقابت در اتصال دو نمونه Consumer (`consume_entryposted.py`): به دلیل `exclusive=True` در `basic_consume`، نمونه‌ی دوم هنگام شروع به کار با `RESOURCE_LOCKED` رد می‌شود و `mark_broker_disconnected()` را روی ردیف مشترک `rsk_velocity_consumer_state` می‌نویسد که وضعیت کامل‌بودن داده‌ی سرعت را برای کل سرویس خراب می‌کند.

**تست:**
- فایل: `s4_rsk/assessments/test_concurrency.py`
- تست‌ها:
  - `test_twenty_concurrent_entry_posted_events_yield_exact_velocity_count` (۲۰ ترد هم‌زمان پشت `Barrier(20)` روی PostgreSQL واقعی، ۱۰ تکرار در CI و ۲۰ تکرار محلی؛ نتیجه‌ی مورد انتظار: شمارنده‌ی `daily_velocity_for_account` دقیقاً `20` و مجموع مبلغ دقیقاً `20 * amount`)
  - `test_concurrent_duplicate_event_id_counted_once` (۱۰ تحویل هم‌زمان با یک `event_id` پشت `Barrier(10)`؛ دقیقاً ۱ بار `True`، ۹ بار `False` و شمارنده دقیقاً `1`)
  - `test_concurrent_conflicting_entry_id_raises_invalid_ledger_event` (۱۰ رخداد هم‌زمان با `event_id` متفاوت و `entry_id` یکسان؛ دقیقاً ۱ موفق، ۹ بار `InvalidLedgerEvent` و صفر `IntegrityError` خام)

**اجرای قرمز پیش از رفع:**
- کامیت قرمز: `1a8fa67` (`test(session-10): add red concurrency tests for EntryPosted velocity ingestion`)
- خروجی اجرای محلی روی PostgreSQL 16 پیش از رفع:
  `FAILED assessments/test_concurrency.py::test_concurrent_conflicting_entry_id_raises_invalid_ledger_event — django.db.utils.IntegrityError: duplicate key value violates unique constraint "rsk_velocity_ledger_entries_pkey"` (در الگوی Check-then-Act، چندین ترد هم‌زمان از `.exists()` عبور کرده و با `23505` خام شکست خوردند؛ به‌علاوه در نبود ردیف اولیه‌ی `VelocityConsumerState` همه‌ی تردها پشت `get_or_create` صف می‌کشیدند و در Consumer نیز `exclusive=True` مانع اتصال نمونه‌ی دوم می‌شد).
- لینک اجرای CI قرمز: [PR #36 (کامیت `1a8fa67`)](https://github.com/MParsa-ES/starter-python/pull/36)

**سازوکار رفع:**
- جایگزینی Check-then-Act و `get_or_create` در `process_entry_posted` (`s4_rsk/assessments/ledger_events.py`) با `INSERT ... ON CONFLICT (event_id) DO NOTHING RETURNING` روی `rsk_processed_ledger_events` و `INSERT ... ON CONFLICT (entry_id) DO NOTHING RETURNING` روی `rsk_velocity_ledger_entries` (بررسی تعداد ردیف‌های درج‌شده و پرتاب `InvalidLedgerEvent` هنگام تداخل `entry_id`).
- اتمیک‌سازی `VelocityConsumerState` در `process_entry_posted` (`INSERT ... ON CONFLICT DO NOTHING` + `UPDATE ... WHERE pending_messages = 0`) و `update_pending_message_count` (`INSERT ... ON CONFLICT (consumer) DO UPDATE`).
- حذف `exclusive=True` از `s4_rsk/assessments/management/commands/consume_entryposted.py` و تنظیم `entrypoint: []` برای هر دو سرویس Consumer در `docker-compose.yaml` جهت اجرای هم‌زمان چند نمونه Consumer روی صف `risk.velocity-counters`.
- افزودن قید `CHECK (amount > 0)` (`chk_rsk_velocity_debit_amount_positive`) در `s4_rsk/assessments/models.py` و Migration `s4_rsk/assessments/migrations/0006_velocity_debit_amount_check.py`.
- ADR: [ADR-004-velocity-counter-concurrency.md](adr/ADR-004-velocity-counter-concurrency.md)

**قید پایگاه‌داده (خط آخر دفاع):**
- کلید اصلی `event_id` روی `rsk_processed_ledger_events`
- کلید اصلی `entry_id` روی `rsk_velocity_ledger_entries`
- قید یکتایی `uq_velocity_entry_line` روی `(entry_id, line_number)` در `rsk_velocity_debit_lines`
- افزودن قید `CHECK (amount > 0)` (`chk_rsk_velocity_debit_amount_positive`) روی `rsk_velocity_debit_lines` با Migration جدید

**رفتار در Conflict:**
- تداخل `event_id` (تکرار پیام): `ON CONFLICT DO NOTHING` → بازگشت `False` (پردازش idempotent، بدون خطا)
- تداخل `entry_id` با `event_id` متفاوت (`23505` / درج صفر ردیف): تبدیل به `InvalidLedgerEvent` → `basic_nack(requeue=False)` و ارسال به DLQ (هرگز ۵۰۰ یا حلقه‌ی requeue نمی‌شود)

**ترتیب قفل‌ها:** در هر تراکنش تنها یک ردیف در `rsk_processed_ledger_events`، یک ردیف در `rsk_velocity_ledger_entries` و خطوط متعلق به همان `entry_id` درج می‌شود؛ ردیف وضعیت `rsk_velocity_consumer_state` با `INSERT ... ON CONFLICT DO NOTHING` و `UPDATE` شرطی بدون نگهداری قفل طولانی به‌روزرسانی می‌شود.

**تماس بیرونی داخل تراکنش:** ندارد (تراکنش فقط روی پایگاه‌داده اجرا می‌شود و `basic_ack` پس از Commit در `consume_entryposted.py` انجام می‌گیرد).

**اجرای سبز پس از رفع:**
- اجرای محلی روی PostgreSQL 16 با ۲۰ تکرار (`pytest assessments/test_concurrency.py -k 'entry_posted or event_id or entry_id' --count=20`): **۶۰ از ۶۰ سبز (هر ۳ تست × ۲۰ تکرار = `60 passed in 64.46s`)**؛ در همه‌ی تکرارها شمارنده‌ی ۲۰ رخداد متفاوت دقیقاً `20`، تحویل تکراری `event_id` دقیقاً `1` و تعارض `entry_id` دقیقاً `1` موفق + `9` `InvalidLedgerEvent` بدون هیچ `IntegrityError` خام بود.
- لینک اجرای CI سبز (با ۱۰ تکرار): [PR #34](https://github.com/MParsa-ES/starter-python/pull/34)

**نتیجه با دو نمونه از سرویس:**
- ۲۰ رخداد متفاوت `ledger.EntryPosted` برای حساب `b47bbee7-71eb-49a1-9aee-a7e2124db467` (هر کدام به مبلغ `100000` ریال) به RabbitMQ ارسال و به‌صورت هم‌زمان توسط دو نمونه‌ی `s4-rsk-velocity-consumer-1` (۱۰ پیام) و `s4-rsk-velocity-consumer-2` (۱۰ پیام) مصرف و ACK شد (۰ پیام در DLQ).
- خروجی پرس‌وجوی مستقیم روی PostgreSQL: دقیقاً `debit_count = 20` و `debit_amount = 2000000`.

---

## بخش بحرانی ۲: یک تصمیم اولیه برای هر انتقال

**قاعده‌ی سند پروژه:** `RSK-BR-03`: «تصمیم ثبت‌شده تغییرناپذیر است. بررسی دستی یک تصمیم جدید ثبت می‌کند.»
هر انتقال (`transaction_id`) باید حداکثر یک تصمیم ارزیابی اولیه‌ی تغییرناپذیر در `risk_assessments` داشته باشد. بررسی دستی پس از آن، تصمیم جدید را تنها به‌صورت ردیف جدید در `rsk_decision_events` (از نوع `MANUAL_DECISION`) ثبت می‌کند و تصمیم اولیه‌ی `risk_assessments` تغییر یا تکرار نمی‌شود.

**منبع مشترک:** جدول `risk_assessments` (همه‌ی ردیف‌ها با یک `transaction_id` مشخص) و جداول وابسته‌ی `rsk_decision_reasons`، `rsk_decision_events` و `rsk_manual_review_items`.

**Invariant به زبان پایگاه‌داده:**
«تعداد ردیف‌های `risk_assessments` برای یک `transaction_id` هرگز بیشتر از ۱ نیست.»
```sql
SELECT transaction_id, COUNT(*) AS decision_count
  FROM risk_assessments
 WHERE transaction_id = '<transaction_id>'
 GROUP BY transaction_id;
-- نتیجه‌ی درست: دقیقاً یک ردیف با decision_count = 1
```

**سناریوی Race:**
در کد پیشین، ستون `transaction_id` در مدل `RiskAssessment` (`s4_rsk/assessments/models.py`) فقط `db_index=True` داشت و قید `UNIQUE` نداشت. همچنین `evaluate_and_persist_assessment` (`s4_rsk/assessments/services.py`) مستقیم `RiskAssessment.objects.create(...)` را بدون هیچ بررسی یا قید یکتایی اجرا می‌کرد و علاوه بر آن تماس بیرونی HTTP به S2-LDG (`assess_ledger_history`) داخل `@transaction.atomic` قرار داشت:

| زمان | درخواست A (`transaction_id = T1`, کلید `K1`) | درخواست B (`transaction_id = T1`, کلید `K2`) |
|---|---|---|
| t1 | `POST /api/v1/risk-assessments` وارد تراکنش می‌شود؛ کلید `K1` را در `rsk_assessment_create_requests` درج می‌کند | `POST /api/v1/risk-assessments` وارد تراکنش می‌شود؛ کلید `K2` را در `rsk_assessment_create_requests` درج می‌کند |
| t2 | قواعد ریسک را ارزیابی می‌کند (و تماس بیرونی S2-LDG را داخل تراکنش می‌زند) | قواعد ریسک را ارزیابی می‌کند |
| t3 | `INSERT INTO risk_assessments (decision_id = D1, transaction_id = T1, ...)` و `COMMIT` | `INSERT INTO risk_assessments (decision_id = D2, transaction_id = T1, ...)` و `COMMIT` |
| t4 | پاسخ `201` با `decision_id = D1` برمی‌گرداند | پاسخ `201` با `decision_id = D2` برمی‌گرداند ← **نقض `RSK-BR-03`: دو تصمیم اولیه برای یک انتقال در پایگاه‌داده!** |

**تست:**
- فایل: `s4_rsk/assessments/test_concurrency.py`
- نام تست: `test_ten_concurrent_assessments_same_transaction_id_persist_single_decision`
- جزئیات: ۱۰ درخواست هم‌زمان `POST /api/v1/risk-assessments` با یک `transaction_id` و ۱۰ کلید `Idempotency-Key` متفاوت، پشت `threading.Barrier(10)` روی PostgreSQL واقعی؛ ۱۰ تکرار در CI و ۲۰ تکرار روی لپ‌تاپ.
- نتیجه‌ی مورد انتظار: در پایگاه‌داده دقیقاً ۱ ردیف در `risk_assessments` (و ۱ `INITIAL_EVALUATION` در `rsk_decision_events`) برای آن `transaction_id`؛ پاسخ‌ها دقیقاً ۱ بار `201` و ۹ بار `409` با قالب Problem Details و کد `CONFLICT`؛ صفر پاسخ `500` و صفر پاسخ `503`.

**اجرای قرمز پیش از رفع:**
- کامیت قرمز: `d2e168f` (`test(session-10): add red concurrency test for single decision per transfer`)
- خروجی اجرای محلی روی PostgreSQL 16 پیش از رفع:
  `FAILED assessments/test_concurrency.py::test_ten_concurrent_assessments_same_transaction_id_persist_single_decision — AssertionError: Expected exactly one 201 Created, got statuses=[201, 201, 201, 201, 201, 201, 201, 201, 201, 201]` (هر ۱۰ درخواست هم‌زمان `201` گرفتند و ۱۰ ردیف تصمیم جداگانه برای یک `transaction_id` درج شد).
- لینک اجرای CI قرمز: [PR #35 (کامیت `d2e168f`)](https://github.com/MParsa-ES/starter-python/pull/35)

**سازوکار رفع:**
- افزودن قید یکتایی `UniqueConstraint(fields=["transaction_id"], name="uq_rsk_assessment_transaction_id")` روی مدل `RiskAssessment` (`s4_rsk/assessments/models.py`) همراه با Migration `s4_rsk/assessments/migrations/0005_unique_assessment_transaction_id.py` (با پاک‌سازی پیشاپیش هر ردیف تکراری احتمالی و سازگار با نسخه‌ی قبلی).
- انتقال تماس بیرونی S2-LDG (`fetch_ledger_history_for_assessment`) به **قبل از آغاز `transaction.atomic()`** در `s4_rsk/assessments/services.py` و `s4_rsk/assessments/views.py`.
- گرفتن خطای `IntegrityError` با `SQLSTATE = 23505` روی قید `uq_rsk_assessment_transaction_id` و تبدیل آن به پاسخ RFC 9457 با وضعیت `409` و کد `CONFLICT`؛ و تکرار محدود کل تراکنش (حداکثر ۳ بار) برای `40001` و `40P01` در `s4_rsk/common/concurrency.py` و `s4_rsk/common/exceptions.py`.
- ADR: [ADR-003-single-decision-per-transfer.md](adr/ADR-003-single-decision-per-transfer.md)

**قید پایگاه‌داده (خط آخر دفاع):**
- قید `UNIQUE` با نام `uq_rsk_assessment_transaction_id` روی `risk_assessments (transaction_id)` در پایگاه‌داده.

**رفتار در Conflict:**
- `23505` (نقض یکتایی `transaction_id`) ← پاسخ `409` با `application/problem+json` و `code: "CONFLICT"` و پیام واضح در `detail`
- `40001` (`serialization_failure`) و `40P01` (`deadlock_detected`) ← تکرار کل تراکنش حداکثر ۳ بار با تأخیر تصادفی کوتاه، و در صورت ادامه ← `409` با `code: "CONFLICT"`
- `55P03` (`lock_not_available`) ← `409` با `code: "CONFLICT"`
- هیچ خطای PostgreSQL به `500` نمی‌رسد و خطاهای تعارض هم‌زمانی نیز اشتباهاً به `503` تبدیل نمی‌شوند.

**ترتیب قفل‌ها:** یک ردیف در `rsk_assessment_create_requests` (در صورت ارسال `Idempotency-Key`) و یک ردیف در `risk_assessments` (با قید یکتای `transaction_id`).

**تماس بیرونی داخل تراکنش:** پیش از رفع، تماس HTTP به سرویس همسایه S2-LDG (`assess_ledger_history`) داخل `@transaction.atomic` در `evaluate_and_persist_assessment` قرار داشت. در رفع این مرحله، این تماس پیش از آغاز تراکنش پایگاه‌داده انجام می‌شود تا قفل‌های PostgreSQL هرگز در انتظار شبکه نگه داشته نشوند.

**اجرای سبز پس از رفع:**
- اجرای محلی روی PostgreSQL 16 با ۲۰ تکرار (`pytest assessments/test_concurrency.py --count=20`): **۲۰ از ۲۰ سبز (`20 passed in 68.59s`)**؛ در تمام تکرارها دقیقاً ۱ پاسخ `201`، ۹ پاسخ `409 CONFLICT` (قالب `application/problem+json`)، صفر پاسخ `500`/`503` و دقیقاً ۱ ردیف در `risk_assessments` ثبت شد.
- لینک اجرای CI سبز (با ۱۰ تکرار): [PR #34](https://github.com/MParsa-ES/starter-python/pull/34)

**نتیجه با دو نمونه از سرویس:**
- با اجرای `bash scripts/fire.sh -n 20 -u /api/v1/risk-assessments -d /tmp/cs2-body.json -p 8084,9084 -k unique -H "Authorization: Bearer $TOKEN"` برای `transaction_id = b5d9690c-7f03-4eab-a7b9-e7aee3d94876`:
  - پورت `8084` (`s4-rsk-1`): `1 × 201`، `9 × 409`
  - پورت `9084` (`s4-rsk-2`): `10 × 409`
  - مجموع: `1 × 201`، `19 × 409`، `0 × 500`
- خروجی پرس‌وجوی مستقیم روی PostgreSQL: دقیقاً ۱ ردیف با `decision_count = 1`.