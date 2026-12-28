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
from common.permissions import IsRiskOperator
from common.schema import CORRELATION_HEADERS
from common.serializers import ProblemSerializer

from .models import ManualReviewItem, ReviewActionRequest, ReviewState
from .selectors import list_review_items
from .serializers import ReviewDecisionInputSerializer, ReviewItemSerializer
from .services import claim_review_item, decide_review_item


class ReviewQueuePagination(LabBankCursorPagination):
    ordering = ("-created_at", "-item_id")


def _parse_state_filter(raw_value: str | None) -> str | None:
    if raw_value is None:
        return None
    if raw_value in ReviewState.values:
        return raw_value
    raise serializers.ValidationError({"state": f"Must be one of {', '.join(ReviewState.values)}."})


class ManualReviewQueueListView(ListAPIView):
    """GET /api/v1/manual-review-queue"""

    serializer_class = ReviewItemSerializer
    permission_classes = (IsAuthenticated, IsRiskOperator)
    pagination_class = ReviewQueuePagination

    def get_queryset(self):
        state = _parse_state_filter(self.request.query_params.get("state"))
        return list_review_items(state=state)

    @extend_schema(
        operation_id="listManualReviewQueue",
        summary="List transactions waiting for a human decision",
        parameters=[
            *CORRELATION_HEADERS,
            OpenApiParameter(
                name="state",
                type=OpenApiTypes.STR,
                location=OpenApiParameter.QUERY,
                required=False,
                enum=list(ReviewState.values),
                description="Filter queue items by state (OPEN, CLAIMED, DECIDED).",
            ),
        ],
        responses={
            200: ReviewItemSerializer(many=True),
            (400, "application/problem+json"): ProblemSerializer,
            (401, "application/problem+json"): ProblemSerializer,
            (403, "application/problem+json"): ProblemSerializer,
        },
        tags=["Manual Review"],
    )
    def get(self, request: Request, *args, **kwargs) -> Response:
        return super().get(request, *args, **kwargs)


class ManualReviewClaimView(APIView):
    """POST /api/v1/manual-review-queue/{item_id}/claim"""

    permission_classes = (IsAuthenticated, IsRiskOperator)

    @extend_schema(
        operation_id="claimReviewItem",
        summary="Claim a queue item atomically",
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
            200: ReviewItemSerializer,
            (400, "application/problem+json"): ProblemSerializer,
            (401, "application/problem+json"): ProblemSerializer,
            (403, "application/problem+json"): ProblemSerializer,
            (404, "application/problem+json"): ProblemSerializer,
            (409, "application/problem+json"): ProblemSerializer,
        },
        tags=["Manual Review"],
    )
    def post(self, request: Request, item_id: uuid.UUID) -> Response:
        def perform():
            try:
                item = claim_review_item(actor=request.user, item_id=item_id)
            except ManualReviewItem.DoesNotExist as exc:
                raise Http404(f"Manual review item '{item_id}' was not found.") from exc

            return dict(ReviewItemSerializer(item).data)

        return idempotent_post(
            request, model=ReviewActionRequest,
            payload={"action": "claim", "item_id": str(item_id), "body": None},
            perform=perform, status_code=status.HTTP_200_OK,
        )


class ManualReviewDecisionView(APIView):
    """POST /api/v1/manual-review-queue/{item_id}/decision"""

    permission_classes = (IsAuthenticated, IsRiskOperator)

    @extend_schema(
        operation_id="decideReviewItem",
        summary="Final human decision on a claimed item",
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
        request=ReviewDecisionInputSerializer,
        responses={
            200: ReviewItemSerializer,
            (400, "application/problem+json"): ProblemSerializer,
            (401, "application/problem+json"): ProblemSerializer,
            (403, "application/problem+json"): ProblemSerializer,
            (404, "application/problem+json"): ProblemSerializer,
            (409, "application/problem+json"): ProblemSerializer,
        },
        tags=["Manual Review"],
    )
    def post(self, request: Request, item_id: uuid.UUID) -> Response:
        def perform():
            serializer = ReviewDecisionInputSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)

            try:
                item = decide_review_item(
                    actor=request.user,
                    item_id=item_id,
                    decision=serializer.validated_data["decision"],
                    reason=serializer.validated_data["reason"],
                )
            except ManualReviewItem.DoesNotExist as exc:
                raise Http404(f"Manual review item '{item_id}' was not found.") from exc

            return dict(ReviewItemSerializer(item).data)

        return idempotent_post(
            request, model=ReviewActionRequest,
            payload={"action": "decision", "item_id": str(item_id), "body": request.data},
            perform=perform, status_code=status.HTTP_200_OK,
        )
