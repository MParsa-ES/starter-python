import pytest
from django.contrib.auth.models import Group
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from common.openapi_contract import assert_response_matches
from dashboard import selectors

PATH = "/risk-statistics"
URL = f"/api/v1{PATH}"
RANGE = {"start": "2026-10-24T00:00:00Z", "end": "2026-10-25T00:00:00Z"}
REVERSED = {"start": "2026-10-25T00:00:00Z", "end": "2026-10-24T00:00:00Z"}


@pytest.fixture
def manager_client(db, django_user_model):
    manager = django_user_model.objects.create_user(username="dashboard-manager")
    manager.groups.add(Group.objects.get_or_create(name="manager")[0])
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(manager)}")
    return client


@pytest.mark.openapi
def test_anonymous_request_returns_401():
    response = APIClient().get(URL, RANGE)

    assert response.status_code == 401
    assert response["Content-Type"].startswith("application/problem+json")
    assert response.data["status"] == 401
    assert_response_matches(response, path_template=PATH, method="GET")


@pytest.mark.openapi
@pytest.mark.parametrize("role", ["operator", "analyst", "payment_service", None])
def test_non_manager_returns_403(db, django_user_model, role):
    user = django_user_model.objects.create_user(username="non-manager", is_staff=role is None)
    if role:
        user.groups.add(Group.objects.get_or_create(name=role)[0])
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(user)}")

    response = client.get(URL, RANGE)

    assert response.status_code == 403
    assert response["Content-Type"].startswith("application/problem+json")
    assert response.data["status"] == 403
    assert_response_matches(response, path_template=PATH, method="GET")


@pytest.mark.openapi
def test_valid_range_returns_statistics(monkeypatch, manager_client):
    monkeypatch.setattr(
        selectors, "count_decisions_by_type", lambda start, end: {"APPROVE": 5, "REJECT": 1}
    )
    monkeypatch.setattr(selectors, "count_open_review_items", lambda: 2)

    response = manager_client.get(URL, RANGE)

    assert response.status_code == 200
    assert response.data["decisions"] == {"APPROVE": 5, "REVIEW": 0, "REJECT": 1}
    assert response.data["queue_size_now"] == 2
    assert_response_matches(response, path_template=PATH, method="GET")


@pytest.mark.openapi
def test_reversed_range_returns_400_problem_details(manager_client):
    response = manager_client.get(URL, REVERSED)

    assert response.status_code == 400
    assert response["Content-Type"].startswith("application/problem+json")
    assert response.data["code"] == "VALIDATION_ERROR"
    assert response.data["status"] == 400
    assert_response_matches(response, path_template=PATH, method="GET")


def test_missing_parameters_return_400(manager_client):
    response = manager_client.get(URL)

    assert response.status_code == 400
    assert response.data["code"] == "VALIDATION_ERROR"


def test_response_carries_the_correlation_header(monkeypatch, manager_client):
    monkeypatch.setattr(selectors, "count_decisions_by_type", lambda start, end: {})
    monkeypatch.setattr(selectors, "count_open_review_items", lambda: 0)

    response = manager_client.get(URL, RANGE)

    assert response.status_code == 200
    assert response["X-Correlation-ID"]
