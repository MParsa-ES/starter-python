from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("assessments", "0005_unique_assessment_transaction_id"),
    ]

    operations = [
        migrations.AddConstraint(
            model_name="velocitydebitline",
            constraint=models.CheckConstraint(
                condition=models.Q(("amount__gt", 0)),
                name="chk_rsk_velocity_debit_amount_positive",
            ),
        ),
    ]
