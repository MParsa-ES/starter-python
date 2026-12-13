from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from common.schema import CORRELATION_HEADERS

from .callback_auth import build_jwks_document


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
def jwks_view(request):
    """Exposes S4-RSK RSA public keys (RFC 7517) for S3-PAY callback JWT verification."""
    return Response(build_jwks_document(), status=status.HTTP_200_OK)
