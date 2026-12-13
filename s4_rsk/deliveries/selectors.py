from uuid import UUID

from django.db.models import QuerySet
from django.http import Http404

from .models import Delivery


def list_deliveries(*, status: str | None = None) -> QuerySet[Delivery]:
    """Return outbound decision deliveries newest first, optionally filtered by status."""
    queryset = Delivery.objects.all().order_by("-created_at", "-delivery_id")
    if status is not None:
        queryset = queryset.filter(status=status)
    return queryset


def get_delivery_by_id(*, delivery_id: UUID) -> Delivery:
    try:
        return Delivery.objects.get(pk=delivery_id)
    except Delivery.DoesNotExist as exc:
        raise Http404(f"Delivery '{delivery_id}' was not found.") from exc
