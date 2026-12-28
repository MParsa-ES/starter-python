import hashlib
import hmac

from django.conf import settings
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.permissions import BasePermission


class IsRiskManager(BasePermission):
    """Management access is explicit group membership, not the staff flag."""

    message = "The manager role is required."

    def has_permission(self, request, view):
        user = request.user
        return bool(user and user.is_authenticated and user.is_active and user.groups.filter(name="manager").exists())


class IsPaymentService(BasePermission):
    """Only a separately provisioned payment service account may assess transfers."""

    def has_permission(self, request, view):
        user = request.user
        if not (
            user and user.is_authenticated and user.is_active and user.groups.filter(name="payment_service").exists()
        ):
            return False
        key = request.headers.get("X-Service-Key", "")
        expected = settings.S3_TO_S4_SERVICE_KEY_SHA256
        supplied = hashlib.sha256(key.encode("utf-8")).hexdigest()
        if not key or not expected or not hmac.compare_digest(supplied.encode(), expected.encode()):
            raise AuthenticationFailed()
        return True


class IsRiskOperator(BasePermission):
    """Manual review queue operations require explicit membership in the operator group."""

    message = "The operator role is required."

    def has_permission(self, request, view):
        user = request.user
        return bool(user and user.is_authenticated and user.is_active and user.groups.filter(name="operator").exists())


class CanReadDecisionHistory(BasePermission):
    """Allow active users in risk management/operations roles to read decision history."""

    allowed_groups = ("manager", "operator", "analyst")
    message = "A risk manager, operator, or analyst role is required."

    def has_permission(self, request, view):
        user = request.user
        return bool(
            user
            and user.is_authenticated
            and user.is_active
            and user.groups.filter(name__in=self.allowed_groups).exists()
        )


class CanManageDeliveries(BasePermission):
    """Allow active manager or operator users to inspect and retry outbound S3-PAY deliveries."""

    allowed_groups = ("manager", "operator")
    message = "A risk manager or operator role is required."

    def has_permission(self, request, view):
        user = request.user
        return bool(
            user
            and user.is_authenticated
            and user.is_active
            and user.groups.filter(name__in=self.allowed_groups).exists()
        )
