from base64 import urlsafe_b64decode
from datetime import timedelta
import logging

from cryptography.hazmat.primitives.asymmetric import ec
from django.contrib.auth import get_user_model
from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .models import TaskPushDevice
from .service import endpoint_hash, key_material, valid_endpoint

logger = logging.getLogger(__name__)


def decode_key(value):
    return urlsafe_b64decode(value + "=" * (-len(value) % 4))


class Keys(serializers.Serializer):
    p256dh = serializers.RegexField(r"^[a-zA-Z0-9_-]{87}$")
    auth = serializers.RegexField(r"^[a-zA-Z0-9_-]{22}$")


class Subscription(serializers.Serializer):
    endpoint = serializers.URLField(max_length=2048)
    keys = Keys()

    def validate_endpoint(self, value):
        if not valid_endpoint(value):
            raise ValidationError("This browser push service is not supported.")
        return value

    def validate_keys(self, value):
        try:
            ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), decode_key(value["p256dh"]))
        except ValueError as error:
            raise ValidationError("The browser sent an invalid push key.") from error
        return value


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
def devices(request):
    material = key_material()
    if request.method == "GET":
        response = Response({"public_key": material[2] if material else None})
        response["Cache-Control"] = "private, no-store"
        return response
    if not material:
        return Response({"detail": "Desktop notifications are not configured."}, status=503)
    form = Subscription(data=request.data)
    if not form.is_valid():
        # Only fixed field names, never push URLs, subscription keys, or tokens.
        invalid = ", ".join(name for name in ("endpoint", "keys", "non_field_errors") if name in form.errors)
        logger.warning("Desktop push enrollment rejected invalid fields: %s", invalid or "unknown")
        raise ValidationError(form.errors)
    data = form.validated_data
    with transaction.atomic():
        # Serialize device limits for the same user across concurrent registrations.
        get_user_model().objects.select_for_update().only("pk").get(pk=request.user.pk)
        owned = TaskPushDevice.objects.filter(user=request.user)
        owned.filter(expires_at__lte=timezone.now()).delete()
        fingerprint = endpoint_hash(data["endpoint"])
        if owned.count() >= 10 and not owned.filter(endpoint_hash=fingerprint).exists():
            return Response({"detail": "Remove a desktop notification device before adding another."}, status=409)
        device, _ = TaskPushDevice.objects.select_for_update().get_or_create(
            endpoint_hash=fingerprint,
            defaults={
                "user": request.user, "endpoint": data["endpoint"], **data["keys"],
                "expires_at": timezone.now() + timedelta(days=90),
            },
        )
        if device.user_id != request.user.pk:
            return Response({"detail": "This browser already has a subscription for another account."}, status=409)
        device.p256dh = data["keys"]["p256dh"]
        device.auth = data["keys"]["auth"]
        device.expires_at = timezone.now() + timedelta(days=90)
        device.save(update_fields=("p256dh", "auth", "expires_at"))
    return Response({"id": device.pk})


@api_view(["DELETE"])
@permission_classes([IsAuthenticated])
def remove_device(request, device_id):
    get_object_or_404(TaskPushDevice, pk=device_id, user=request.user).delete()
    return Response(status=204)
