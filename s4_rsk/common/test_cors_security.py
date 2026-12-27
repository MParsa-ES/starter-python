from django.test import override_settings
from rest_framework.test import APIClient


@override_settings(CORS_ALLOWED_ORIGINS=["http://localhost:5173"], CORS_ALLOW_ALL_ORIGINS=False)
def test_unknown_origin_does_not_receive_cors_access():
    response = APIClient().get("/health", HTTP_ORIGIN="https://evil.example")
    assert response.status_code == 200
    assert "Access-Control-Allow-Origin" not in response
