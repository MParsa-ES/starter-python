import uuid

import pytest
from django.test import Client


@pytest.mark.django_db
def test_metrics_endpoint_exposes_red_histogram_with_nfr_bucket():
    client = Client()
    # Hit a parameterized route to ensure the route label uses a template, not the UUID.
    decision_id = uuid.uuid4()
    client.get(f"/api/v1/risk-assessments/{decision_id}")

    response = client.get("/metrics")
    assert response.status_code == 200
    assert "text/plain" in response["Content-Type"]

    body = response.content.decode("utf-8")
    assert "http_request_duration_seconds_bucket" in body
    assert 'le="0.2"' in body
    assert 'route="/api/v1/risk-assessments/{decision_id}"' in body
    assert str(decision_id) not in body


@pytest.mark.django_db
def test_metrics_excludes_health_ready_and_metrics_paths():
    client = Client()
    client.get("/health")
    client.get("/ready")
    response = client.get("/metrics")
    assert response.status_code == 200

    body = response.content.decode("utf-8")
    assert 'route="/health"' not in body
    assert 'route="/ready"' not in body
    assert 'route="/metrics"' not in body
