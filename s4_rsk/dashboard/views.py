from drf_spectacular.utils import extend_schema
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from common.permissions import IsRiskManager
from common.serializers import ProblemSerializer
from dashboard import services
from dashboard.serializers import StatisticsQuerySerializer, StatisticsResponseSerializer


class RiskStatisticsView(APIView):
    """GET /api/v1/risk-statistics?start=...&end=... (US-03A)."""

    permission_classes = (IsAuthenticated, IsRiskManager)

    @extend_schema(
        operation_id="get_risk_statistics",
        parameters=[StatisticsQuerySerializer],
        responses={
            200: StatisticsResponseSerializer,
            400: ProblemSerializer,
            401: ProblemSerializer,
            403: ProblemSerializer,
        },
    )
    def get(self, request):
        query = StatisticsQuerySerializer(data=request.query_params)
        query.is_valid(raise_exception=True)

        statistics = services.build_statistics(**query.validated_data)
        return Response(StatisticsResponseSerializer(statistics).data)
