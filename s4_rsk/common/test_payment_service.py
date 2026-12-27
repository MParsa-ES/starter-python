import pytest
from django.contrib.auth import authenticate
from django.core.management import call_command
from django.core.management.base import CommandError


@pytest.mark.django_db
def test_provision_login_and_rotate_without_taking_over_other_users(settings, django_user_model):
    settings.S3_TO_S4_SERVICE_USERNAME = "s3-test"
    settings.S3_TO_S4_SERVICE_PASSWORD = "first-test-password"
    call_command("ensure_payment_service")
    call_command("ensure_payment_service")
    user = authenticate(username="s3-test", password="first-test-password")
    assert list(user.groups.values_list("name", flat=True)) == ["payment_service"]
    settings.S3_TO_S4_SERVICE_PASSWORD = "second-test-password"
    call_command("ensure_payment_service")
    assert authenticate(username="s3-test", password="second-test-password") == user
    settings.S3_TO_S4_SERVICE_USERNAME = "someone"
    existing = django_user_model.objects.create_user(username="someone")
    with pytest.raises(CommandError):
        call_command("ensure_payment_service")
    existing.refresh_from_db()
    assert not existing.has_usable_password()
    assert not existing.groups.exists()
