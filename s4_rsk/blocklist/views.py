import uuid

from django.http import Http404
from drf_spectacular.utils import OpenApiParameter, OpenApiTypes, extend_schema
from rest_framework import serializers, status
from rest_framework.generics import ListAPIView
from rest_framework.permissions import IsAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from common.idempotency import idempotent_post
from common.pagination import LabBankCursorPagination
from common.permissions import IsRiskManager
from common.schema import CORRELATION_HEADERS
from common.serializers import ProblemSerializer

from .models import BlockedIdentifier, BlockedIdentifierCreateRequest
from .selectors import list_blocked_identifiers
from .serializers import BlockedIdentifierInputSerializer, BlockedIdentifierSerializer
from .services import create_blocked_identifier, deactivate_blocked_identifier


def _parse_active_filter(raw_value: str | None) -> bool | None:
    if raw_value is None:
        return None
    normalized = raw_value.strip().lower()
    if normalized == "true":
        return True
    if normalized == "false":
        return False
    raise serializers.ValidationError({"active": "Must be a boolean ('true' or 'false')."})


class BlockedIdentifierListCreateView(ListAPIView):
    """
    GET  /api/v1/blocked-identifiers
    POST /api/v1/blocked-identifiers
    """

    serializer_class = BlockedIdentifierSerializer
    permission_classes = (IsAuthenticated, IsRiskManager)
    pagination_class = LabBankCursorPagination

    def get_queryset(self):
        active = _parse_active_filter(self.request.query_params.get("active"))
        return list_blocked_identifiers(active=active)

    @extend_schema(
        operation_id="listBlockedIdentifiers",
        summary="List blocked identifiers",
        parameters=[
            *CORRELATION_HEADERS,
            OpenApiParameter(
                name="active",
                type=OpenApiTypes.BOOL,
                location=OpenApiParameter.QUERY,
                required=False,
                description="Filter by active flag.",
            ),
        ],
        responses={
            200: BlockedIdentifierSerializer(many=True),
            (400, "application/problem+json"): ProblemSerializer,
            (401, "application/problem+json"): ProblemSerializer,
            (403, "application/problem+json"): ProblemSerializer,
        },
        tags=["Blocked Identifiers"],
    )
    def get(self, request: Request, *args, **kwargs) -> Response:
        return super().get(request, *args, **kwargs)

    @extend_schema(
        operation_id="createBlockedIdentifier",
        summary="Block an IBAN",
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
        request=BlockedIdentifierInputSerializer,
        responses={
            201: BlockedIdentifierSerializer,
            (400, "application/problem+json"): ProblemSerializer,
            (401, "application/problem+json"): ProblemSerializer,
            (403, "application/problem+json"): ProblemSerializer,
            (409, "application/problem+json"): ProblemSerializer,
        },
        tags=["Blocked Identifiers"],
    )
    def post(self, request: Request) -> Response:
        def perform():
            serializer = BlockedIdentifierInputSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)

            entry = create_blocked_identifier(actor=request.user, **serializer.validated_data)
            return dict(BlockedIdentifierSerializer(entry).data)

        return idempotent_post(
            request, model=BlockedIdentifierCreateRequest, payload=request.data,
            perform=perform, status_code=status.HTTP_201_CREATED,
        )


class BlockedIdentifierDetailView(APIView):
    """
    DELETE /api/v1/blocked-identifiers/{id}
    Deactivates a blocked identifier (soft delete)
    """

    permission_classes = (IsAuthenticated, IsRiskManager)

    @extend_schema(
        operation_id="deactivateBlockedIdentifier",
        summary="Deactivate a blocked identifier (soft delete, audit is kept)",
        parameters=CORRELATION_HEADERS,
        responses={
            204: None,
            (401, "application/problem+json"): ProblemSerializer,
            (403, "application/problem+json"): ProblemSerializer,
            (404, "application/problem+json"): ProblemSerializer,
        },
        tags=["Blocked Identifiers"],
    )
    def delete(self, request: Request, identifier_id: uuid.UUID) -> Response:
        try:
            deactivate_blocked_identifier(actor=request.user, identifier_id=identifier_id)
        except BlockedIdentifier.DoesNotExist as exc:
            raise Http404("Blocked identifier not found.") from exc
        return Response(status=status.HTTP_204_NO_CONTENT)
