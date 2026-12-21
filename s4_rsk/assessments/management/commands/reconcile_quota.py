import time
from random import uniform

from django.conf import settings
from django.core.management.base import BaseCommand
from django.db import transaction

from assessments.models import DailyQuotaReservation
from assessments.quota import lock_account
from integrations.payment_status import PaymentStatusUnavailable, fetch_payment_status


class Command(BaseCommand):
    help = "Reconcile pending daily quota reservations with S3 transfer status."

    def add_arguments(self, parser):
        parser.add_argument("--loop", action="store_true")
        parser.add_argument(
            "--interval", type=int,
            default=getattr(settings, "S3_QUOTA_POLL_INTERVAL_SECONDS", 60),
        )
        parser.add_argument(
            "--jitter", type=float,
            default=getattr(settings, "S3_QUOTA_POLL_JITTER_SECONDS", 5),
        )

    def handle(self, *args, **options):
        if options["interval"] < 1:
            raise ValueError("Interval must be positive")
        while True:
            self.reconcile()
            if not options["loop"]:
                return
            delay = options["interval"] + uniform(0, max(0, options["jitter"]))
            time.sleep(delay)

    def reconcile(self):
        identifiers = DailyQuotaReservation.objects.filter(
            state=DailyQuotaReservation.State.RESERVED
        ).values_list("transaction_id", flat=True).iterator()
        for identifier in identifiers:
            try:
                result = fetch_payment_status(
                    identifier, base_url=settings.S3_PAY_BASE_URL,
                    token=getattr(settings, "S3_PAY_STATUS_TOKEN", None),
                )
            except PaymentStatusUnavailable:
                continue
            if result.status not in {"SETTLED", "FAILED", "RISK_REJECTED", "HOLD_FAILED"}:
                continue
            with transaction.atomic():
                reservation = DailyQuotaReservation.objects.get(pk=identifier)
                lock_account(reservation.account_id)
                reservation = DailyQuotaReservation.objects.select_for_update().get(pk=identifier)
                if reservation.state != DailyQuotaReservation.State.RESERVED or reservation.amount != result.amount:
                    continue
                if result.status == "SETTLED":
                    reservation.state = DailyQuotaReservation.State.SETTLED
                else:
                    reservation.state = DailyQuotaReservation.State.RELEASED
                reservation.save(update_fields=["state", "business_day", "updated_at"])
