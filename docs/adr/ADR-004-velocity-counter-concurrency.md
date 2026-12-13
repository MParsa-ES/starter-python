# ADR-004: سازوکار هم‌زمانی برای شمارنده‌ی سرعت برداشت از رخداد `EntryPosted` (`RSK-FR-04`)

- **وضعیت:** پذیرفته‌شده
- **تاریخ:** ۱۴۰۵/۰۹/۲۲ (2026-12-13)

## زمینه

- **قاعده‌ی سند پروژه و Invariant:** `RSK-FR-04` («بیش از پنج برداشت در ده دقیقه از یک حساب منجر به REVIEW می‌شود.»). در سرویس S4-RSK تاریخچه و شمارنده‌ی سرعت برداشت هر حساب از مصرف رخدادهای `EntryPosted` سرویس دفترکل (S2-LDG) ساخته می‌شود. به زبان پایگاه‌داده: پس از پردازش هم‌زمان `N` رخداد متفاوت برای یک حساب، شمارنده‌ی برداشت آن حساب دقیقاً برابر `N` است؛ تحویل تکراری هم‌زمان یک `event_id` بیش از یک بار اثر نمی‌گذارد؛ و دو رخداد هم‌زمان با `event_id` متفاوت و `entry_id` یکسان بدون خطای خام `23505` رد شده و پیام نامعتبر به DLQ می‌رود.
- **چه چیزی این قاعده را تهدید می‌کند:** در پیاده‌سازی پیشین، `process_entry_posted` از الگوی Check-then-Act (`VelocityLedgerEntry.objects.filter(entry_id=...).exists()` و سپس `create`) و `get_or_create` پررقابت روی ردیف مشترک `rsk_velocity_consumer_state` استفاده می‌کرد و Consumer با `exclusive=True` مانع اتصال نمونه‌ی دوم می‌شد. تحت هم‌زمانی، دو رخداد با `entry_id` یکسان هر دو از `.exists()` عبور کرده و دومی با `IntegrityError (23505)` خام می‌شکست که باعث `basic_nack(requeue=True)` و حلقه‌ی تکرار بی‌نهایت می‌شد.
- **چند نمونه از سرویس اجرا می‌شود و چرا قفل درون برنامه کافی نیست:** سرویس S4-RSK دو نمونه‌ی مصرف‌کننده‌ی هم‌زمان (`s4-rsk-velocity-consumer` و `s4-rsk-velocity-consumer-2`) روی صف مشترک `risk.velocity-counters` و یک پایگاه‌داده‌ی مشترک PostgreSQL اجرا می‌کند. قفل درون برنامه فقط یک پروسه را می‌بیند و نمی‌تواند هم‌زمانی بین دو نمونه‌ی Consumer را کنترل کند.
- **میزان رقابت:** بالا در زمان جهش ترافیک انتقال‌ها (ارسال هم‌زمان ده‌ها رخداد `EntryPosted` برای یک حساب یا تحویل تکراری هنگام قطع و وصل RabbitMQ).

## گزینه‌ها

| گزینه | چطور | نتیجه |
|---|---|---|
| UPDATE شرطی روی شمارنده‌ی قابل تغییر | نگهداری یک ستون عددی `count` برای هر حساب و افزایش با `UPDATE ... SET count = count + 1`. | انتخاب نشد — علاوه بر نیاز به همگام‌سازی پیچیده با `REVERSAL` خارج از ترتیب (که ممکن است پیش از سند اصلی برسد)، همچنان نیاز به جدول صندوق ورودی `event_id` دارد و در صورت ناهماهنگی امکان گم‌شدن یا دوبارشمارش در بازگشت تراکنش ایجاد می‌شود. |
| `SELECT ... FOR UPDATE` روی ردیف حساب/وضعیت | قفل کردن یک ردیف والد برای هر حساب یا ردیف `VelocityConsumerState` پیش از درج هر رخداد. | انتخاب نشد — همه‌ی رخدادهای یک حساب (یا کل صف) را بی‌دلیل پشت یک قفل صف‌بندی می‌کند و توان عملیاتی را کاهش می‌دهد. |
| ستون `version` | قفل خوش‌بینانه روی ردیف شمارنده با تکرار هنگام تعارض. | انتخاب نشد — زیر بار هم‌زمان ۲۰ رخداد برای یک حساب، نرخ `409`/تکرار بسیار بالا می‌رود و هزینه‌ی پردازش را زیاد می‌کند. |
| جدول واقعیت append-only + `INSERT ... ON CONFLICT DO NOTHING` + `UPDATE` شرطی | ثبت هر رخداد با `INSERT ... ON CONFLICT (event_id) DO NOTHING RETURNING`، ثبت هر سند با `INSERT ... ON CONFLICT (entry_id) DO NOTHING RETURNING`، `UPSERT` اتمیک برای `rsk_velocity_consumer_state`، قید `CHECK (amount > 0)` و حذف `exclusive=True` از Consumer. | **انتخاب شد** — هم‌زمانی واقعی برای رخدادهای متفاوت را بدون صف‌بندی روی قفل مشترک فراهم می‌کند، تکرار `event_id` را اتمیک و بدون Savepoint خنثی می‌سازد، تعارض `entry_id` را بدون نشت `23505` به `InvalidLedgerEvent` (DLQ) می‌برد و با `REVERSAL` خارج از ترتیب کاملاً سازگار است. |
| `Serializable` و تکرار | اجرای کل پردازش در سطح جداسازی `SERIALIZABLE` با تکرار روی `40001`. | انتخاب نشد — زیر ۲۰ رخداد هم‌زمان باعث Abortهای متعدد `40001` و تکرار تراکنش‌ها می‌شود در حالی که کلیدهای یکتای `event_id` و `entry_id` بدون نیاز به `SERIALIZABLE` دقیقاً همان تضمین را می‌دهند. |

## تصمیم

1. جایگزینی Check-then-Act و `get_or_create` در `s4_rsk/assessments/ledger_events.py` با دستورات تک‌مرحله‌ای `INSERT ... ON CONFLICT DO NOTHING RETURNING` روی `rsk_processed_ledger_events (event_id)` و `rsk_velocity_ledger_entries (entry_id)`.
2. اتمیک‌سازی به‌روزرسانی `rsk_velocity_consumer_state` با `INSERT ... ON CONFLICT DO NOTHING` + `UPDATE` شرطی (`WHERE pending_messages = 0`) در `process_entry_posted` و `INSERT ... ON CONFLICT (consumer) DO UPDATE` در `update_pending_message_count`، به‌طوری که در حالت عادی (`pending_messages > 0`) هیچ قفل ردیفی روی ردیف مشترک وضعیت گرفته نشود.
3. افزودن قید `CHECK (amount > 0)` (`chk_rsk_velocity_debit_amount_positive`) روی `rsk_velocity_debit_lines` با Migration `0006_velocity_debit_amount_check` در کنار کلیدهای اصلی `event_id`، `entry_id` و قید `uq_velocity_entry_line`.
4. حذف `exclusive=True` از `s4_rsk/assessments/management/commands/consume_entryposted.py` تا دو نمونه‌ی هم‌زمان Consumer بتوانند به‌صورت موازی از `risk.velocity-counters` مصرف کنند.

## هزینه‌ها و پیامدها

- **انتظار:** رخدادهای متفاوت (حتی برای یک حساب واحد) روی هیچ ردیف مشترکی قفل نمی‌گیرند و کاملاً موازی اجرا می‌شوند (انتظار تقریباً صفر). تنها اگر دو Consumer هم‌زمان دقیقاً یک `event_id` یا یک `entry_id` یکسان را پردازش کنند، تراکنش دوم چند میلی‌ثانیه روی ایندکس PK منتظر Commit اول می‌ماند.
- **Deadlock:** چون هر تراکنش فقط روی کلیدهای یکتای همان رخداد (`event_id`، `entry_id` و خطوط همان سند) درج انجام می‌دهد و ردیف وضعیت `rsk_velocity_consumer_state` فقط در حالت `pending_messages = 0` به‌روزرسانی می‌شود، مسیر چرخه‌ای قفل وجود ندارد. به‌عنوان محافظ، `with_db_retry` خطاهای `40001` و `40P01` را تا ۳ بار تکرار می‌کند.
- **Conflict:** تکرار همان `event_id` بدون خطا و بدون تکرار تراکنش مقدار `False` برمی‌گرداند و پیام ACK می‌شود. تداخل `entry_id` با `event_id` متفاوت به‌جای خطای خام `23505` به `InvalidLedgerEvent` تبدیل شده، تراکنش Rollback می‌شود و Consumer پیام نامعتبر را با `basic_nack(requeue=False)` به صف `risk.velocity-counters.dlq` می‌فرستد.
- **محدودیت:** شمارش سرعت هنگام خواندن با تجمیع روی `rsk_velocity_debit_lines` محاسبه می‌شود؛ اگر حجم تراکنش‌های روزانه به میلیون‌ها ردیف در روز برسد، نیاز به ایندکس ترکیبی `(account_id, entry_id)`، پاک‌سازی دوره‌ای (Retention) ردیف‌های قدیمی‌تر از بازه‌ی سرعت یا نگهداری شمارنده‌ی تجمیعی دوره‌ای با `UPSERT` خواهد بود. همچنین در صورت Shard شدن پایگاه‌داده بر اساس کلیدی غیر از `entry_id` / `event_id`، یکتایی محلی کافی نخواهد بود.
