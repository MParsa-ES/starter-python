import hashlib
import json
import uuid

from django.core.serializers.json import DjangoJSONEncoder
from django.db import transaction
from django.http import Http404
from drf_spectacular.utils import OpenApiParameter, OpenApiTypes, extend_schema
from rest_framework import serializers, status
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.generics import ListAPIView
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from common.exceptions import LabBankAPIException
from common.pagination import LabBankCursorPagination
from common.permissions import CanManageDeliveries
from common.schema import CORRELATION_HEADERS
from common.serializers import ProblemSerializer

from .callback_auth import build_jwks_document
from .models import Delivery, DeliveryRetryRequest, DeliveryStatus
from .selectors import list_deliveries
from .serializers import DeliverySerializer
from .services import retry_delivery


class DeliveryPagination(LabBankCursorPagination):
    ordering = ("-created_at", "-delivery_id")


def _parse_status_filter(raw_value: str | None) -> str | None:
    if raw_value is None:
        return None
    if raw_value in DeliveryStatus.values:
        return raw_value
    raise serializers.ValidationError({"status": f"Must be one of {', '.join(DeliveryStatus.values)}."})


def _parse_idempotency_key(request: Request) -> uuid.UUID | None:
    raw_key = request.headers.get("Idempotency-Key")
    if raw_key is None:
        return None
    try:
        return uuid.UUID(raw_key)
    except (ValueError, AttributeError) as exc:
        raise serializers.ValidationError({"Idempotency-Key": "Must be a UUID."}) from exc


@extend_schema(
    operation_id="getCallbackJwks",
    summary="Public JWKS keys for verifying S4-RSK outbound callback JWTs",
    auth=[],
    parameters=CORRELATION_HEADERS,
    responses={200: dict},
    tags=["Operations"],
)
@api_view(["GET"])
@authentication_classes([])
@permission_classes([AllowAny])
def jwks_view(request: Request) -> Response:
    """Exposes S4-RSK RSA public keys (RFC 7517) for S3-PAY callback JWT verification."""
    return Response(build_jwks_document(), status=status.HTTP_200_OK)


class DeliveryListView(ListAPIView):
    """GET /api/v1/deliveries"""

    serializer_class = DeliverySerializer
    permission_classes = (IsAuthenticated, CanManageDeliveries)
    pagination_class = DeliveryPagination

    def get_queryset(self):
        status_filter = _parse_status_filter(self.request.query_params.get("status"))
        return list_deliveries(status=status_filter)

    @extend_schema(
        operation_id="listDeliveries",
        summary="Delivery status of decisions sent to S3-PAY",
        parameters=[
            *CORRELATION_HEADERS,
            OpenApiParameter(
                name="status",
                type=OpenApiTypes.STR,
                location=OpenApiParameter.QUERY,
                required=False,
                enum=list(DeliveryStatus.values),
                description="Filter deliveries by status (PENDING, DELIVERED, FAILED).",
            ),
        ],
        responses={
            200: DeliverySerializer(many=True),
            (400, "application/problem+json"): ProblemSerializer,
            (401, "application/problem+json"): ProblemSerializer,
            (403, "application/problem+json"): ProblemSerializer,
            (404, "application/problem+json"): ProblemSerializer,
        },
        tags=["Deliveries"],
    )
    def get(self, request: Request, *args, **kwargs) -> Response:
        return super().get(request, *args, **kwargs)


class DeliveryRetryView(APIView):
    """POST /api/v1/deliveries/{delivery_id}/retry"""

    permission_classes = (IsAuthenticated, CanManageDeliveries)

    @extend_schema(
        operation_id="retryDelivery",
        summary="Retry a failed delivery manually",
        parameters=[
            *CORRELATION_HEADERS,
            OpenApiParameter(
                name="Idempotency-Key",
                type=OpenApiTypes.UUID,
                location=OpenApiParameter.HEADER,
                required=False,
                description="UUID for safe POST retries.",
            ),
        ],
        request=None,
        responses={
            202: DeliverySerializer,
            (400, "application/problem+json"): ProblemSerializer,
            (401, "application/problem+json"): ProblemSerializer,
            (403, "application/problem+json"): ProblemSerializer,
            (404, "application/problem+json"): ProblemSerializer,
            (409, "application/problem+json"): ProblemSerializer,
        },
        tags=["Deliveries"],
    )
    def post(self, request: Request, delivery_id: uuid.UUID) -> Response:
        idempotency_key = _parse_idempotency_key(request)
        fingerprint = hashlib.sha256(
            json.dumps(
                {"action": "retry_delivery", "delivery_id": str(delivery_id)},
                sort_keys=True,
                separators=(",", ":"),
                cls=DjangoJSONEncoder,
            ).encode("utf-8")
        ).hexdigest()

        with transaction.atomic():
            record: DeliveryRetryRequest | None = None
            if idempotency_key is not None:
                record, created = DeliveryRetryRequest.objects.get_or_create(
                    key=idempotency_key,
                    defaults={"actor": request.user, "fingerprint": fingerprint},
                )
                if not created:
                    record = DeliveryRetryRequest.objects.select_for_update().get(pk=record.pk)
                    if record.actor_id != request.user.pk or record.fingerprint != fingerprint:
                        raise LabBankAPIException(
                            code="IDEMPOTENCY_KEY_REUSED",
                            title="Conflict",
                            detail="Idempotency key already used with a different request or caller.",
                            status_code=status.HTTP_409_CONFLICT,
                            type_slug="conflict",
                        )
                    return Response(record.response, status=status.HTTP_202_ACCEPTED)

            try:
                delivery = retry_delivery(actor=request.user, delivery_id=delivery_id)
            except Delivery.DoesNotExist as exc:
                raise Http404(f"Delivery '{delivery_id}' was not found.") from exc

            data = dict(DeliverySerializer(delivery).data)
            if record is not None:
                record.response = data
                record.save(update_fields=["response"])

            return Response(data, status=status.HTTP_202_ACCEPTED)
