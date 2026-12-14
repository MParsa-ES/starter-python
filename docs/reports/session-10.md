# گزارش جلسه ۱۰ — سرویس ریسک و تقلب (`S4-RSK`)

## ۱. بخش‌های بحرانی

لینک: [docs/concurrency.md](../concurrency.md)

| بخش بحرانی | قاعده | تست | اجرای قرمز | اجرای سبز (چند تکرار) | سازوکار | ADR |
|---|---|---|---|---|---|---|
| ۱. شمارنده‌ی سرعت برداشت (`EntryPosted`) | `RSK-FR-04` | `test_twenty_concurrent_entry_posted_events_yield_exact_velocity_count`، `test_concurrent_duplicate_event_id_counted_once`، `test_concurrent_conflicting_entry_id_raises_invalid_ledger_event` | [PR #36 (کامیت `1a8fa67`)](https://github.com/MParsa-ES/starter-python/actions/runs/49158451298) | [PR #34](https://github.com/MParsa-ES/starter-python/actions/runs/49223277537) (۱۰ تکرار در CI، ۲۰ تکرار محلی) | `INSERT ... ON CONFLICT DO NOTHING RETURNING` + `UPSERT` اتمیک روی `rsk_velocity_consumer_state` + قید `CHECK (amount > 0)` + حذف `exclusive=True` | [ADR-004](../adr/ADR-004-velocity-counter-concurrency.md) |
| ۲. یک تصمیم اولیه برای هر انتقال | `RSK-BR-03` | `test_ten_concurrent_assessments_same_transaction_id_persist_single_decision` | [PR #35 (کامیت `d2e168f`)](https://github.com/MParsa-ES/starter-python/actions/runs/49158391577) | [PR #34](https://github.com/MParsa-ES/starter-python/actions/runs/49223277537) (۱۰ تکرار در CI، ۲۰ تکرار محلی) | قید `UNIQUE` روی `risk_assessments (transaction_id)` (`uq_rsk_assessment_transaction_id`) + خروج تماس S2-LDG از تراکنش + تبدیل `23505` به `409 CONFLICT` | [ADR-003](../adr/ADR-003-single-decision-per-transfer.md) |

## ۲. دو نمونه از سرویس

دستورهای اجراشده روی دو نمونه (`s4-rsk` روی پورت `8084` و `s4-rsk-2` روی پورت `9084`؛ دو Consumer `s4-rsk-velocity-consumer` و `s4-rsk-velocity-consumer-2` روی صف `risk.velocity-counters`):

- بخش ۲ (HTTP): `bash scripts/fire.sh -n 20 -u /api/v1/risk-assessments -d /tmp/cs2-body.json -p 8084,9084 -k unique -H "Authorization: Bearer $TOKEN"`
- بخش ۱ (RabbitMQ): انتشار ۲۰ رخداد متفاوت `ledger.EntryPosted` برای حساب `b47bbee7-71eb-49a1-9aee-a7e2124db467` و مصرف هم‌زمان توسط دو نمونه Consumer

| بخش بحرانی | تعداد درخواست | پاسخ‌ها (کد HTTP و تعداد) | پرس‌وجوی بررسی Invariant | نتیجه‌ی پرس‌وجو | درست است؟ |
|---|---|---|---|---|---|
| ۱. شمارنده‌ی سرعت (`EntryPosted`) | ۲۰ رخداد متفاوت هم‌زمان (مصرف هم‌زمان: ۱۰ پیام در `s4-rsk-velocity-consumer-1` و ۱۰ پیام در `s4-rsk-velocity-consumer-2`) | ۲۰ پیام ACKشده، ۰ خطا در DLQ | `SELECT COUNT(DISTINCT d.entry_id) AS debit_count, COALESCE(SUM(d.amount), 0) AS debit_amount FROM rsk_velocity_debit_lines d JOIN rsk_velocity_ledger_entries e ON e.entry_id = d.entry_id WHERE d.account_id = 'b47bbee7-71eb-49a1-9aee-a7e2124db467' AND e.counts_toward_velocity = TRUE;` | `debit_count = 20`, `debit_amount = 2000000` | بله |
| ۲. یک تصمیم برای هر انتقال | ۲۰ درخواست (۱۰ به پورت `8084`، ۱۰ به پورت `9084`) | پورت `8084`: ۱ × `201`، ۹ × `409`؛ پورت `9084`: ۱۰ × `409` (مجموع: ۱ × `201`، ۱۹ × `409`، ۰ × `500`) | `SELECT transaction_id, COUNT(*) AS decision_count FROM risk_assessments WHERE transaction_id = 'b5d9690c-7f03-4eab-a7b9-e7aee3d94876' GROUP BY transaction_id;` | `decision_count = 1` | بله |

## ۳. خطاهایی که دیدید

| چه دیدیم | کد خطای PostgreSQL | علت | اصلاح |
|---|---|---|---|
| `IntegrityError` خام هنگام رسیدن هم‌زمان دو `EntryPosted` با `entry_id` یکسان و `event_id` متفاوت | `23505` | الگوی Check-then-Act (`exists()` پیش از `create()`) در `ledger_events.py` باعث عبور هم‌زمان چند ترد می‌شد و Consumer پیام را requeue می‌کرد. | جایگزینی با `INSERT ... ON CONFLICT (entry_id) DO NOTHING RETURNING` و پرتاب `InvalidLedgerEvent` (ارسال به DLQ). |
| خطای `RESOURCE_LOCKED` در اتصال نمونه‌ی دوم Consumer | N/A (RabbitMQ) | تنظیم `exclusive=True` روی `channel.basic_consume` مانع اجرای هم‌زمان نمونه‌ی دوم می‌شد. | حذف `exclusive=True` از `consume_entryposted.py` و اتمیک‌سازی `rsk_velocity_consumer_state`. |
| درج ۱۰ تصمیم مجزا برای یک `transaction_id` | بدون قید (پیش از رفع) / `23505` (پس از قید) | نبود قید یکتایی روی `risk_assessments.transaction_id` و قرار داشتن تماس HTTP به S2-LDG داخل `transaction.atomic()`. | افزودن قید `uq_rsk_assessment_transaction_id`، خروج تماس S2-LDG از تراکنش و تبدیل `23505`/`40001`/`40P01` به `409 CONFLICT` در `common/exceptions.py` و `common/concurrency.py`. |
| اجرای `gunicorn` به جای Consumer در کانتینرهای `s4-rsk-velocity-consumer` و `s4-rsk-velocity-consumer-2` (تعداد برداشت `0` در آزمون اول) | N/A (Docker Compose) | فایل `Dockerfile` دارای `ENTRYPOINT ["/app/entrypoint.sh"]` است که `command` را نادیده می‌گرفت و همیشه `gunicorn` را اجرا می‌کرد. | افزودن `entrypoint: []` به هر دو سرویس Consumer در `docker-compose.yaml` تا `manage.py consume_entryposted` اجرا شود. |

## ۴. Idempotency-Key هم‌زمان

- Endpoint: `POST /api/v1/risk-assessments`
- نام تست: `test_ten_concurrent_same_idempotency_key_creates_single_assessment` (`s4_rsk/assessments/test_concurrency.py`)
- نتیجه: ۱۰ درخواست هم‌زمان با یک `Idempotency-Key` و بدنه‌ی یکسان در تمام ۱۰ تکرار CI و ۲۰ تکرار محلی: دقیقاً ۱ ردیف در `risk_assessments` و ۱ ردیف در `rsk_assessment_create_requests`؛ همه‌ی پاسخ‌ها یا `201` با همان `decision_id` اول یا `409 CONFLICT`، و صفر خطای `500`.
- کدام خط کد جلوی اثر دوم را می‌گیرد: `s4_rsk/assessments/views.py`، تابع `_claim_assessment_idempotency_key` (خطوط ۴۷–۵۸): دستور اتمیک `INSERT INTO rsk_assessment_create_requests (...) VALUES (...) ON CONFLICT (key) DO NOTHING RETURNING id`.

## ۵. فرانت‌اند

| آزمون | فرم | چه دیدید | چند اثر در پایگاه‌داده |
|---|---|---|---|
| دوبار کلیک سریع | فرم ارزیابی ریسک (`/assessments` — `AssessmentsPage.tsx`) | با اولین کلیک دکمه به حالت `Sending…` و غیرفعال رفت؛ `Idempotency-Key` هنگام باز شدن فرم ساخته شده بود و درخواست تکراری ارسال نشد. | ۱ ردیف در `risk_assessments` |
| دو تب مرورگر | فرم ارزیابی ریسک (`/assessments`) با یک `transaction_id` یکسان در دو تب و دو کلید متفاوت | تب اول با `201 APPROVE` ثبت شد؛ تب دوم با پاسخ `409` و پیام خطای RFC 9457 متوقف شد. | ۱ ردیف در `risk_assessments` |
| پیام ۴۰۹ | فرم ارزیابی ریسک (`/assessments`) و ویرایش قوانین (`/rules` با `expected_revision` و بارگذاری مجدد) | متن پیام: `An initial risk assessment for this transaction already exists.` (کد `CONFLICT`) | ۱ ردیف در `risk_assessments` |