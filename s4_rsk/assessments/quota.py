from datetime import UTC

from django.conf import settings
from django.db.models import Count, Q, Sum
from django.utils import timezone

from assessments.models import DailyQuotaLock, DailyQuotaReservation, VelocityDebitLine, VelocityLedgerEntry


def lock_account(account_id):
    DailyQuotaLock.objects.get_or_create(account_id=account_id)
    DailyQuotaLock.objects.select_for_update().get(account_id=account_id)


def quota_totals(account_id, now):
    local_now = now.astimezone(settings.BUSINESS_TIMEZONE)
    day_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(UTC)
    reservations = DailyQuotaReservation.objects.filter(account_id=account_id).filter(
        Q(state=DailyQuotaReservation.State.RESERVED)
        | Q(state=DailyQuotaReservation.State.SETTLED, business_day=local_now.date())
    )
    reserved = reservations.aggregate(count=Count("transaction_id"), amount=Sum("amount"))
    reversed_ids = VelocityLedgerEntry.objects.filter(reverses_entry_id__isnull=False).values("reverses_entry_id")
    lines = VelocityDebitLine.objects.filter(
        account_id=account_id, entry__counts_toward_velocity=True,
        entry__occurred_at__gte=day_start, entry__occurred_at__lt=now,
    ).exclude(entry_id__in=reversed_ids).exclude(entry__reference_id__in=reservations.values("transaction_id"))
    posted = lines.aggregate(count=Count("entry_id", distinct=True), amount=Sum("amount"))
    return (reserved["count"] or 0) + (posted["count"] or 0), (reserved["amount"] or 0) + (posted["amount"] or 0)


def reserve_quota(*, transaction_id, account_id, amount, now=None):
    now = now or timezone.now()
    return DailyQuotaReservation.objects.create(
        transaction_id=transaction_id, account_id=account_id, amount=amount,
        business_day=now.astimezone(settings.BUSINESS_TIMEZONE).date(),
    )
