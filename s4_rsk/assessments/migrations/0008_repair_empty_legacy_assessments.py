from django.db import migrations


def repair_empty_legacy_table(apps, schema_editor):
    if schema_editor.connection.vendor != "postgresql":
        return
    with schema_editor.connection.cursor() as cursor:
        columns = {
            column.name
            for column in schema_editor.connection.introspection.get_table_description(cursor, "risk_assessments")
        }
        missing = {"transfer_type", "source_account_id", "destination_account_id"} - columns
        if not missing:
            return
        if missing != {"transfer_type", "source_account_id", "destination_account_id"} or "source_iban" not in columns:
            raise RuntimeError("Unexpected legacy assessment schema; manual migration is required.")
        cursor.execute("LOCK TABLE risk_assessments IN ACCESS EXCLUSIVE MODE")
        cursor.execute("SELECT EXISTS (SELECT 1 FROM risk_assessments)")
        if cursor.fetchone()[0]:
            raise RuntimeError("Legacy assessments contain data; a reviewed data migration is required.")
        cursor.execute("ALTER TABLE risk_assessments ADD COLUMN transfer_type varchar(10) NOT NULL")
        cursor.execute("ALTER TABLE risk_assessments ADD COLUMN source_account_id uuid NOT NULL")
        cursor.execute("ALTER TABLE risk_assessments ADD COLUMN destination_account_id uuid NULL")
        cursor.execute("ALTER TABLE risk_assessments ALTER COLUMN source_iban DROP NOT NULL")
        cursor.execute("ALTER TABLE risk_assessments ALTER COLUMN destination_iban DROP NOT NULL")
        cursor.execute("CREATE INDEX rsk_assessment_transfer_type_idx ON risk_assessments (transfer_type)")
        cursor.execute("CREATE INDEX rsk_assessment_source_account_idx ON risk_assessments (source_account_id)")
        cursor.execute("CREATE INDEX rsk_assessment_dest_account_idx ON risk_assessments (destination_account_id)")
        cursor.execute(
            "ALTER TABLE risk_assessments ADD CONSTRAINT chk_rsk_assessment_dest_by_transfer_type CHECK "
            "((transfer_type = 'INTERNAL' AND destination_account_id IS NOT NULL AND destination_iban IS NULL) "
            "OR (transfer_type = 'EXTERNAL' AND destination_account_id IS NULL AND destination_iban IS NOT NULL))"
        )


class Migration(migrations.Migration):
    dependencies = [("assessments", "0007_dailyquotalock_dailyquotareservation_and_more")]

    operations = [migrations.RunPython(repair_empty_legacy_table, migrations.RunPython.noop)]
