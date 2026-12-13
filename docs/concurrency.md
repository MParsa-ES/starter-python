# بخش‌های بحرانی — سرویس S4-RSK (Risk & Fraud Decisioning)

> این سند هم‌زمان با پیاده‌سازی، تست‌های هم‌زمانی و آزمون دو نمونه به‌روزرسانی می‌شود.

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

**اجرای قرمز پیش از رفع:** *(در مرحله‌ی ۳ پس از اجرای تست قرمز تکمیل می‌شود)*

**سازوکار رفع (برنامه‌ریزی‌شده):**
- جایگزینی Check-then-Act در `process_entry_posted` (`s4_rsk/assessments/ledger_events.py`) با `INSERT ... ON CONFLICT DO NOTHING` روی `rsk_processed_ledger_events` و `rsk_velocity_ledger_entries` (بررسی تعداد ردیف‌های درج‌شده و پرتاب `InvalidLedgerEvent` هنگام تداخل `entry_id`).
- اتمیک‌سازی `VelocityConsumerState` در `process_entry_posted` و `update_pending_message_count` با `INSERT ... ON CONFLICT DO NOTHING` و `UPDATE` شرطی بدون `get_or_create` پررقابت.
- حذف `exclusive=True` از `s4_rsk/assessments/management/commands/consume_entryposted.py` تا چند نمونه‌ی Consumer بتوانند به‌صورت موازی از `risk.velocity-counters` بخوانند.

**قید پایگاه‌داده (خط آخر دفاع):**
- کلید اصلی `event_id` روی `rsk_processed_ledger_events`
- کلید اصلی `entry_id` روی `rsk_velocity_ledger_entries`
- قید یکتایی `uq_velocity_entry_line` روی `(entry_id, line_number)` در `rsk_velocity_debit_lines`
- افزودن قید `CHECK (amount > 0)` (`chk_velocity_debit_amount_positive`) روی `rsk_velocity_debit_lines` با Migration جدید

**رفتار در Conflict:**
- تداخل `event_id` (تکرار پیام): `ON CONFLICT DO NOTHING` → بازگشت `False` (پردازش idempotent، بدون خطا)
- تداخل `entry_id` با `event_id` متفاوت (`23505` / درج صفر ردیف): تبدیل به `InvalidLedgerEvent` → `basic_nack(requeue=False)` و ارسال به DLQ (هرگز ۵۰۰ یا حلقه‌ی requeue نمی‌شود)

**ترتیب قفل‌ها:** در هر تراکنش تنها یک ردیف در `rsk_processed_ledger_events`، یک ردیف در `rsk_velocity_ledger_entries` و خطوط متعلق به همان `entry_id` درج می‌شود؛ ردیف وضعیت `rsk_velocity_consumer_state` با `INSERT ... ON CONFLICT DO NOTHING` و `UPDATE` شرطی بدون نگهداری قفل طولانی به‌روزرسانی می‌شود.

**تماس بیرونی داخل تراکنش:** ندارد (تراکنش فقط روی پایگاه‌داده اجرا می‌شود و `basic_ack` پس از Commit در `consume_entryposted.py` انجام می‌گیرد).

**اجرای سبز پس از رفع:** *(در مرحله‌ی ۳ تکمیل می‌شود)*

**نتیجه با دو نمونه از سرویس:** *(در مرحله‌ی ۵ پس از اجرای دو نمونه Consumer تکمیل می‌شود)*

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
در کد فعلی، ستون `transaction_id` در مدل `RiskAssessment` (`s4_rsk/assessments/models.py`) فقط `db_index=True` دارد و قید `UNIQUE` ندارد. همچنین `evaluate_and_persist_assessment` (`s4_rsk/assessments/services.py`) مستقیم `RiskAssessment.objects.create(...)` را بدون هیچ بررسی یا قید یکتایی اجرا می‌کند و علاوه بر آن تماس بیرونی HTTP به S2-LDG (`assess_ledger_history`) داخل `@transaction.atomic` قرار دارد:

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
- نتیجه‌ی مورد انتظار: در پایگاه‌داده دقیقاً ۱ ردیف در `risk_assessments` (و ۱ `INITIAL_EVALUATION` در `rsk_decision_events`) برای آن `transaction_id`؛ پاسخ‌ها دقیقاً ۱ بار `201` و ۹ بار `409` با قالب Problem Details و کد `CONFLICT` (یا `ASSESSMENT_ALREADY_EXISTS`)؛ صفر پاسخ `500` و صفر پاسخ `503`.

**اجرای قرمز پیش از رفع:** *(در مرحله‌ی ۲ پس از اجرای تست قرمز تکمیل می‌شود)*

**سازوکار رفع (برنامه‌ریزی‌شده):**
- افزودن قید یکتایی `UniqueConstraint(fields=["transaction_id"], name="uq_rsk_assessment_transaction_id")` روی مدل `RiskAssessment` (`s4_rsk/assessments/models.py`) همراه با Migration سازگار با نسخه‌ی قبلی (با پاک‌سازی پیشاپیش هر ردیف تکراری احتمالی در همان Migration).
- انتقال تماس بیرونی S2-LDG (`assess_ledger_history`) به **خارج از تراکنش پایگاه‌داده** (`s4_rsk/assessments/services.py`).
- گرفتن خطای `IntegrityError` با `SQLSTATE = 23505` روی قید `uq_rsk_assessment_transaction_id` و تبدیل آن به پاسخ RFC 9457 با وضعیت `409` و کد `CONFLICT`؛ و تکرار محدود تراکنش (حداکثر ۳ بار) برای `40001` و `40P01` در `s4_rsk/common/concurrency.py` و `s4_rsk/common/exceptions.py`.

**قید پایگاه‌داده (خط آخر دفاع):**
- قید `UNIQUE` با نام `uq_rsk_assessment_transaction_id` روی `risk_assessments (transaction_id)` در پایگاه‌داده.

**رفتار در Conflict:**
- `23505` (نقض یکتایی `transaction_id`) ← پاسخ `409` با `application/problem+json` و `code: "CONFLICT"` و پیام واضح در `detail`
- `40001` (`serialization_failure`) و `40P01` (`deadlock_detected`) ← تکرار کل تراکنش حداکثر ۳ بار با تأخیر تصادفی کوتاه، و در صورت ادامه ← `409` با `code: "CONFLICT"`
- `55P03` (`lock_not_available`) ← `409` با `code: "CONFLICT"`
- هیچ خطای PostgreSQL به `500` نمی‌رسد و خطاهای تعارض هم‌زمانی نیز اشتباهاً به `503` تبدیل نمی‌شوند.

**ترتیب قفل‌ها:** یک ردیف در `rsk_assessment_create_requests` (در صورت ارسال `Idempotency-Key`) و یک ردیف در `risk_assessments` (با قید یکتای `transaction_id`).

**تماس بیرونی داخل تراکنش:** پیش از رفع، تماس HTTP به سرویس همسایه S2-LDG (`assess_ledger_history`) داخل `@transaction.atomic` در `evaluate_and_persist_assessment` قرار داشت. در رفع این مرحله، این تماس پیش از آغاز تراکنش پایگاه‌داده انجام می‌شود تا قفل‌های PostgreSQL هرگز در انتظار شبکه نگه داشته نشوند.

**اجرای سبز پس از رفع:** *(در مرحله‌ی ۲ تکمیل می‌شود)*

**نتیجه با دو نمونه از سرویس:** *(در مرحله‌ی ۵ تکمیل می‌شود)*
