from django.conf import settings
from django.db import models
from uuid6 import uuid7

from assessments.models import RiskAssessment


class DeliveryStatus(models.TextChoices):
    PENDING = "PENDING", "Pending"
    DELIVERED = "DELIVERED", "Delivered"
    FAILED = "FAILED", "Failed"


class Delivery(models.Model):
    """Transactional outbox record tracking final manual-review decision delivery to S3-PAY."""

    delivery_id = models.UUIDField(
        primary_key=True,
        default=uuid7,
        editable=False,
        help_text="Public UUIDv7 identifier sent as Idempotency-Key to S3-PAY.",
    )
    assessment = models.OneToOneField(
        RiskAssessment,
        on_delete=models.PROTECT,
        related_name="delivery",
    )
    transaction_id = models.UUIDField(
        db_index=True,
        help_text="Initial S3-PAY transfer UUID (path and body parameter).",
    )
    payload = models.JSONField(
        help_text="Immutable RiskAssessment callback JSON body sent to S3-PAY.",
    )
    correlation_id = models.CharField(
        max_length=64,
        blank=True,
        default="",
        db_index=True,
        help_text="Original X-Correlation-ID propagated to S3-PAY.",
    )
    status = models.CharField(
        max_length=16,
        choices=DeliveryStatus.choices,
        default=DeliveryStatus.PENDING,
        db_index=True,
    )
    next_attempt_at = models.DateTimeField(null=True, db_index=True)
    lease_id = models.UUIDField(null=True)
    attempts = models.PositiveIntegerField(
        default=0,
        help_text="Total outbound HTTP callback attempts made so far.",
    )
    last_error = models.TextField(
        null=True,
        blank=True,
        help_text="Summary of the most recent delivery failure, if any.",
    )
    created_at = models.DateTimeField(
        auto_now_add=True,
        db_index=True,
    )
    updated_at = models.DateTimeField(
        auto_now=True,
    )
    delivered_at = models.DateTimeField(
        null=True,
        blank=True,
    )

    class Meta:
        db_table = "rsk_decision_deliveries"
        ordering = ["-created_at", "-delivery_id"]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(status__in=["PENDING", "DELIVERED", "FAILED"]),
                name="chk_rsk_delivery_known_status",
            ),
            models.CheckConstraint(
                condition=(
                    models.Q(status="DELIVERED", delivered_at__isnull=False)
                    | models.Q(status__in=["PENDING", "FAILED"], delivered_at__isnull=True)
                ),
                name="chk_rsk_delivery_status_delivered_at_consistency",
            ),
        ]
        indexes = [
            models.Index(fields=["-created_at", "-delivery_id"], name="idx_rsk_delivery_cursor"),
            models.Index(fields=["status", "-created_at"], name="idx_rsk_delivery_status"),
        ]

    def __str__(self) -> str:
        return f"Delivery {self.delivery_id} (tx={self.transaction_id}) -> {self.status}"


class DeliveryRetryRequest(models.Model):
    """Persists successful manual retry responses for safe POST retries (GEN-07)."""

    key = models.UUIDField(unique=True)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    fingerprint = models.CharField(max_length=64)
    response = models.JSONField(null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "rsk_delivery_retry_requests"

    def __str__(self) -> str:
        return f"DeliveryRetryIdempotency({self.key})"
