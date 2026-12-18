from importlib import import_module
from types import SimpleNamespace

import pytest
from django.db import connection, transaction

repair = import_module("assessments.migrations.0008_repair_empty_legacy_assessments").repair_empty_legacy_table


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("has_legacy_data", [False, True])
def test_legacy_schema_repair_preserves_existing_assessments(has_legacy_data):
    with transaction.atomic(), connection.cursor() as cursor:
        cursor.execute(
            "CREATE TEMP TABLE risk_assessments "
            "(source_iban varchar(26) NOT NULL, destination_iban varchar(26) NOT NULL) ON COMMIT DROP"
        )
        if has_legacy_data:
            cursor.execute("INSERT INTO risk_assessments VALUES ('old-source', 'old-destination')")
            with pytest.raises(RuntimeError, match="contain data"):
                repair(None, SimpleNamespace(connection=connection))
            cursor.execute("SELECT source_iban FROM risk_assessments")
            assert cursor.fetchone()[0] == "old-source"
        else:
            repair(None, SimpleNamespace(connection=connection))
            cursor.execute(
                "INSERT INTO risk_assessments (transfer_type, source_account_id, destination_account_id) "
                "VALUES ('INTERNAL', gen_random_uuid(), gen_random_uuid())"
            )
            cursor.execute("SELECT transfer_type FROM risk_assessments")
            assert cursor.fetchone()[0] == "INTERNAL"
