from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [("assessments", "0003_protect_decision_event")]

    operations = [
        migrations.CreateModel(
            name="ProcessedLedgerEvent",
            fields=[
                ("event_id", models.UUIDField(primary_key=True, serialize=False)),
                ("processed_at", models.DateTimeField(auto_now_add=True)),
            ],
            options={"db_table": "rsk_processed_ledger_events"},
        ),
        migrations.CreateModel(
            name="VelocityConsumerState",
            fields=[
                (
                    "consumer",
                    models.CharField(
                        default="risk.velocity-counters", max_length=64, primary_key=True, serialize=False
                    ),
                ),
                ("queue_created_at", models.DateTimeField()),
                ("pending_messages", models.PositiveIntegerField(default=0)),
                ("dead_letter_messages", models.PositiveIntegerField(default=0)),
                ("broker_connected", models.BooleanField(default=False)),
                ("last_heartbeat_at", models.DateTimeField(blank=True, null=True)),
            ],
            options={"db_table": "rsk_velocity_consumer_state"},
        ),
        migrations.CreateModel(
            name="VelocityLedgerEntry",
            fields=[
                ("entry_id", models.UUIDField(primary_key=True, serialize=False)),
                ("entry_type", models.CharField(max_length=64)),
                ("occurred_at", models.DateTimeField(db_index=True)),
                ("reverses_entry_id", models.UUIDField(blank=True, db_index=True, null=True)),
                ("counts_toward_velocity", models.BooleanField(default=False)),
            ],
            options={"db_table": "rsk_velocity_ledger_entries"},
        ),
        migrations.CreateModel(
            name="VelocityDebitLine",
            fields=[
                (
                    "id",
                    models.BigAutoField(
                        auto_created=True, primary_key=True, serialize=False, verbose_name="ID"
                    ),
                ),
                ("line_number", models.PositiveSmallIntegerField()),
                ("account_id", models.UUIDField(db_index=True)),
                ("amount", models.PositiveBigIntegerField()),
                (
                    "entry",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="debit_lines",
                        to="assessments.velocityledgerentry",
                    ),
                ),
            ],
            options={"db_table": "rsk_velocity_debit_lines"},
        ),
        migrations.AddConstraint(
            model_name="velocitydebitline",
            constraint=models.UniqueConstraint(fields=("entry", "line_number"), name="uq_velocity_entry_line"),
        ),
    ]
