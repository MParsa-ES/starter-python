import hashlib
import json
import uuid

from django.core.serializers.json import DjangoJSONEncoder
from django.db import connection, transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, OpenApiTypes, extend_schema
from rest_framework import serializers, status
from rest_framework.generics import ListAPIView
from rest_framework.permissions import IsAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from assessments.models import AssessmentCreateRequest, DecisionReason, RiskAssessment
from assessments.selectors import get_assessment_by_decision_id
from assessments.serializers import (
    DecisionExplanationSerializer,
    DecisionExplanationSummarySerializer,
    RiskAssessmentDetailResponseSerializer,
    RiskAssessmentRequestSerializer,
    RiskAssessmentResponseSerializer,
)
from assessments.services import (
    evaluate_and_persist_assessment,
    fetch_ledger_history_for_assessment,
)
from common.concurrency import with_db_retry
from common.exceptions import LabBankAPIException
from common.pagination import LabBankCursorPagination
from common.permissions import CanReadDecisionHistory, IsPaymentService
from common.serializers import ProblemSerializer


def _claim_assessment_idempotency_key(
    *,
    key: uuid.UUID,
    actor_id: int,
    fingerprint: str,
) -> int | None:
    """
    Atomically claim an Idempotency-Key inside the current transaction using
    PostgreSQL INSERT ... ON CONFLICT DO NOTHING so the UNIQUE(key) index arbitrates.
    Returns the new row id if claimed, or None if the key already exists.
    """
    with connection.cursor() as cursor:
        cursor.execute(
            """
            INSERT INTO rsk_assessment_create_requests
                (key, actor_id, fingerprint, response, created_at)
            VALUES (%s, %s, %s, NULL, %s)
            ON CONFLICT (key) DO NOTHING
            RETURNING id
            """,
            [key, actor_id, fingerprint, timezone.now()],
        )
        row = cursor.fetchone()
        return int(row[0]) if row is not None else None


class RiskAssessmentCreateAPIView(APIView):
    """
    POST /api/v1/risk-assessments
    Evaluates a payment transaction and persists the initial risk decision (US-01A / US-01B).
    """

    permission_classes = (IsAuthenticated, IsPaymentService)

    @extend_schema(
        operation_id="createRiskAssessment",
        summary="Evaluate transaction risk and persist decision",
        parameters=[
            OpenApiParameter(
                name="X-Service-Key",
                type=OpenApiTypes.STR,
                location=OpenApiParameter.HEADER,
                required=True,
                description="Payment service credential, supplied in addition to its bearer token.",
            ),
            OpenApiParameter(
                name="Idempotency-Key",
                type=OpenApiTypes.UUID,
                location=OpenApiParameter.HEADER,
                required=False,
                description="Unique key to guarantee idempotent assessment creation.",
            ),
            OpenApiParameter(
                name="X-Correlation-ID",
                type=OpenApiTypes.STR,
                location=OpenApiParameter.HEADER,
                required=False,
                description="Distributed tracing correlation identifier.",
            ),
        ],
        request=RiskAssessmentRequestSerializer,
        responses={
            201: RiskAssessmentResponseSerializer,
            400: ProblemSerializer,
            409: ProblemSerializer,
            503: ProblemSerializer,
        },
        tags=["Risk Assessments"],
    )
    def post(self, request: Request) -> Response:
        raw_key = request.headers.get("Idempotency-Key")
        idempotency_key: uuid.UUID | None = None
        if raw_key is not None:
            try:
                idempotency_key = uuid.UUID(raw_key)
            except (ValueError, AttributeError) as exc:
                raise serializers.ValidationError({"Idempotency-Key": "Must be a UUID."}) from exc

        fingerprint = hashlib.sha256(
            json.dumps(request.data, sort_keys=True, separators=(",", ":"), cls=DjangoJSONEncoder).encode("utf-8")
        ).hexdigest()

        if idempotency_key is not None:
            existing = AssessmentCreateRequest.objects.filter(key=idempotency_key).first()
            if existing is not None:
                if existing.actor_id != request.user.pk or existing.fingerprint != fingerprint:
                    raise LabBankAPIException(
                        code="IDEMPOTENCY_KEY_REUSED",
                        title="Conflict",
                        detail="Idempotency key already used with a different request payload or caller.",
                        status_code=status.HTTP_409_CONFLICT,
                        type_slug="conflict",
                    )
                if existing.response is not None:
                    return Response(existing.response, status=status.HTTP_201_CREATED)

        input_serializer = RiskAssessmentRequestSerializer(data=request.data)
        input_serializer.is_valid(raise_exception=True)
        validated_data = input_serializer.validated_data

        # External HTTP call to S2-LDG MUST happen outside any locked DB transaction.
        ledger_history = fetch_ledger_history_for_assessment(
            source_account_id=validated_data["source_account_id"],
        )

        def _execute() -> Response:
            with transaction.atomic():
                record_id: int | None = None
                if idempotency_key is not None:
                    record_id = _claim_assessment_idempotency_key(
                        key=idempotency_key,
                        actor_id=request.user.pk,
                        fingerprint=fingerprint,
                    )
                    if record_id is None:
                        record = AssessmentCreateRequest.objects.filter(key=idempotency_key).first()
                        if record is None:
                            raise LabBankAPIException(
                                code="CONFLICT",
                                title="Conflict",
                                detail="A concurrent request with this Idempotency-Key did not complete; please retry.",
                                status_code=status.HTTP_409_CONFLICT,
                                type_slug="conflict",
                            )
                        if record.actor_id != request.user.pk or record.fingerprint != fingerprint:
                            raise LabBankAPIException(
                                code="IDEMPOTENCY_KEY_REUSED",
                                title="Conflict",
                                detail="Idempotency key already used with a different request payload or caller.",
                                status_code=status.HTTP_409_CONFLICT,
                                type_slug="conflict",
                            )
                        if record.response is None:
                            raise LabBankAPIException(
                                code="CONFLICT",
                                title="Conflict",
                                detail="A request with this Idempotency-Key is already in progress.",
                                status_code=status.HTTP_409_CONFLICT,
                                type_slug="conflict",
                            )
                        return Response(record.response, status=status.HTTP_201_CREATED)

                assessment = evaluate_and_persist_assessment(
                    **validated_data,
                    ledger_history=ledger_history,
                    ledger_history_prefetched=True,
                )

                data = dict(RiskAssessmentResponseSerializer(assessment).data)
                if record_id is not None:
                    AssessmentCreateRequest.objects.filter(pk=record_id).update(response=data)

                return Response(data, status=status.HTTP_201_CREATED)

        return with_db_retry(_execute)


class RiskAssessmentDetailAPIView(APIView):
    """
    GET /api/v1/risk-assessments/{decision_id}
    Retrieves a previously evaluated risk assessment and its reasons (US-01A).
    """

    permission_classes = (IsAuthenticated, IsPaymentService)

    @extend_schema(
        operation_id="getRiskAssessmentById",
        summary="Retrieve a risk assessment decision by decision_id",
        parameters=[
            OpenApiParameter(
                name="X-Service-Key",
                type=OpenApiTypes.STR,
                location=OpenApiParameter.HEADER,
                required=True,
                description="Payment service credential, supplied in addition to its bearer token.",
            ),
        ],
        responses={
            200: RiskAssessmentDetailResponseSerializer,
            404: ProblemSerializer,
        },
        tags=["Risk Assessments"],
    )
    def get(self, request: Request, decision_id) -> Response:
        assessment = get_assessment_by_decision_id(decision_id=decision_id)
        output_serializer = RiskAssessmentDetailResponseSerializer(assessment)
        return Response(output_serializer.data, status=status.HTTP_200_OK)


class DecisionExplanationSummaryView(APIView):
    permission_classes = (IsAuthenticated, CanReadDecisionHistory)

    @extend_schema(
        operation_id="getDecisionExplanationSummary",
        summary="Retrieve the recorded initial decision",
        responses={200: DecisionExplanationSummarySerializer, 401: ProblemSerializer,
                   403: ProblemSerializer, 404: ProblemSerializer},
        tags=["Risk Assessments"],
    )
    def get(self, request, decision_id):
        assessment = get_object_or_404(RiskAssessment, pk=decision_id)
        return Response(DecisionExplanationSummarySerializer(assessment).data)


class ExplanationPagination(LabBankCursorPagination):
    ordering = ("created_at", "id")


class DecisionExplanationView(ListAPIView):
    permission_classes = (IsAuthenticated, CanReadDecisionHistory)
    serializer_class = DecisionExplanationSerializer
    pagination_class = ExplanationPagination

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):
            return DecisionReason.objects.none()
        assessment = get_object_or_404(RiskAssessment, pk=self.kwargs["decision_id"])
        return assessment.reasons.all().order_by("created_at", "id")

    @extend_schema(
        operation_id="listDecisionExplanations",
        summary="List the recorded reasons for an assessment",
        responses={200: DecisionExplanationSerializer(many=True), 401: ProblemSerializer,
                   403: ProblemSerializer, 404: ProblemSerializer},
        tags=["Risk Assessments"],
    )
    def get(self, request, *args, **kwargs):
        return super().get(request, *args, **kwargs)
