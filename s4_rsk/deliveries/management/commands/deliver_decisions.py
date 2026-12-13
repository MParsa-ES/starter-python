"""Background outbox relay that dispatches PENDING manual-review deliveries to S3-PAY."""

import logging
import time

from django.core.management.base import BaseCommand
from django.db import DatabaseError

from deliveries.services import dispatch_pending_deliveries

logger = logging.getLogger(__name__)


class Command(BaseCommand):
    help = "Dispatch PENDING manual-review decision callbacks from the outbox to S3-PAY"

    def add_arguments(self, parser):
        parser.add_argument(
            "--once",
            action="store_true",
            help="Process currently pending deliveries once and exit.",
        )
        parser.add_argument(
            "--poll-interval",
            type=float,
            default=2.0,
            help="Seconds to sleep between outbox polls (default: 2.0).",
        )

    def handle(self, *args, **options):
        run_once = options["once"]
        poll_interval = max(0.1, float(options["poll_interval"]))
        self.stdout.write("Starting S4-RSK decision delivery outbox worker")

        while True:
            try:
                processed = dispatch_pending_deliveries()
                if processed:
                    logger.info("Dispatched %s pending decision deliveries", processed)
            except DatabaseError:
                logger.exception("Database error polling decision deliveries")
            if run_once:
                return
            time.sleep(poll_interval)
