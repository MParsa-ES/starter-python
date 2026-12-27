"""Idempotent EntryPosted ingestion and velocity-history queries."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from django.db import connection, transaction
from django.db.models import Count, Sum
from django.utils import timezone

from assessments.models import (
    VelocityConsumerState,
    VelocityDebitLine,
    VelocityLedgerEntry,
)
from common.concurrency import with_db_retry

CONSUMER_NAME = "risk.velocity-counters"
QUEUE_NAME = "risk.velocity-counters"
EVENT_TYPE = "EntryPosted"
EVENT_VERSION = 1
WARMUP_WINDOW = timedelta(minutes=10)
COUNTED_ENTRY_TYPES = {"TRANSFER_INTERNAL", "TRANSFER_EXTERNAL"}
MAX_INT64 = 9_223_372_036_854_775_807
BROKER_HEARTBEAT_MAX_AGE = timedelta(seconds=30)


class InvalidLedgerEvent(ValueError):
    """An EntryPosted payload does not satisfy the agreed event contract."""


def _uuid(value, field):
    try:
        return UUID(str(value))
    except (TypeError, ValueError, AttributeError) as exc:
        raise InvalidLedgerEvent(f"{field} must be a UUID") from exc


def _timestamp(value, field):
    try:
        result = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError) as exc:
        raise InvalidLedgerEvent(f"{field} must be an ISO-8601 timestamp") from exc
    if result.utcoffset() is None:
        raise InvalidLedgerEvent(f"{field} must include a timezone")
    return result.astimezone(UTC)


def _validate_event(envelope):
    if not isinstance(envelope, dict):
        raise InvalidLedgerEvent("event envelope must be an object")
    event_id = _uuid(envelope.get("event_id"), "event_id")
    event_version = envelope.get("event_version")
    if (
        envelope.get("event_type") != EVENT_TYPE
        or isinstance(event_version, bool)
        or not isinstance(event_version, int)
        or event_version != EVENT_VERSION
    ):
        raise InvalidLedgerEvent("unsupported event type or version")
    if envelope.get("producer") != "ledger":
        raise InvalidLedgerEvent("producer must be ledger")
    correlation_id = envelope.get("correlation_id")
    if not isinstance(correlation_id, str) or not correlation_id:
        raise InvalidLedgerEvent("correlation_id must be a non-empty string")
    occurred_at = _timestamp(envelope.get("occurred_at"), "occurred_at")
    data = envelope.get("data")
    if not isinstance(data, dict):
        raise InvalidLedgerEvent("data must be an object")
    entry_id = _uuid(data.get("entry_id"), "data.entry_id")
    entry_type = data.get("entry_type")
    if not isinstance(entry_type, str) or not entry_type or len(entry_type) > 64:
        raise InvalidLedgerEvent("data.entry_type must be a non-empty string of at most 64 characters")
    reverses = data.get("reverses_entry_id")
    if "reverses_entry_id" not in data:
        raise InvalidLedgerEvent("data.reverses_entry_id is required; use null when not a reversal")
    reverses_entry_id = _uuid(reverses, "data.reverses_entry_id") if reverses is not None else None
    if (
        entry_type.startswith("TRANSFER_")
        and entry_type not in COUNTED_ENTRY_TYPES
        and reverses_entry_id is None
    ):
        raise InvalidLedgerEvent(f"unsupported transfer entry_type: {entry_type}")
    aggregate_id = _uuid(envelope.get("aggregate_id"), "aggregate_id")
    if aggregate_id != entry_id:
        raise InvalidLedgerEvent("aggregate_id must equal data.entry_id")
    # S2 allows a null reference on journal lines such as opening balances.
    if "reference_id" not in data:
        raise InvalidLedgerEvent("missing data.reference_id")
    reference_id = data["reference_id"]
    if reference_id is not None or entry_type in COUNTED_ENTRY_TYPES:
        reference_id = _uuid(reference_id, "data.reference_id")
    entry_number = data.get("entry_number")
    if (
        isinstance(entry_number, bool)
        or not isinstance(entry_number, int)
        or not 1 <= entry_number <= MAX_INT64
    ):
        raise InvalidLedgerEvent("data.entry_number must be a positive integer")
    posted_at = _timestamp(data.get("posted_at"), "data.posted_at")
    if occurred_at != posted_at:
        raise InvalidLedgerEvent("occurred_at must equal data.posted_at")
    if (entry_type == "REVERSAL") != (reverses_entry_id is not None):
        raise InvalidLedgerEvent(
            "REVERSAL entries must reference the original entry, and only REVERSAL may do so"
        )
    if data.get("currency") != "IRR":
        raise InvalidLedgerEvent("data.currency must be IRR")
    lines = data.get("lines")
    if not isinstance(lines, list):
        raise InvalidLedgerEvent("data.lines must be an array")
    debits = []
    for line_number, line in enumerate(lines):
        if not isinstance(line, dict):
            raise InvalidLedgerEvent("each data.lines item must be an object")
        if line.get("direction") not in ("DEBIT", "CREDIT"):
            raise InvalidLedgerEvent("line direction must be DEBIT or CREDIT")
        account_id = _uuid(line.get("account_id"), "line.account_id")
        amount = line.get("amount")
        if isinstance(amount, bool) or not isinstance(amount, int) or not 1 <= amount <= MAX_INT64:
            raise InvalidLedgerEvent("line.amount must be a positive integer")
        if line["direction"] == "DEBIT":
            debits.append((line_number, account_id, amount))
    return {
        "event_id": event_id,
        "entry_id": entry_id,
        "reference_id": reference_id,
        "entry_type": entry_type,
        "occurred_at": occurred_at,
        "reverses_entry_id": reverses_entry_id,
        "debits": debits,
        "counts_toward_velocity": entry_type in COUNTED_ENTRY_TYPES and reverses_entry_id is None,
    }


def _ensure_consumer_state_initialized(now) -> None:
    """Atomically ensure the shared consumer state row exists without hot-row lock contention."""
    VelocityConsumerState.objects.bulk_create(
        [
            VelocityConsumerState(
                consumer=CONSUMER_NAME,
                queue_created_at=now,
                pending_messages=1,
            )
        ],
        ignore_conflicts=True,
    )
    VelocityConsumerState.objects.filter(consumer=CONSUMER_NAME, pending_messages=0).update(
        pending_messages=1
    )


def _claim_event_id(event_id: UUID, now) -> bool:
    """Atomically claim event_id in the durable inbox via INSERT ... ON CONFLICT DO NOTHING."""
    with connection.cursor() as cursor:
        cursor.execute(
            """
            INSERT INTO rsk_processed_ledger_events (event_id, processed_at)
            VALUES (%s, %s)
            ON CONFLICT (event_id) DO NOTHING
            RETURNING event_id
            """,
            [event_id, now],
        )
        return cursor.fetchone() is not None


def _insert_velocity_entry(parsed: dict) -> bool:
    """Atomically insert VelocityLedgerEntry via INSERT ... ON CONFLICT DO NOTHING."""
    with connection.cursor() as cursor:
        cursor.execute(
            """
            INSERT INTO rsk_velocity_ledger_entries
                (entry_id, reference_id, entry_type, occurred_at, reverses_entry_id, counts_toward_velocity)
            VALUES (%s, %s, %s, %s, %s, %s)
            ON CONFLICT (entry_id) DO NOTHING
            RETURNING entry_id
            """,
            [
                parsed["entry_id"],
                parsed["reference_id"],
                parsed["entry_type"],
                parsed["occurred_at"],
                parsed["reverses_entry_id"],
                parsed["counts_toward_velocity"],
            ],
        )
        return cursor.fetchone() is not None


def process_entry_posted(envelope):
    """Store an event and its debit facts once; caller must ACK only after return."""
    parsed = _validate_event(envelope)

    def _ingest() -> bool:
        with transaction.atomic():
            from assessments.quota import lock_account

            for account_id in sorted({account for _, account, _ in parsed["debits"]}, key=str):
                lock_account(account_id)
            now = timezone.now()
            _ensure_consumer_state_initialized(now)

            if not _claim_event_id(parsed["event_id"], now):
                return False

            if not _insert_velocity_entry(parsed):
                raise InvalidLedgerEvent("entry_id was already received with a different event_id")

            if parsed["counts_toward_velocity"]:
                VelocityDebitLine.objects.bulk_create(
                    [
                        VelocityDebitLine(
                            entry_id=parsed["entry_id"],
                            line_number=line_number,
                            account_id=account_id,
                            amount=amount,
                        )
                        for line_number, account_id, amount in parsed["debits"]
                    ]
                )
            return True

    if transaction.get_connection().in_atomic_block:
        return _ingest()
    return with_db_retry(_ingest)


def update_pending_message_count(count, dead_letter_count=0, *, broker_connected=True):
    now = timezone.now()
    pending = max(0, int(count))
    dead_letter = max(0, int(dead_letter_count))
    heartbeat = now if broker_connected else None

    with connection.cursor() as cursor:
        cursor.execute(
            """
            INSERT INTO rsk_velocity_consumer_state
                (consumer, queue_created_at, pending_messages, dead_letter_messages,
                 broker_connected, last_heartbeat_at)
            VALUES (%s, %s, %s, %s, %s, %s)
            ON CONFLICT (consumer) DO UPDATE
               SET pending_messages = EXCLUDED.pending_messages,
                   dead_letter_messages = EXCLUDED.dead_letter_messages,
                   broker_connected = EXCLUDED.broker_connected,
                   last_heartbeat_at = EXCLUDED.last_heartbeat_at
            """,
            [CONSUMER_NAME, now, pending, dead_letter, broker_connected, heartbeat],
        )


def mark_broker_disconnected():
    VelocityConsumerState.objects.filter(consumer=CONSUMER_NAME).update(broker_connected=False)


def velocity_data_is_complete(*, now=None):
    state = VelocityConsumerState.objects.filter(consumer=CONSUMER_NAME).first()
    if state is None:
        return False
    now = now or timezone.now()
    return (
        now >= state.queue_created_at + WARMUP_WINDOW
        and state.pending_messages == 0
        and state.dead_letter_messages == 0
        and state.broker_connected
        and state.last_heartbeat_at is not None
        and now - state.last_heartbeat_at <= BROKER_HEARTBEAT_MAX_AGE
    )


def daily_velocity_for_account(account_id, *, since, until=None):
    """Return (debit-entry count, debit amount) using event occurred_at timestamps."""
    until = until or timezone.now()
    reversed_entry_ids = VelocityLedgerEntry.objects.filter(
        reverses_entry_id__isnull=False
    ).values("reverses_entry_id")
    lines = VelocityDebitLine.objects.filter(
        account_id=account_id,
        entry__counts_toward_velocity=True,
        entry__occurred_at__gte=since,
        entry__occurred_at__lt=until,
    ).exclude(entry_id__in=reversed_entry_ids)
    totals = lines.aggregate(count=Count("entry_id", distinct=True), amount=Sum("amount"))
    return totals["count"] or 0, totals["amount"] or 0
