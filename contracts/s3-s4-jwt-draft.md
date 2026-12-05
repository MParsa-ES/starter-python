# قرارداد یکپارچه‌سازی و امنیت S3-PAY و S4-RSK

**وضعیت: آمادهٔ تأیید نهایی تیم S3-PAY.**

## ۱. نشانی سرویس‌ها و قراردادهای OpenAPI

- **آدرس سرویس S4-RSK در شبکهٔ داخلی Staging (`labbank-platform`):** `http://risk:8084` (مسیر سلامت: `GET /ready`، پیشوند API: `/api/v1`).
- **قرارداد ورودی S4-RSK (Provider برای S3-PAY):** [`openapi/s4_rsk.yaml`](../openapi/s4_rsk.yaml) — شامل `POST /api/v1/risk-assessments` با فیلدهای توافق‌شدهٔ `transfer_type` (`INTERNAL` | `EXTERNAL`)، `source_account_id`، `destination_account_id` و `destination_iban`.
- **قرارداد پیشنهادی خروجی S4-RSK به S3-PAY (برای نتیجهٔ بازبینی دستی):** [`openapi/neighbors/s3_pay.yaml`](../openapi/neighbors/s3_pay.yaml).

## ۲. احراز هویت و مجوزها (S3-PAY → S4-RSK)

- در پیاده‌سازی فعلی، S4-RSK توکن Bearer JWT صادرشده توسط خودش با issuer `labbank-s4-rsk` و audience `labbank-s4-rsk-api` را می‌پذیرد.
- حساب سرویس پرداخت باید فعال و عضو گروه `payment_service` باشد تا بتواند مسیرهای `POST /api/v1/risk-assessments` و `GET /api/v1/risk-assessments/{decision_id}` را فراخوانی کند. توکن‌های انسانی (`manager`، `operator`، `analyst`) مجوز فراخوانی `POST /api/v1/risk-assessments` را ندارند (`403 FORBIDDEN`).
- دریافت توکن از مسیر `POST /api/v1/auth/token/` و تمدید آن از `POST /api/v1/auth/token/refresh/` انجام می‌شود (با اسلش پایانی). توکن `access` پنج دقیقه اعتبار دارد و `refresh` با هر بار استفاده می‌چرخد و نمونهٔ قبلی در blacklist ثبت می‌شود.
- نبود یا نامعتبر بودن توکن پاسخ `401 UNAUTHORIZED` و فقدان گروه `payment_service` پاسخ `403 FORBIDDEN` با قالب RFC 9457 (`application/problem+json`) برمی‌گرداند.

## ۳. Idempotency و ردیابی (`GEN-07` و `GEN-08`)

- **Idempotency پیاده‌سازی شده است:** ارسال `Idempotency-Key` (از نوع UUID) روی `POST /api/v1/risk-assessments` در صورت تکرار با همان کاربر و بدنهٔ یکسان، دقیقاً پاسخ `201 Created` اولیه را بازپخش می‌کند؛ استفادهٔ مجدد از همان کلید با بدنه یا کاربر متفاوت با `409 IDEMPOTENCY_KEY_REUSED` رد می‌شود.
- هدر `X-Correlation-ID` در تمام درخواست‌ها پذیرفته و در هدر پاسخ و لاگ‌های ساختاریافته منتشر می‌شود. از ثبت توکن، رمز عبور یا اطلاعات حساس در لاگ خودداری شود.

## ۴. چرخهٔ تصمیم `REVIEW` و اطلاع‌رسانی نهایی (US-07)

- اگر ارزیابی اولیه `APPROVE` یا `REJECT` باشد، تصمیم قطعی است و اعلان ناهمگام دیگری ارسال نمی‌شود.
- اگر ارزیابی اولیه `REVIEW` باشد، تراکنش در صف بازبینی دستی ثبت می‌شود و `GET /api/v1/risk-assessments/{decision_id}` همچنان تصمیم اولیهٔ `REVIEW` را نشان می‌دهد. پس از ثبت تصمیم نهایی اپراتور (`APPROVE` یا `REJECT`)، S4-RSK نتیجه را از طریق مکانیزم تحویل (`US-07`) به S3-PAY ارسال می‌کند.

