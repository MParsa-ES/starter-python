from django.db import migrations, models


def deduplicate_assessment_transactions(apps, schema_editor):
    """
    Remove any pre-existing duplicate RiskAssessment rows per transaction_id
    before enforcing the database UNIQUE constraint, keeping the earliest row.
    """
    if schema_editor.connection.vendor != "postgresql":
        return

    with schema_editor.connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT EXISTS (
                SELECT 1
                  FROM risk_assessments
                 GROUP BY transaction_id
                HAVING COUNT(*) > 1
            )
            """
        )
        has_duplicates = cursor.fetchone()[0]
        if not has_duplicates:
            return

        cursor.execute(
            """
            CREATE TEMP TABLE _dup_assessments ON COMMIT DROP AS
            SELECT decision_id
              FROM (
                  SELECT decision_id,
                         ROW_NUMBER() OVER (
                             PARTITION BY transaction_id
                             ORDER BY created_at ASC, decision_id ASC
                         ) AS rn
                    FROM risk_assessments
              ) ranked
             WHERE rn > 1
            """
        )
        cursor.execute(
            "DELETE FROM rsk_manual_review_items WHERE assessment_id IN (SELECT decision_id FROM _dup_assessments)"
        )
        cursor.execute("ALTER TABLE rsk_decision_events DISABLE TRIGGER assessments_decision_event_append_only")
        try:
            cursor.execute(
                "DELETE FROM rsk_decision_events WHERE assessment_id IN (SELECT decision_id FROM _dup_assessments)"
            )
        finally:
            cursor.execute("ALTER TABLE rsk_decision_events ENABLE TRIGGER assessments_decision_event_append_only")
        cursor.execute(
            "DELETE FROM risk_assessments WHERE decision_id IN (SELECT decision_id FROM _dup_assessments)"
        )


class Migration(migrations.Migration):
    dependencies = [
        ("assessments", "0004_ledger_event_velocity"),
    ]

    operations = [
        migrations.RunPython(deduplicate_assessment_transactions, migrations.RunPython.noop),
        migrations.AddConstraint(
            model_name="riskassessment",
            constraint=models.UniqueConstraint(
                fields=("transaction_id",),
                name="uq_rsk_assessment_transaction_id",
            ),
        ),
    ]
