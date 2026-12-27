"""RS256 JWT signing and JWKS public key exposure for S4 -> S3 manual-review callbacks."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from functools import lru_cache

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from jwt.algorithms import RSAAlgorithm
from uuid6 import uuid7

CALLBACK_ISSUER = "labbank-s4-rsk"
CALLBACK_AUDIENCE = "labbank-s3-pay-callback"
CALLBACK_SUBJECT = "s4-review-service"
CALLBACK_TOKEN_USE = "s4_review_callback"
MAX_CALLBACK_TTL_SECONDS = 300


@lru_cache(maxsize=1)
def _ephemeral_dev_private_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


@lru_cache(maxsize=4)
def _parse_pem_private_key(normalized_pem: str):
    return serialization.load_pem_private_key(normalized_pem.encode("utf-8"), password=None)


def load_callback_private_key():
    """Return the RSA private key configured in settings (or an ephemeral key when enabled)."""
    raw_pem = (getattr(settings, "S4_CALLBACK_PRIVATE_KEY_PEM", "") or "").strip()
    if raw_pem:
        return _parse_pem_private_key(raw_pem.replace("\\n", "\n"))
    if settings.DEBUG and getattr(settings, "S4_CALLBACK_EPHEMERAL_KEY", False):
        return _ephemeral_dev_private_key()
    raise ImproperlyConfigured(
        "Set S4_CALLBACK_PRIVATE_KEY_PEM unless DEBUG and S4_CALLBACK_EPHEMERAL_KEY are both true."
    )


def get_callback_key_id() -> str:
    return getattr(settings, "S4_CALLBACK_KEY_ID", "s4-rsk-callback-key-1")


def mint_callback_jwt(*, now: datetime | None = None, ttl_seconds: int | None = None) -> str:
    """Mint a fresh RS256 callback JWT with unique jti and lifetime <= 300 seconds."""
    ttl = ttl_seconds if ttl_seconds is not None else int(getattr(settings, "S4_CALLBACK_JWT_TTL_SECONDS", 300))
    if not 1 <= ttl <= MAX_CALLBACK_TTL_SECONDS:
        raise ValueError(f"Callback JWT lifetime must be between 1 and {MAX_CALLBACK_TTL_SECONDS} seconds.")

    issued_at = (now or datetime.now(UTC)).astimezone(UTC)
    expires_at = issued_at + timedelta(seconds=ttl)

    payload = {
        "iss": CALLBACK_ISSUER,
        "aud": CALLBACK_AUDIENCE,
        "sub": CALLBACK_SUBJECT,
        "token_use": CALLBACK_TOKEN_USE,
        "jti": str(uuid7()),
        "iat": int(issued_at.timestamp()),
        "exp": int(expires_at.timestamp()),
    }
    headers = {"kid": get_callback_key_id()}
    private_key = load_callback_private_key()
    return jwt.encode(payload, private_key, algorithm="RS256", headers=headers)


def build_jwks_document() -> dict:
    """Return the RFC 7517 JWKS public key set so S3-PAY can verify S4 callback tokens."""
    private_key = load_callback_private_key()
    public_key = private_key.public_key()
    jwk = RSAAlgorithm.to_jwk(public_key, as_dict=True)
    jwk["use"] = "sig"
    jwk["alg"] = "RS256"
    jwk["kid"] = get_callback_key_id()
    return {"keys": [jwk]}
