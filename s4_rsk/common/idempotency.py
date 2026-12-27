"""Shared POST replay policy. Each endpoint keeps its existing key namespace."""

import hashlib
import json
from uuid import UUID

from django.core.serializers.json import DjangoJSONEncoder
from django.db import transaction
from rest_framework import serializers
from rest_framework.response import Response

from common.exceptions import LabBankAPIException


def request_key(request):
    raw = request.headers.get("Idempotency-Key")
    if raw is None:
        return None
    try:
        return UUID(raw)
    except (ValueError, AttributeError) as exc:
        raise serializers.ValidationError({"Idempotency-Key": "Must be a UUID."}) from exc


def fingerprint_for(payload):
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), cls=DjangoJSONEncoder)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def verify_replay(record, actor, fingerprint):
    if record.actor_id != actor.pk or record.fingerprint != fingerprint:
        raise LabBankAPIException(
            "IDEMPOTENCY_KEY_REUSED", "Conflict",
            "Idempotency key already used with a different request or caller.", 409, "conflict",
        )
    if record.response is None:
        raise LabBankAPIException(
            "CONFLICT", "Conflict", "The first request did not complete. Please retry.", 409, "conflict",
        )
    return record.response


@transaction.atomic
def idempotent_post(request, *, model, payload, perform, status_code):
    """Claim the unique key, perform the write and store its response in one transaction."""
    key = request_key(request)
    if key is None:
        return Response(perform(), status=status_code)

    fingerprint = fingerprint_for(payload)
    record, created = model.objects.select_for_update().get_or_create(
        key=key, defaults={"actor": request.user, "fingerprint": fingerprint},
    )
    if not created:
        return Response(verify_replay(record, request.user, fingerprint), status=status_code)

    record.response = perform()
    record.save(update_fields=["response"])
    return Response(record.response, status=status_code)
