"""SMS enrollment bound to a current email invite, never an existing account."""
import hmac
import secrets
import uuid

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import Throttled, ValidationError
from rest_framework.response import Response

from apps.authentication.models import SmsCodeChallenge, VerifiedLoginPhone
from apps.authentication.otp_views import COOLDOWN, TTL, CodeInput, PhoneInput, signature, use_limit
from apps.authentication.services import login_sms
from apps.authentication.services.phone_numbers import normalize_login_phone


def _key(invite):
    # Resending rotates the token and invalidates all prior proof immediately.
    return signature("invite-enroll", invite.token_hash)


def _proof(challenge):
    return signature("invite-phone-verified", challenge.key, challenge.public_id, challenge.number)


def _reply(data, status=200):
    return Response(data, status=status, headers={"Cache-Control": "no-store"})


def handle_invitation_phone(request, invite, action):
    """Called with the live invitation locked; transitions serialize per invite."""
    if not login_sms.configured():
        return _reply({"detail": "SMS verification is unavailable right now. You can join with a password."}, 503)
    ip = request.META.get("REMOTE_ADDR", "")
    if action == "request":
        form = PhoneInput(data=request.data)
        form.is_valid(raise_exception=True)
        number = form.validated_data["phone"]
        key = _key(invite)
        now = timezone.now()
        previous = SmsCodeChallenge.objects.filter(pk=key).first()
        if (previous and now < previous.updated_at + COOLDOWN
                or not use_limit("enroll-ip", ip, 20)
                or not use_limit("invite-send", invite.pk, 5)
                or not use_limit("send-number", number, 4)
                or not use_limit("send-total", "all", 120)):
            raise Throttled(wait=60, detail="Wait before asking for another code.")
        if VerifiedLoginPhone.objects.filter(number=number).exists():
            raise ValidationError({"detail": "This number cannot be used for SMS sign-in. Try another number."})
        public_id = uuid.uuid4()
        code = f"{secrets.randbelow(1000000):06d}"
        SmsCodeChallenge.objects.update_or_create(key=key, defaults={
            "public_id": public_id, "number": number, "user": None,
            "digest": signature("invite-code", key, public_id, number, code),
            "expires_at": now + TTL, "updated_at": now, "consumed": False,
            "delivery_payload": login_sms.encrypt_code(code), "delivery_pending": True,
        })
        transaction.on_commit(login_sms.trigger_background_delivery)
        return _reply({"challenge_id": public_id, "resend_after": 60}, 202)
    form = CodeInput(data={**request.data, "code": "000000"} if action == "status" else request.data)
    form.is_valid(raise_exception=True)
    challenge = SmsCodeChallenge.objects.filter(pk=_key(invite), public_id=form.validated_data["challenge_id"], user__isnull=True).first()
    if action == "status":
        state = "failed" if not challenge or challenge.consumed or challenge.expires_at <= timezone.now() else (
            "pending" if challenge.delivery_pending else "accepted"
        )
        return _reply({"status": state})
    if not use_limit("verify-ip", ip, 40) or not use_limit("invite-verify", invite.pk, 5):
        raise Throttled(wait=60, detail="Too many code attempts. Try again later.")
    code = form.validated_data["code"]
    if (not challenge or challenge.delivery_pending or challenge.consumed or challenge.expires_at <= timezone.now()
            or not hmac.compare_digest(challenge.digest, signature("invite-code", challenge.key, challenge.public_id, challenge.number, code))):
        # Return (rather than raise) so a failed attempt still commits its rate-limit counter.
        return _reply({"detail": "That code is invalid or expired. Check it or request a new one."}, 400)
    challenge.digest = _proof(challenge)
    challenge.consumed = True
    challenge.save(update_fields=("digest", "consumed"))
    return _reply({"phone": challenge.number})


def verified_invitation_phone(invite, challenge_id, submitted_phone):
    challenge = SmsCodeChallenge.objects.filter(pk=_key(invite), public_id=challenge_id, user__isnull=True, consumed=True).first()
    if (not challenge or challenge.expires_at <= timezone.now() or not hmac.compare_digest(challenge.digest, _proof(challenge))
            or challenge.number != normalize_login_phone(submitted_phone)):
        raise ValidationError({"phone_verification_id": "Verify this mobile number again, or continue without SMS sign-in."})
    return challenge.number
