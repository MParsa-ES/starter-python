import uuid

from django.http import Http404
from drf_spectacular.utils import OpenApiParameter, OpenApiTypes, extend_schema
from rest_framework import serializers, status
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.generics import ListAPIView
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from common.idempotency import idempotent_post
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
        def perform():
            try:
                delivery = retry_delivery(actor=request.user, delivery_id=delivery_id)
            except Delivery.DoesNotExist as exc:
                raise Http404(f"Delivery '{delivery_id}' was not found.") from exc

            return dict(DeliverySerializer(delivery).data)

        return idempotent_post(
            request, model=DeliveryRetryRequest, payload={"action": "retry_delivery", "delivery_id": str(delivery_id)},
            perform=perform, status_code=status.HTTP_202_ACCEPTED,
        )
