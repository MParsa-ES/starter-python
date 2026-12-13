from rest_framework import serializers

from .models import Delivery


class DeliverySerializer(serializers.ModelSerializer):
    decision_id = serializers.UUIDField(source="assessment_id", read_only=True)

    class Meta:
        model = Delivery
        fields = (
            "delivery_id",
            "decision_id",
            "transaction_id",
            "status",
            "attempts",
            "last_error",
            "created_at",
        )
        read_only_fields = fields
