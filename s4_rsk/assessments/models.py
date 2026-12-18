from django.conf import settings
from django.db import models
from uuid6 import uuid7


class DecisionType(models.TextChoices):
    APPROVE = "APPROVE", "Approve"
    REJECT = "REJECT", "Reject"
    REVIEW = "REVIEW", "Review"


class TransferType(models.TextChoices):
    INTERNAL = "INTERNAL", "Internal LabBank Transfer"
    EXTERNAL = "EXTERNAL", "External Interbank Transfer"


class EventType(models.TextChoices):
    INITIAL_EVALUATION = "INITIAL_EVALUATION", "Initial Automated Evaluation"
    MANUAL_DECISION = "MANUAL_DECISION", "Manual Operator Decision"


class RiskAssessment(models.Model):
    """
    Immutable record of an initial transaction risk assessment
    """

    decision_id = models.UUIDField(
        primary_key=True,
        default=uuid7,
        editable=False,
        help_text="Public UUIDv7 identifier for this assessment decision",
    )

    transaction_id = models.UUIDField(db_index=True, help_text="UUID of the payment transfer owned by S3-Pay")

    transfer_type = models.CharField(
        max_length=10,
        choices=TransferType.choices,
        default=TransferType.INTERNAL,
        db_index=True,
        help_text="INTERNAL (account_id) or EXTERNAL (IBAN) transfer",
    )

    source_account_id = models.UUIDField(
        db_index=True,
        help_text="UUID of the sender account shared with S1 and S2",
    )

    destination_account_id = models.UUIDField(
        null=True,
        blank=True,
        db_index=True,
        help_text="UUID of the destination account for INTERNAL transfers",
    )

    destination_iban = models.CharField(
        max_length=26,
        null=True,
        blank=True,
        db_index=True,
        help_text="Destination Iranian IBAN for EXTERNAL transfers",
    )

    amount = models.BigIntegerField(help_text="Transaction amount in IRR (positive integer)")

    currency = models.CharField(max_length=3, default="IRR")

    occurred_at = models.DateTimeField(help_text="Date and time at which the transaction occured in S3-Pay")

    input_fingerprint = models.CharField(max_length=64, help_text="SHA-256 hash of the assessment request payload")

    decision = models.CharField(
        max_length=10,
        choices=DecisionType.choices,
        db_index=True,
    )

    evaluated_at = models.DateTimeField(
        auto_now_add=True,
        db_index=True,
        help_text="Timestamp when S4-RSK evaluated the transaction",
    )

    created_at = models.DateTimeField(
        auto_now_add=True,
        db_index=True,
        help_text="Required for cursor pagination stability",
    )

    correlation_id = models.CharField(
        max_length=64,
        blank=True,
        default="",
        db_index=True,
    )

    class Meta:
        db_table = "risk_assessments"
        ordering = ["-created_at", "-decision_id"]
        constraints = [
            models.UniqueConstraint(
                fields=["transaction_id"],
                name="uq_rsk_assessment_transaction_id",
            ),
            models.CheckConstraint(
                condition=models.Q(amount__gt=0),
                name="chk_rsk_assessment_amount_positive",
            ),
            models.CheckConstraint(
                condition=models.Q(currency="IRR"),
                name="chk_rsk_assessment_currency_irr",
            ),
            models.CheckConstraint(
                condition=(
                    models.Q(
                        transfer_type="INTERNAL",
                        destination_account_id__isnull=False,
                        destination_iban__isnull=True,
                    )
                    | models.Q(
                        transfer_type="EXTERNAL",
                        destination_iban__isnull=False,
                        destination_account_id__isnull=True,
                    )
                ),
                name="chk_rsk_assessment_dest_by_transfer_type",
            ),
        ]
        indexes = [
            models.Index(fields=["-created_at", "-decision_id"], name="idx_rsk_assessment_cursor"),
        ]

    @property
    def destination_target(self) -> str:
        """
        Unified target identifier string for Rule Engine / Blocklist evaluation.
        Returns destination_account_id as string for INTERNAL transfers,
        or destination_iban for EXTERNAL transfers.
        """
        if self.transfer_type == TransferType.INTERNAL:
            return str(self.destination_account_id)
        return self.destination_iban or ""

    def __str__(self):
        return f"Assessment {self.decision_id} (tx={self.transaction_id}) -> {self.decision}"


class DecisionReason(models.Model):
    """
    Stores the machine-readable code, human message, and immutable rule snapshot
    explaining why a RiskAssessment reached its decision.
    """

    id = models.UUIDField(
        primary_key=True,
        default=uuid7,
        editable=False,
    )

    assessment = models.ForeignKey(
        RiskAssessment,
        on_delete=models.CASCADE,
        related_name="reasons",
    )

    code = models.CharField(
        max_length=64,
        help_text="Stable machine-readable reason code (e.g., NO_RULE_MATCHED, BLOCKED_IBAN)",
    )

    message = models.CharField(
        max_length=255,
        help_text="Human readable message explaining the reason",
    )

    rule_id = models.UUIDField(
        null=True,
        blank=True,
        help_text="UUID of the RiskRule that triggered this reason, if applicable",
    )

    rule_revision = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text="Immutable revision number of the rule at evalution time",
    )

    rule_snapshot = models.JSONField(
        null=True,
        blank=True,
        help_text="Frozen snapshot of rule parameters at the moment of evaluation",
    )

    created_at = models.DateTimeField(
        auto_now_add=True,
    )

    class Meta:
        db_table = "rsk_decision_reasons"
        ordering = ["created_at", "id"]

    def __str__(self):
        return f"{self.code} ({self.assessment_id})"


class DecisionEvent(models.Model):
    """
    Append-only timeline of decision events for a transaction (both initial & human review)
    """

    event_id = models.UUIDField(
        primary_key=True,
        default=uuid7,
        editable=False,
    )

    assessment = models.ForeignKey(RiskAssessment, on_delete=models.PROTECT, related_name="events")

    transaction_id = models.UUIDField(
        db_index=True,
    )

    event_type = models.CharField(
        max_length=32,
        choices=EventType.choices,
        default=EventType.INITIAL_EVALUATION,
    )

    decision = models.CharField(
        max_length=10,
        choices=DecisionType.choices,
    )

    actor = models.CharField(
        max_length=128,
        default="SYSTEM",
        help_text="SYSTEM for initial evaluation, or authenticated operator ID",
    )

    reason_code = models.CharField(max_length=64)
    reason_message = models.CharField(max_length=255)
    rule_snapshot = models.JSONField(null=True, blank=True)
    correlation_id = models.CharField(max_length=64, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        db_table = "rsk_decision_events"
        ordering = ["created_at", "event_id"]
        indexes = [
            models.Index(
                fields=["transaction_id", "created_at", "event_id"],
                name="idx_rsk_decision_event_tx",
            ),
        ]

    def __str__(self):
        return f"Event {self.event_id} {self.event_type} -> {self.decision}"

class AssessmentCreateRequest(models.Model):
    """
    Persists a successful assessment response for safe POST retries (GEN-07).
    """

    key = models.UUIDField(unique=True)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    fingerprint = models.CharField(max_length=64)
    response = models.JSONField(null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "rsk_assessment_create_requests"

    def __str__(self):
        return f"AssessmentIdempotency({self.key})"


class ProcessedLedgerEvent(models.Model):
    """Durable inbox marker for at-least-once EntryPosted deliveries."""

    event_id = models.UUIDField(primary_key=True)
    processed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "rsk_processed_ledger_events"


class VelocityConsumerState(models.Model):
    """Persisted queue warm-up and backlog state for safe velocity decisions."""

    consumer = models.CharField(max_length=64, primary_key=True, default="risk.velocity-counters")
    queue_created_at = models.DateTimeField()
    pending_messages = models.PositiveIntegerField(default=0)
    dead_letter_messages = models.PositiveIntegerField(default=0)
    broker_connected = models.BooleanField(default=False)
    last_heartbeat_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "rsk_velocity_consumer_state"


class VelocityLedgerEntry(models.Model):
    """Posted ledger entry facts used to calculate daily velocity by occurred_at."""

    entry_id = models.UUIDField(primary_key=True)
    reference_id = models.UUIDField(null=True, db_index=True)
    entry_type = models.CharField(max_length=64)
    occurred_at = models.DateTimeField(db_index=True)
    reverses_entry_id = models.UUIDField(null=True, blank=True, db_index=True)
    counts_toward_velocity = models.BooleanField(default=False)

    class Meta:
        db_table = "rsk_velocity_ledger_entries"


class VelocityDebitLine(models.Model):
    """Debit amount posted to one account in a ledger entry."""

    entry = models.ForeignKey(VelocityLedgerEntry, on_delete=models.CASCADE, related_name="debit_lines")
    line_number = models.PositiveSmallIntegerField()
    account_id = models.UUIDField(db_index=True)
    amount = models.PositiveBigIntegerField()

    class Meta:
        db_table = "rsk_velocity_debit_lines"
        constraints = [
            models.UniqueConstraint(fields=["entry", "line_number"], name="uq_velocity_entry_line"),
            models.CheckConstraint(
                condition=models.Q(amount__gt=0),
                name="chk_rsk_velocity_debit_amount_positive",
            ),
        ]


class DailyQuotaLock(models.Model):
    account_id = models.UUIDField(primary_key=True)


class DailyQuotaReservation(models.Model):
    class State(models.TextChoices):
        RESERVED = "RESERVED"
        SETTLED = "SETTLED"
        RELEASED = "RELEASED"

    transaction_id = models.UUIDField(primary_key=True)
    account_id = models.UUIDField(db_index=True)
    business_day = models.DateField(db_index=True)
    amount = models.PositiveBigIntegerField()
    state = models.CharField(max_length=10, choices=State.choices, default=State.RESERVED)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
