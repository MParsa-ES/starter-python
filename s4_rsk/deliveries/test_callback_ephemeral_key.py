"""Only debug deployments can opt in to an ephemeral callback key."""

import os
import subprocess
import sys
from pathlib import Path

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from django.core.exceptions import ImproperlyConfigured
from django.test import override_settings

from deliveries.callback_auth import load_callback_private_key

S4_RSK_DIR = Path(__file__).resolve().parent.parent


def _run_settings_import(**overrides: str) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env.update(
        {
            "DJANGO_SETTINGS_MODULE": "config.settings",
            "SECRET_KEY": "prod-secret-value-for-settings-test",
            "JWT_SIGNING_KEY": "distinct-jwt-signing-key-for-settings-test",
            "S4_CALLBACK_PRIVATE_KEY_PEM": "",
            "S4_CALLBACK_EPHEMERAL_KEY": "false",
            "DEBUG": "False",
        }
    )
    env.update(overrides)
    code = (
        "import config.settings as s; "
        "print('PEM_PREFIX=' + s.S4_CALLBACK_PRIVATE_KEY_PEM.splitlines()[0])"
    )
    return subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(S4_RSK_DIR),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )


def test_production_requires_stable_key_even_with_ephemeral_flag():
    res = _run_settings_import(DEBUG="False", S4_CALLBACK_EPHEMERAL_KEY="true")
    assert res.returncode != 0
    assert "S4_CALLBACK_PRIVATE_KEY_PEM" in res.stderr


@pytest.mark.parametrize("secret", ["POSTGRES_PASSWORD", "S3_TO_S4_SERVICE_PASSWORD"])
def test_production_rejects_reused_credentials(secret):
    res = _run_settings_import(**{secret: "distinct-jwt-signing-key-for-settings-test"})
    assert res.returncode != 0
    assert "Use separate" in res.stderr


def test_debug_true_with_ephemeral_flag_generates_rsa_key():
    res = _run_settings_import(DEBUG="True", S4_CALLBACK_EPHEMERAL_KEY="true")
    assert res.returncode == 0, res.stderr
    assert "PEM_PREFIX=-----BEGIN PRIVATE KEY-----" in res.stdout


def test_debug_false_without_key_or_flag_fails_fast():
    res = _run_settings_import(DEBUG="False", S4_CALLBACK_EPHEMERAL_KEY="false")
    assert res.returncode != 0
    assert "S4_CALLBACK_EPHEMERAL_KEY" in res.stderr


def test_debug_true_no_longer_enables_ephemeral_key():
    res = _run_settings_import(DEBUG="True", S4_CALLBACK_EPHEMERAL_KEY="false")
    assert res.returncode != 0
    assert "S4_CALLBACK_EPHEMERAL_KEY" in res.stderr


def test_debug_false_with_explicit_pem_works_without_ephemeral_flag():
    pem = (
        rsa.generate_private_key(public_exponent=65537, key_size=2048)
        .private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
        .decode("utf-8")
    )
    res = _run_settings_import(
        DEBUG="False",
        S4_CALLBACK_EPHEMERAL_KEY="false",
        S4_CALLBACK_PRIVATE_KEY_PEM=pem,
    )
    assert res.returncode == 0, res.stderr
    assert "PEM_PREFIX=-----BEGIN PRIVATE KEY-----" in res.stdout


@override_settings(
    DEBUG=False,
    S4_CALLBACK_PRIVATE_KEY_PEM="",
    S4_CALLBACK_EPHEMERAL_KEY=True,
)
def test_load_callback_private_key_refuses_ephemeral_with_debug_false():
    with pytest.raises(ImproperlyConfigured):
        load_callback_private_key()


@override_settings(
    DEBUG=False,
    S4_CALLBACK_PRIVATE_KEY_PEM="",
    S4_CALLBACK_EPHEMERAL_KEY=False,
)
def test_load_callback_private_key_rejects_missing_key_when_flag_false():
    with pytest.raises(ImproperlyConfigured, match="S4_CALLBACK_EPHEMERAL_KEY"):
        load_callback_private_key()


@override_settings(
    DEBUG=True,
    S4_CALLBACK_PRIVATE_KEY_PEM="",
    S4_CALLBACK_EPHEMERAL_KEY=False,
)
def test_load_callback_private_key_ignores_debug_flag():
    with pytest.raises(ImproperlyConfigured, match="S4_CALLBACK_EPHEMERAL_KEY"):
        load_callback_private_key()
