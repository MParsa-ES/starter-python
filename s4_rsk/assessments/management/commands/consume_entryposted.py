"""Run the durable S2 EntryPosted consumer for S4 velocity counters."""

import json
import logging
import os
import time

import pika
from django.core.management.base import BaseCommand, CommandError

from assessments.ledger_events import (
    QUEUE_NAME,
    InvalidLedgerEvent,
    mark_broker_disconnected,
    process_entry_posted,
    update_pending_message_count,
)

logger = logging.getLogger(__name__)
EXCHANGE_NAME = "labbank.events"
ROUTING_KEY = "ledger.EntryPosted"
DLQ_NAME = f"{QUEUE_NAME}.dlq"


class Command(BaseCommand):
    help = "Consume durable ledger.EntryPosted events and update S4 velocity history"

    def handle(self, *args, **options):
        broker_url = os.environ.get("RABBITMQ_URL")
        if not broker_url:
            raise CommandError("RABBITMQ_URL must be configured")

        backoff = 1
        while True:
            connection = None
            try:
                params = pika.URLParameters(broker_url)
                params.heartbeat = 30
                params.blocked_connection_timeout = 30
                connection = pika.BlockingConnection(params)
                channel = connection.channel()
                channel.exchange_declare(exchange=EXCHANGE_NAME, exchange_type="topic", durable=True)
                channel.queue_declare(queue=DLQ_NAME, durable=True)
                channel.queue_declare(
                    queue=QUEUE_NAME,
                    durable=True,
                    arguments={
                        "x-dead-letter-exchange": "",
                        "x-dead-letter-routing-key": DLQ_NAME,
                    },
                )
                channel.queue_bind(queue=QUEUE_NAME, exchange=EXCHANGE_NAME, routing_key=ROUTING_KEY)
                channel.basic_qos(prefetch_count=1)

                def refresh_backlog(ch):
                    pending = ch.queue_declare(queue=QUEUE_NAME, passive=True).method.message_count
                    dead_letter = ch.queue_declare(queue=DLQ_NAME, passive=True).method.message_count
                    update_pending_message_count(pending, dead_letter)

                def heartbeat():
                    refresh_backlog(channel)
                    connection.call_later(5, heartbeat)

                refresh_backlog(channel)
                connection.call_later(5, heartbeat)

                def on_message(ch, method, properties, body):
                    try:
                        envelope = json.loads(body)
                        created = process_entry_posted(envelope)
                    except (json.JSONDecodeError, InvalidLedgerEvent) as exc:
                        logger.error("Rejected invalid EntryPosted event: %s", exc)
                        ch.basic_nack(delivery_tag=method.delivery_tag, requeue=False)
                        pending = ch.queue_declare(queue=QUEUE_NAME, passive=True).method.message_count
                        dead_letter = ch.queue_declare(queue=DLQ_NAME, passive=True).method.message_count
                        update_pending_message_count(pending, dead_letter)
                        return
                    except Exception:
                        logger.exception("EntryPosted processing failed; message will be retried")
                        ch.basic_nack(delivery_tag=method.delivery_tag, requeue=True)
                        ch.stop_consuming()
                        return

                    logger.info(
                        "EntryPosted committed instance=%s created=%s event_id=%s correlation_id=%s",
                        os.environ.get("INSTANCE_NAME", "s4-rsk-velocity-consumer"),
                        created,
                        envelope.get("event_id"),
                        envelope.get("correlation_id"),
                    )

                    ch.basic_ack(delivery_tag=method.delivery_tag)
                    refresh_backlog(ch)

                channel.basic_consume(
                    queue=QUEUE_NAME,
                    on_message_callback=on_message,
                    auto_ack=False,
                )
                self.stdout.write(f"Consuming {ROUTING_KEY} from {QUEUE_NAME}")
                backoff = 1
                channel.start_consuming()
            except (pika.exceptions.AMQPError, OSError) as exc:
                logger.error("RabbitMQ connection failed: %s", exc)
                try:
                    mark_broker_disconnected()
                except Exception:
                    logger.exception("Could not persist RabbitMQ disconnected state")
            finally:
                if connection is not None and connection.is_open:
                    connection.close()
            time.sleep(backoff)
            backoff = min(backoff * 2, 30)
