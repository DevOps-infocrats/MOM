import logging
import smtplib

from django.core.exceptions import ImproperlyConfigured
from django.db import DatabaseError, transaction
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException, NotFound, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .models import OAuthApplicationConfiguration, PortalEmailConfiguration, PortalSettingsAuditEvent
from .permissions import IsPortalAdmin
from .security import PortalSettingsEncryptionError, encrypt_secret
from .serializers import EmailConfigurationInputSerializer, OAuthConfigurationInputSerializer
from .services import effective_smtp_configuration, oauth_application_configuration, safe_email_payload, safe_oauth_payload, send_smtp_test

logger = logging.getLogger(__name__)
SUPPORTED_PROVIDERS = {choice for choice, _label in OAuthApplicationConfiguration.Provider.choices}


class SettingsUnavailable(APIException):
    status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    default_detail = "Portal settings encryption is not configured. Add PORTAL_SETTINGS_ENCRYPTION_KEYS to the backend environment before saving secrets."
    default_code = "portal_settings_encryption_unavailable"


def _record(actor, category, action, fields=()):
    PortalSettingsAuditEvent.objects.create(actor=actor, category=category, action=action, changed_fields=list(fields))


@api_view(("GET", "PUT", "DELETE"))
@permission_classes((IsAuthenticated, IsPortalAdmin))
def email_settings(request):
    if request.method == "GET":
        return Response(safe_email_payload())
    if request.method == "DELETE":
        deleted, _ = PortalEmailConfiguration.objects.filter(pk=1).delete()
        if deleted:
            _record(request.user, "email", "reset_to_environment")
        return Response(safe_email_payload())

    serializer = EmailConfigurationInputSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    data = serializer.validated_data
    current = PortalEmailConfiguration.objects.filter(pk=1).first()
    try:
        encrypted_password = encrypt_secret(data.get("password", "")) if data.get("password") else (current.password_ciphertext if current else "")
    except PortalSettingsEncryptionError as exc:
        raise SettingsUnavailable() from exc
    if not encrypted_password:
        env_password = effective_smtp_configuration().get("password", "")
        if not env_password:
            raise ValidationError({"password": "Enter an SMTP password or configure one in the backend environment."})
    with transaction.atomic():
        PortalEmailConfiguration.objects.update_or_create(
            pk=1,
            defaults={
                "host": data["host"], "port": data["port"], "username": data.get("username", ""),
                "password_ciphertext": encrypted_password, "use_tls": data["use_tls"], "use_ssl": data["use_ssl"],
                "from_email": data["from_email"], "updated_by": request.user,
            },
        )
        _record(request.user, "email", "updated", ("host", "port", "username", "password", "use_tls", "use_ssl", "from_email"))
    return Response(safe_email_payload())


@api_view(("POST",))
@permission_classes((IsAuthenticated, IsPortalAdmin))
def email_test(request):
    serializer = EmailConfigurationInputSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    try:
        config = effective_smtp_configuration(serializer.validated_data)
        if not config["password"] and config["username"]:
            raise ValidationError({"password": "Enter the SMTP password or use the saved/environment password."})
        sent = send_smtp_test(config, request.user.email)
    except PortalSettingsEncryptionError as exc:
        raise SettingsUnavailable() from exc
    except (smtplib.SMTPException, OSError, TimeoutError, ValueError) as exc:
        logger.warning("Portal SMTP test failed (%s).", type(exc).__name__)
        return Response({"detail": "The test email could not be sent. Check the SMTP host, port, credentials, and TLS settings."}, status=status.HTTP_502_BAD_GATEWAY)
    if not sent:
        return Response({"detail": "The SMTP server did not accept the test message."}, status=status.HTTP_502_BAD_GATEWAY)
    _record(request.user, "email", "test_sent", ())
    return Response({"sent": True, "recipient": request.user.email})


@api_view(("GET", "PUT", "DELETE"))
@permission_classes((IsAuthenticated, IsPortalAdmin))
def oauth_settings(request, provider):
    if provider not in SUPPORTED_PROVIDERS:
        raise NotFound("This OAuth provider is not supported by the portal settings page.")
    if request.method == "GET":
        return Response(safe_oauth_payload(provider))
    if request.method == "DELETE":
        deleted, _ = OAuthApplicationConfiguration.objects.filter(provider=provider).delete()
        if deleted:
            _record(request.user, f"oauth:{provider}", "reset_to_environment")
        return Response(safe_oauth_payload(provider))

    serializer = OAuthConfigurationInputSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    data = serializer.validated_data
    current = OAuthApplicationConfiguration.objects.filter(provider=provider).first()
    try:
        encrypted_secret = encrypt_secret(data.get("client_secret", "")) if data.get("client_secret") else (current.client_secret_ciphertext if current else "")
    except PortalSettingsEncryptionError as exc:
        raise SettingsUnavailable() from exc
    if not encrypted_secret and not oauth_application_configuration(provider).get("client_secret"):
        raise ValidationError({"client_secret": "Enter the OAuth client secret or configure one in the backend environment."})
    with transaction.atomic():
        OAuthApplicationConfiguration.objects.update_or_create(
            provider=provider,
            defaults={"client_id": data.get("client_id", ""), "client_secret_ciphertext": encrypted_secret, "tenant_id": data.get("tenant_id", ""), "updated_by": request.user},
        )
        changed = ["client_id", "client_secret"] + (["tenant_id"] if provider == "microsoft" else [])
        _record(request.user, f"oauth:{provider}", "updated", changed)
    return Response(safe_oauth_payload(provider))
