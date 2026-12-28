# قرارداد یکپارچه‌سازی و امنیت S3-PAY و S4-RSK

**وضعیت: توافق‌شده میان تیم‌های S3-PAY و S4-RSK (آمادهٔ اجرا در Staging).**

## ۱. نشانی سرویس‌ها و قراردادهای OpenAPI

- **آدرس سرویس S4-RSK در شبکهٔ داخلی Staging (`labbank-platform`):** `http://risk:8084` (مسیر سلامت: `GET /ready`، پیشوند API: `/api/v1`).
- **قرارداد ورودی S4-RSK (Provider برای S3-PAY):** [`openapi/s4_rsk.yaml`](../openapi/s4_rsk.yaml) — شامل `POST /api/v1/risk-assessments` با فیلدهای توافق‌شدهٔ `transfer_type` (`INTERNAL` | `EXTERNAL`)، `source_account_id`، `destination_account_id` و `destination_iban`.
- **قرارداد خروجی S4-RSK به S3-PAY (برای نتیجهٔ بازبینی دستی):** [`openapi/neighbors/s3_pay.yaml`](../openapi/neighbors/s3_pay.yaml) — مسیر `POST http://payment:8083/api/v1/transfers/{transaction_id}/risk-decision`.

## ۲. احراز هویت و مجوزها (S3-PAY → S4-RSK)

**Session 12 integration change:** In addition to the bearer token, Payment must
send `X-Service-Key` on both risk-assessment endpoints. Configure the caller's
secret as `S3_TO_S4_SERVICE_KEY` and configure Risk with its lowercase SHA-256
hex digest as `S3_TO_S4_SERVICE_KEY_SHA256`. Missing, unknown, or unconfigured
keys return 401; a valid caller without the required role returns 403. Provision
and rotate the secret and digest together through the platform secret manager.
S3 must implement the header before this change is deployed to shared staging.

- S4-RSK توکن Bearer JWT صادرشده توسط خودش با issuer `labbank-s4-rsk` و audience `labbank-s4-rsk-api` را می‌پذیرد.
- حساب سرویس پرداخت باید فعال و عضو گروه `payment_service` باشد تا بتواند مسیرهای `POST /api/v1/risk-assessments` و `GET /api/v1/risk-assessments/{decision_id}` را فراخوانی کند. توکن‌های انسانی (`manager`، `operator`، `analyst`) مجوز فراخوانی `POST /api/v1/risk-assessments` را ندارند (`403 FORBIDDEN`).
- دریافت توکن از مسیر `POST /api/v1/auth/token/` و تمدید آن از `POST /api/v1/auth/token/refresh/` انجام می‌شود (با اسلش پایانی). توکن `access` پنج دقیقه اعتبار دارد و `refresh` با هر بار استفاده می‌چرخد و نمونهٔ قبلی در blacklist ثبت می‌شود.
- نبود یا نامعتبر بودن توکن پاسخ `401 UNAUTHORIZED` و فقدان گروه `payment_service` پاسخ `403 FORBIDDEN` با قالب RFC 9457 (`application/problem+json`) برمی‌گرداند.

## ۳. Idempotency و ردیابی (`GEN-07` و `GEN-08`)

- ارسال `Idempotency-Key` (از نوع UUID) روی `POST /api/v1/risk-assessments` در صورت تکرار با همان کاربر و بدنهٔ یکسان، دقیقاً پاسخ `201 Created` اولیه را بازپخش می‌کند؛ استفادهٔ مجدد از همان کلید با بدنه یا کاربر متفاوت با `409 IDEMPOTENCY_KEY_REUSED` رد می‌شود.
- هدر `X-Correlation-ID` در تمام درخواست‌ها پذیرفته و در هدر پاسخ و لاگ‌های ساختاریافته منتشر می‌شود. از ثبت توکن، رمز عبور یا اطلاعات حساس در لاگ خودداری شود.

## ۴. چرخهٔ تصمیم `REVIEW` و Callback نهایی به S3-PAY (`US-07`)

- اگر ارزیابی اولیه `APPROVE` یا `REJECT` باشد، تصمیم قطعی است و Callback دیگری ارسال نمی‌شود.
- اگر ارزیابی اولیه `REVIEW` باشد، تراکنش در صف بازبینی دستی ثبت می‌شود و `GET /api/v1/risk-assessments/{decision_id}` همچنان تصمیم اولیهٔ `REVIEW` را نشان می‌دهد.
- پس از ثبت تصمیم نهایی اپراتور (`APPROVE` یا `REJECT`)، S4-RSK درخواست زیر را به S3-PAY ارسال می‌کند:
  - **نشانی و متد:** `POST http://payment:8083/api/v1/transfers/{transaction_id}/risk-decision`
  - **هدرها:** `Authorization: Bearer <S4_CALLBACK_JWT>`، `Idempotency-Key: <delivery_id UUIDv7>`، `X-Correlation-ID: <original_correlation_id>` و `Content-Type: application/json`
  - **بدنه:** ساختار استاندارد `RiskAssessment` شامل `decision_id` (شناسهٔ ارزیابی اولیه)، `transaction_id` (یکسان با پارامتر مسیر)، `decision` (فقط `APPROVE` یا `REJECT`)، `evaluated_at` (زمان تصمیم نهایی اپراتور به UTC) و `reasons` (دلیل تصمیم اپراتور).
  - **سیاست Retry بر اساس کد پاسخ S3-PAY:**
    - `200`: تصمیم ثبت شده یا قبلاً با همان payload دریافت شده است؛ **Retry نشود**.
    - `400`، `401`، `404`، `409`: خطای غیرقابل‌تکرار (درخواست نامعتبر، توکن نامعتبر، Transfer ناموجود یا تصمیم دیررس/متناقض)؛ **Retry نشود** و وضعیت تحویل `FAILED` ثبت شود.
    - `503` (یا خطای شبکه/Timeout): سرویس موقتاً آماده نیست؛ با **همان `delivery_id` (`Idempotency-Key`) و payload** مجدداً تلاش شود.

## ۵. مدیریت اعتبارنامه‌ها در Staging

- اعتبارنامه‌های حساب `payment_service` در S4-RSK و مقدار `<S4_CALLBACK_JWT>` برای فراخوانی S3-PAY صرفاً از طریق متغیرهای محیطی / Secret Manager در محیط Staging (`STAGING_ENV`) تزریق می‌شوند و هرگز در مخزن Git قرار نمی‌گیرند.
