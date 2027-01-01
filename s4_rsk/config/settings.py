from datetime import timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import environ

BASE_DIR = Path(__file__).resolve().parent.parent
# GEN-12: Load configuration from environment variables
env = environ.Env(
    DEBUG=(bool, False),
    S4_CALLBACK_EPHEMERAL_KEY=(bool, False),
    PORT=(int, 8084),
    ALLOWED_HOSTS=(list, ["localhost", "127.0.0.1", "s4-rsk"]),
)

env_file = BASE_DIR / ".env"
if env_file.exists():
    environ.Env.read_env(str(env_file))

DEBUG = env("DEBUG")
SECRET_KEY = env("SECRET_KEY", default="unsafe-dev-secret-key" if DEBUG else None)
if not DEBUG and (not SECRET_KEY or SECRET_KEY.startswith(("unsafe-", "django-insecure-"))):
    from django.core.exceptions import ImproperlyConfigured

    raise ImproperlyConfigured("Set a non-development SECRET_KEY when DEBUG=False.")
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SECURE = not DEBUG
CSRF_COOKIE_SECURE = not DEBUG
ALLOWED_HOSTS = env("ALLOWED_HOSTS")
REVIEW_CLAIM_MINUTES = max(1, env.int("REVIEW_CLAIM_MINUTES", default=30))
SERVICE_NAME = env("SERVICE_NAME", default="s4-rsk")
DATA_UPLOAD_MAX_MEMORY_SIZE = 1024 * 1024
# CORS: origins allowed to call this API from a browser (frontend dev server)
CORS_ALLOWED_ORIGINS = env.list(
    "CORS_ALLOWED_ORIGINS",
    default=["http://localhost:5173", "http://127.0.0.1:5173"],
)
CORS_EXPOSE_HEADERS = ["X-Correlation-ID"]
# Local Swagger UI (another origin) must send the session cookie and the CSRF token.
# Both stay OFF unless enabled in .env, so nothing changes outside local development.
CORS_ALLOW_CREDENTIALS = env.bool("CORS_ALLOW_CREDENTIALS", default=False)
CSRF_TRUSTED_ORIGINS = env.list("CSRF_TRUSTED_ORIGINS", default=[])

# Application definition
INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    # Third-party apps
    "rest_framework",
    "rest_framework_simplejwt.token_blacklist",
    "corsheaders",
    "drf_spectacular",
    # S4-RSK Local Apps
    "common",
    "rules",
    "assessments",
    "reviews",
    "blocklist",
    "deliveries",
]

MIDDLEWARE = [
    "common.middleware.CorrelationIdMiddleware",  # GEN-08: Must be first
    "common.middleware.RequestBodyLimitMiddleware",
    "common.metrics.RedMetricsMiddleware",  # Session 11: Prometheus RED metrics
    "corsheaders.middleware.CorsMiddleware",  # must be before CommonMiddleware
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"

# PostgreSQL Database Configuration (Isolated per Service)
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": env("POSTGRES_DB", default="s4_rsk_db"),
        "USER": env("POSTGRES_USER", default="s4_rsk_user"),
        "PASSWORD": env("POSTGRES_PASSWORD", default="s4_rsk_password"),
        "HOST": env("POSTGRES_HOST", default="localhost"),
        "PORT": env("POSTGRES_PORT", default="5434"),
        "CONN_MAX_AGE": 60,
        "CONN_HEALTH_CHECKS": True,
    }
}

# GEN-05: Transport & Storage in UTC; "Day" boundary calculations in Asia/Tehran
LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True
BUSINESS_TIMEZONE = ZoneInfo("Asia/Tehran")

STATIC_URL = "static/"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# Django REST Framework Settings
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "rest_framework_simplejwt.authentication.JWTAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.IsAuthenticated",
    ],
    "DEFAULT_RENDERER_CLASSES": [
        "rest_framework.renderers.JSONRenderer",
    ],
    "DEFAULT_PARSER_CLASSES": [
        "rest_framework.parsers.JSONParser",
    ],
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "DEFAULT_PAGINATION_CLASS": "common.pagination.LabBankCursorPagination",
    "EXCEPTION_HANDLER": "common.exceptions.rfc9457_exception_handler",
    "DEFAULT_THROTTLE_RATES": {"anon": "10/minute"},
}

JWT_SIGNING_KEY = env("JWT_SIGNING_KEY", default=SECRET_KEY if DEBUG else None)
S3_TO_S4_SERVICE_KEY_SHA256 = env("S3_TO_S4_SERVICE_KEY_SHA256", default="")
if not DEBUG and (not JWT_SIGNING_KEY or JWT_SIGNING_KEY == SECRET_KEY):
    from django.core.exceptions import ImproperlyConfigured

    raise ImproperlyConfigured("Set a distinct JWT_SIGNING_KEY when DEBUG=False.")

S3_TO_S4_SERVICE_USERNAME = env("S3_TO_S4_SERVICE_USERNAME", default="payment_service")
S3_TO_S4_SERVICE_PASSWORD = env("S3_TO_S4_SERVICE_PASSWORD", default="")
if not DEBUG:
    from django.core.exceptions import ImproperlyConfigured

    credentials = [SECRET_KEY, JWT_SIGNING_KEY, DATABASES["default"]["PASSWORD"]]
    if S3_TO_S4_SERVICE_PASSWORD:
        credentials.append(S3_TO_S4_SERVICE_PASSWORD)
    if len(set(credentials)) != len(credentials):
        raise ImproperlyConfigured("Use separate Django, JWT, database and payment service secrets.")

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(minutes=5),
    "REFRESH_TOKEN_LIFETIME": timedelta(hours=8),
    "ROTATE_REFRESH_TOKENS": True,
    "BLACKLIST_AFTER_ROTATION": True,
    "CHECK_REVOKE_TOKEN": True,
    "ISSUER": "labbank-s4-rsk",
    "AUDIENCE": "labbank-s4-rsk-api",
    "SIGNING_KEY": JWT_SIGNING_KEY,
}

# GEN-01: OpenAPI 3.1 Specification Settings
SPECTACULAR_SETTINGS = {
    "TITLE": "LabBank S4-RSK (Risk & Fraud Decisioning) API",
    "DESCRIPTION": "Real-time transaction risk evaluation, dynamic rule engine, blocklist, and manual review service.",
    "VERSION": "1.0.0",
    "OAS_VERSION": "3.1.0",
    "SERVE_INCLUDE_SCHEMA": False,
    "ENUM_NAME_OVERRIDES": {
        "DecisionEnum": ["APPROVE", "REJECT", "REVIEW"],
        "ManualDecisionEnum": ["APPROVE", "REJECT"],
    },
}

# Neighboring Services Configuration
S3_PAY_BASE_URL = env("S3_PAY_BASE_URL", default="http://s3-pay:8083")
S3_PAY_STATUS_TOKEN = env("S3_PAY_STATUS_TOKEN", default="")
S3_QUOTA_POLL_INTERVAL_SECONDS = env.int("S3_QUOTA_POLL_INTERVAL_SECONDS", default=60)
S3_QUOTA_POLL_JITTER_SECONDS = env.float("S3_QUOTA_POLL_JITTER_SECONDS", default=5)
S3_PAY_WEBHOOK_TIMEOUT_SECONDS = env.int("S3_PAY_WEBHOOK_TIMEOUT_SECONDS", default=5)
S3_PAY_WEBHOOK_MAX_RETRIES = env.int("S3_PAY_WEBHOOK_MAX_RETRIES", default=3)
S3_PAY_AUTO_DISPATCH = env.bool("S3_PAY_AUTO_DISPATCH", default=True)

# S4 -> S3 RS256 / JWKS Callback Authentication (US-07)
S4_CALLBACK_PRIVATE_KEY_PEM = env("S4_CALLBACK_PRIVATE_KEY_PEM", default="")
S4_CALLBACK_EPHEMERAL_KEY = env("S4_CALLBACK_EPHEMERAL_KEY")
S4_CALLBACK_KEY_ID = env("S4_CALLBACK_KEY_ID", default="s4-rsk-callback-key-1")
S4_CALLBACK_JWT_TTL_SECONDS = env.int("S4_CALLBACK_JWT_TTL_SECONDS", default=300)
if not 1 <= S4_CALLBACK_JWT_TTL_SECONDS <= 300:
    from django.core.exceptions import ImproperlyConfigured

    raise ImproperlyConfigured("S4_CALLBACK_JWT_TTL_SECONDS must be between 1 and 300 seconds.")
if not S4_CALLBACK_PRIVATE_KEY_PEM and (not DEBUG or not S4_CALLBACK_EPHEMERAL_KEY):
    from django.core.exceptions import ImproperlyConfigured

    raise ImproperlyConfigured(
        "Set S4_CALLBACK_PRIVATE_KEY_PEM. Ephemeral keys require DEBUG=True and S4_CALLBACK_EPHEMERAL_KEY=True."
    )
if S4_CALLBACK_EPHEMERAL_KEY and not S4_CALLBACK_PRIVATE_KEY_PEM:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    S4_CALLBACK_PRIVATE_KEY_PEM = (
        rsa.generate_private_key(public_exponent=65537, key_size=2048)
        .private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
        .decode("utf-8")
    )

# GEN-11: Structured JSON Logging with correlation_id & service name
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "filters": {
        "correlation_id": {
            "()": "common.middleware.CorrelationIdLogFilter",
        },
    },
    "formatters": {
        "json": {
            "()": "pythonjsonlogger.json.JsonFormatter",
            "format": "%(asctime)s %(levelname)s %(service)s %(correlation_id)s %(trace_id)s %(name)s %(message)s",
            "rename_fields": {
                "asctime": "timestamp",
                "levelname": "level",
            },
        },
    },
    "handlers": {
        "console": {
            "class": "logging.StreamHandler",
            "filters": ["correlation_id"],
            "formatter": "json",
        },
    },
    "root": {
        "handlers": ["console"],
        "level": "INFO",
    },
}
