"""Single-use, purpose-bound password recovery challenges."""
import base64
import secrets
import uuid

from cryptography.fernet import Fernet
from django.conf import settings
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.utils import timezone
from django.utils.crypto import constant_time_compare, salted_hmac
from rest_framework import serializers
from rest_framework.response import Response
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken

from apps.portal_settings.services import email_configuration, send_portal_email

from .models import SmsCodeChallenge, User, VerifiedLoginPhone
from .otp_views import COOLDOWN, INVALID, TTL, CodeInput, PhoneInput, PublicSmsView, permitted, privileged, use_limit
from .services import login_sms


def digest(*parts):
    return salted_hmac("workday-password-recovery-v1", "\\x1f".join(map(str, parts)), algorithm="sha256").hexdigest()


def recovery_key(user_id):
    return digest("account", user_id)


def email_cipher():
    material = bytes.fromhex(digest("email-outbox"))
    return Fernet(base64.urlsafe_b64encode(material))


def email_enabled():
    config = email_configuration()
    if config["source"] == "PORTAL" and config["host"]:
        return True
    backend = settings.EMAIL_BACKEND
    if backend == "apps.portal_settings.email_backend.PortalManagedEmailBackend":
        backend = settings.PORTAL_EMAIL_FALLBACK_BACKEND
    # Never put a recovery secret in development stdout or a file outbox.
    return backend not in {
        "django.core.mail.backends.console.EmailBackend", "django.core.mail.backends.filebased.EmailBackend",
        "django.core.mail.backends.dummy.EmailBackend",
    }


def send_recovery_email(challenge):
    user = challenge.user
    code = email_cipher().decrypt(bytes(challenge.delivery_payload)).decode("ascii")
    if not user or not permitted(user) or not constant_time_compare(
        challenge.digest, code_digest(user, challenge.public_id, "", code),
    ):
        raise login_sms.DeliveryError("recovery request no longer current")
    if not email_enabled() or not send_portal_email(
        subject="Your Workday password reset code",
        message=(f"Your Workday password reset code is {code}. It expires in 10 minutes. "
                 "Only enter this code on the Workday password reset page. Do not share it. "
                 "If you did not request a reset, ignore this email."),
        recipient_list=[user.email],
    ):
        raise login_sms.DeliveryError("recovery email unavailable")


def code_digest(user, public_id, number, code):
    return digest("proof", public_id, user.pk, user.password, user.email, privileged(user), number, code)


def issue_recovery(user_id, number, email):
    now = timezone.now()
    with transaction.atomic():
        user = User.objects.select_for_update().filter(pk=user_id).first()
        if not user or not permitted(user):
            return None
        if not number and user.email.casefold() != email.casefold():
            return None
        if number and (privileged(user) or not VerifiedLoginPhone.objects.filter(user=user, number=number).exists()):
            return None
        key = recovery_key(user.pk)
        previous = SmsCodeChallenge.objects.select_for_update().filter(pk=key).first()
        if previous and now < previous.updated_at + COOLDOWN:
            return None
        if not use_limit("recovery-send-account", user.pk, 3):
            return None
        if number and (not use_limit("send-number", number, 4) or not use_limit("send-total", "all", 120)):
            return None
        if not number and not use_limit("recovery-email-total", "all", 120):
            return None
        public_id = uuid.uuid4()
        code = f"{secrets.randbelow(1000000):06d}"
        payload = login_sms.encrypt_code(code) if number else email_cipher().encrypt(code.encode("ascii"))
        SmsCodeChallenge.objects.update_or_create(key=key, defaults={
            "public_id": public_id, "user": user, "number": number,
            "digest": code_digest(user, public_id, number, code),
            "expires_at": now + TTL, "updated_at": now, "consumed": False,
            "delivery_payload": payload, "delivery_pending": True,
        })
        transaction.on_commit(login_sms.trigger_background_delivery)
        return public_id


class RecoveryDestination(serializers.Serializer):
    channel = serializers.ChoiceField(choices=("email", "sms"))
    destination = serializers.CharField(max_length=254)

    def validate(self, attrs):
        value = attrs["destination"]
        if attrs["channel"] == "email":
            attrs["destination"] = serializers.EmailField().run_validation(value).lower()
        else:
            phone = PhoneInput(data={"phone": value})
            phone.is_valid(raise_exception=True)
            attrs["destination"] = phone.validated_data["phone"]
        return attrs


class RecoveryProof(CodeInput):
    password = serializers.CharField(min_length=10, max_length=128, trim_whitespace=False, write_only=True)
    password_confirm = serializers.CharField(max_length=128, trim_whitespace=False, write_only=True)

    def validate(self, attrs):
        if attrs["password"] != attrs["password_confirm"]:
            raise serializers.ValidationError({"password_confirm": "The passwords do not match."})
        return attrs


class RecoveryCodeRequest(PublicSmsView):
    def post(self, request):
        if not use_limit("recovery-request-ip", request.META.get("REMOTE_ADDR", ""), 15):
            return Response({"detail": "Too many requests. Try again later."}, status=429)
        serializer = RecoveryDestination(data=request.data)
        serializer.is_valid(raise_exception=True)
        channel, dest = (serializer.validated_data[key] for key in ("channel", "destination"))
        if channel == "sms" and not login_sms.reset_configured():
            return Response({"detail": "SMS password reset is unavailable. Try your sign-in email."}, status=503)
        if channel == "email" and not email_enabled():
            return Response({"detail": "Email codes are unavailable. Try a verified mobile number or contact your administrator."}, status=503)
        public_id = None
        if use_limit("recovery-destination", digest(channel, dest), 5):
            if channel == "email":
                user = User.objects.filter(email__iexact=dest, is_active=True).values_list("id", flat=True).first()
            else:
                user = VerifiedLoginPhone.objects.filter(number=dest).values_list("user_id", flat=True).first()
            if user:
                public_id = issue_recovery(user, dest if channel == "sms" else "", dest if channel == "email" else "")
        return Response({
            "detail": "If the account is eligible, a reset code will arrive shortly.",
            "challenge_id": public_id or uuid.uuid4(),
            "resend_after": int(COOLDOWN.total_seconds()),
        }, status=202, headers={"Cache-Control": "no-store"})


class RecoveryCodeConfirm(PublicSmsView):
    @transaction.atomic
    def post(self, request):
        serializer = RecoveryProof(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if not use_limit("recovery-verify-ip", request.META.get("REMOTE_ADDR", ""), 35):
            return Response({"detail": "Too many attempts. Try again later."}, status=429)
        public_id = data["challenge_id"]
        candidate = SmsCodeChallenge.objects.filter(public_id=public_id).values("user_id", "key").first()
        if not candidate or not candidate["user_id"] or candidate["key"] != recovery_key(candidate["user_id"]):
            return Response(INVALID, status=400)
        user = User.objects.select_for_update().filter(pk=candidate["user_id"]).first()
        challenge = SmsCodeChallenge.objects.select_for_update().filter(public_id=public_id).first()
        if not user or not challenge or not permitted(user) or challenge.delivery_pending or challenge.consumed or challenge.expires_at <= timezone.now():
            return Response(INVALID, status=400)
        number = challenge.number
        if number and (privileged(user) or not login_sms.reset_configured() or not VerifiedLoginPhone.objects.filter(user=user, number=number).exists()):
            return Response(INVALID, status=400)
        if not use_limit("recovery-verify-account", user.pk, 5):
            return Response(INVALID, status=400)
        if not constant_time_compare(challenge.digest, code_digest(user, public_id, number, data["code"])):
            return Response(INVALID, status=400)
        try:
            validate_password(data["password"], user=user)
        except DjangoValidationError as exc:
            return Response({"password": list(exc.messages)}, status=400)
        challenge.consumed = True
        challenge.save(update_fields=("consumed",))
        user.set_password(data["password"])
        user.save(update_fields=("password", "updated_at"))
        for token in OutstandingToken.objects.filter(user=user):
            BlacklistedToken.objects.get_or_create(token=token)
        return Response({"detail": "Your password has been reset. You can now sign in."},
                        headers={"Cache-Control": "no-store"})
