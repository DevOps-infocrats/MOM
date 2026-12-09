import hashlib
import hmac
import re
import secrets
import uuid
from datetime import timedelta

from django.conf import settings
from django.contrib.auth.models import update_last_login
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework import permissions, serializers
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import SmsCodeChallenge, SmsRateBucket, User, VerifiedLoginPhone
from .serializers import LoginSerializer, UserProfileSerializer
from .services import login_sms

TTL = timedelta(minutes=10)
COOLDOWN = timedelta(seconds=60)
WINDOW = timedelta(minutes=15)
ACCEPTED = {"detail": "If this number is eligible, a code will arrive shortly.", "resend_after": 60}
INVALID = {"detail": "That code is invalid or expired. Check it or request a new one."}
UNAVAILABLE = {"detail": "SMS sign-in is unavailable. Use your email and password."}


def normalize(value):
    if not re.fullmatch(r"[+0-9 ()-]{10,24}", value):
        raise serializers.ValidationError("Enter a valid Indian mobile number.")
    digits = re.sub(r"[ ()-]", "", value)
    if re.fullmatch(r"[6-9][0-9]{9}", digits):
        digits = "+91" + digits
    elif re.fullmatch(r"91[6-9][0-9]{9}", digits):
        digits = "+" + digits
    if not re.fullmatch(r"\+91[6-9][0-9]{9}", digits):
        raise serializers.ValidationError("Enter a valid Indian mobile number.")
    return digits


class PhoneInput(serializers.Serializer):
    phone = serializers.CharField(max_length=24)

    def validate_phone(self, value):
        return normalize(value)


class LoginPhoneInput(PhoneInput):
    password = serializers.CharField(required=False, max_length=256, trim_whitespace=False, write_only=True)


class EnrollmentInput(PhoneInput):
    password = serializers.CharField(max_length=256, trim_whitespace=False, write_only=True)


class CodeInput(serializers.Serializer):
    challenge_id = serializers.UUIDField()
    code = serializers.RegexField(r"\A[0-9]{6}\Z", write_only=True)


def signature(*parts):
    data = "\x1f".join(str(part) for part in parts).encode()
    return hmac.new(settings.LOGIN_SMS["pepper"].encode(), data, hashlib.sha256).hexdigest()


def use_limit(scope, value, maximum, interval=WINDOW):
    with transaction.atomic():
        row, _ = SmsRateBucket.objects.select_for_update().get_or_create(key=signature(scope, value))
        now = timezone.now()
        if now >= row.started_at + interval:
            row.started_at, row.hits = now, 0
        if row.hits >= maximum:
            return False
        row.hits += 1
        row.save(update_fields=("started_at", "hits"))
        return True


def permitted(user):
    return user.is_active and not user.password_setup_required and user.has_usable_password()


def privileged(user):
    return user.role != User.Role.MEMBER or user.is_staff or user.is_superuser


def login_key(user):
    return signature("login-admin" if privileged(user) else "login", user.pk)


def issue(user, number, enroll):
    key = signature("enroll", user.pk) if enroll else login_key(user)
    now = timezone.now()
    challenge_id = uuid.uuid4()
    code = f"{secrets.randbelow(1000000):06d}"
    digest = signature("code", challenge_id, user.pk, user.password, code)
    with transaction.atomic():
        owner = User.objects.select_for_update().filter(pk=user.pk).first()
        if not owner or not permitted(owner) or owner.password != user.password or privileged(owner) != privileged(user):
            return None
        if not enroll and not VerifiedLoginPhone.objects.filter(user=owner, number=number).exists():
            return None
        previous = SmsCodeChallenge.objects.filter(pk=key).first()
        if previous and now < previous.updated_at + COOLDOWN:
            return None
        if not use_limit("send-number", number, 4) or not use_limit("send-total", "all", 120):
            return None
        SmsCodeChallenge.objects.update_or_create(
            key=key, defaults={"public_id": challenge_id, "user": user, "number": number,
                               "digest": digest, "expires_at": now + TTL,
                               "updated_at": now, "consumed": False,
                               "delivery_payload": login_sms.encrypt_code(code), "delivery_pending": True},
        )
        transaction.on_commit(login_sms.trigger_background_delivery)
    return challenge_id


def consume(public_id, code, actor=None):
    candidate = SmsCodeChallenge.objects.filter(public_id=public_id).values("key", "user_id").first()
    if not candidate or (actor and actor.pk != candidate["user_id"]):
        return None
    with transaction.atomic():
        user = User.objects.select_for_update().filter(pk=candidate["user_id"]).first()
        challenge = SmsCodeChallenge.objects.select_for_update().filter(public_id=public_id).first()
        if not user or not challenge or challenge.delivery_pending or challenge.consumed or timezone.now() >= challenge.expires_at or not permitted(user):
            return None
        if challenge.key != (signature("enroll", user.pk) if actor else login_key(user)):
            return None
        if not use_limit("verify-account", user.pk, 5):
            return None
        if not hmac.compare_digest(challenge.digest, signature("code", public_id, user.pk, user.password, code)):
            return None
        challenge.consumed = True
        challenge.save(update_fields=("consumed",))
        if actor:
            try:
                with transaction.atomic():
                    VerifiedLoginPhone.objects.update_or_create(
                        user=user, defaults={"number": challenge.number, "verified_at": timezone.now()}
                    )
            except IntegrityError:
                return None
            SmsCodeChallenge.objects.filter(key__in=[
                signature("login", user.pk), signature("login-admin", user.pk)
            ]).update(consumed=True)
            return {"phone": challenge.number}
        if not VerifiedLoginPhone.objects.filter(user=user, number=challenge.number).exists():
            return None
        refresh = LoginSerializer.get_token(user)
        update_last_login(None, user)
        return {"access": str(refresh.access_token), "refresh": str(refresh),
                "user": UserProfileSerializer(user).data}


class PublicSmsView(APIView):
    authentication_classes = ()
    permission_classes = (permissions.AllowAny,)


class SmsLoginRequest(PublicSmsView):
    def post(self, request):
        if not login_sms.configured():
            return Response(UNAVAILABLE, status=503)
        if not use_limit("request-ip", request.META.get("REMOTE_ADDR", ""), 20):
            return Response({"detail": "Too many requests. Try again later."}, status=429)
        data = LoginPhoneInput(data=request.data)
        data.is_valid(raise_exception=True)
        number = data.validated_data["phone"]
        password = data.validated_data.get("password")
        record = VerifiedLoginPhone.objects.select_related("user").filter(number=number).first()
        user = record.user if record and permitted(record.user) else None
        eligible = bool(user and not privileged(user) and password is None)
        if password is not None:
            # Apply a separate per-number cap to password checks; match timing for missing users.
            if use_limit("admin-password", number, 5):
                if user and privileged(user):
                    eligible = user.check_password(password)
                else:
                    User().set_password(password)
        challenge_id = issue(user, number, enroll=False) if eligible else None
        return Response({**ACCEPTED, "challenge_id": challenge_id or uuid.uuid4()}, status=202)


class SmsLoginVerify(PublicSmsView):
    def post(self, request):
        if not login_sms.configured():
            return Response(UNAVAILABLE, status=503)
        if not use_limit("verify-ip", request.META.get("REMOTE_ADDR", ""), 40):
            return Response({"detail": "Too many requests. Try again later."}, status=429)
        data = CodeInput(data=request.data)
        data.is_valid(raise_exception=True)
        result = consume(data.validated_data["challenge_id"], data.validated_data["code"])
        return Response(result) if result else Response(INVALID, status=400)


class SmsPhoneRequest(APIView):
    permission_classes = (permissions.IsAuthenticated,)

    def post(self, request):
        if not login_sms.configured():
            return Response(UNAVAILABLE, status=503)
        if not permitted(request.user):
            return Response({"detail": "SMS sign-in is not available for this account."}, status=403)
        if not use_limit("enroll-ip", request.META.get("REMOTE_ADDR", ""), 20) or not use_limit("enroll-user", request.user.pk, 5):
            return Response({"detail": "Too many requests. Try again later."}, status=429)
        data = EnrollmentInput(data=request.data)
        data.is_valid(raise_exception=True)
        if not request.user.check_password(data.validated_data["password"]):
            return Response({"detail": "Your current password is incorrect."}, status=400)
        number = data.validated_data["phone"]
        if VerifiedLoginPhone.objects.filter(number=number).exclude(user=request.user).exists():
            return Response({"detail": "This number cannot be enabled for SMS sign-in."}, status=400)
        challenge_id = issue(request.user, number, enroll=True)
        if not challenge_id:
            return Response({"detail": "Wait before requesting another code."}, status=429)
        return Response({"challenge_id": challenge_id, "resend_after": 60}, status=202)


class SmsPhoneStatus(APIView):
    permission_classes = (permissions.IsAuthenticated,)

    def get(self, request, challenge_id):
        # Public sign-in must not expose delivery or eligibility information.
        challenge = SmsCodeChallenge.objects.filter(
            public_id=challenge_id, key=signature("enroll", request.user.pk), user=request.user,
        ).values("delivery_pending", "consumed", "expires_at").first() if login_sms.configured() else None
        if not challenge:
            return Response({"detail": "This verification request is no longer available."},
                            status=404, headers={"Cache-Control": "no-store"})
        if challenge["consumed"] or challenge["expires_at"] <= timezone.now():
            result = "failed"
        else:
            result = "pending" if challenge["delivery_pending"] else "accepted"
        return Response({"status": result}, headers={"Cache-Control": "no-store"})


class SmsPhoneVerify(APIView):
    permission_classes = (permissions.IsAuthenticated,)

    def post(self, request):
        if not login_sms.configured():
            return Response(UNAVAILABLE, status=503)
        if not use_limit("verify-ip", request.META.get("REMOTE_ADDR", ""), 40):
            return Response({"detail": "Too many requests. Try again later."}, status=429)
        data = CodeInput(data=request.data)
        data.is_valid(raise_exception=True)
        result = consume(data.validated_data["challenge_id"], data.validated_data["code"], actor=request.user)
        return Response(result) if result else Response(INVALID, status=400)
