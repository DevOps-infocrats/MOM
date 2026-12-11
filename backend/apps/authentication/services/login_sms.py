from http.client import HTTPException
import json
import logging
import re
import threading
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from django.conf import settings

logger = logging.getLogger(__name__)
_delivery_lock = threading.Lock()
_delivery_running = False
_delivery_needed = False


class DeliveryError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def configured():
    config = settings.LOGIN_SMS
    return bool(
        config["enabled"] and len(config["pepper"]) >= 32 and config["key"]
        and re.fullmatch(r"[A-Za-z0-9]{3,12}", config["sender"])
        and config["route"].isdigit() and config["template_id"].isdigit()
        and config["success_field"] and config["success_value"]
    )


def reset_configured():
    config = settings.LOGIN_SMS
    message = config.get("reset_message", "")
    return bool(configured() and config.get("reset_template_id", "").isdigit()
                and message.count("{code}") == 1)


def send_code(number, code, *, recovery=False):
    if not configured():
        raise DeliveryError("not configured")
    config = settings.LOGIN_SMS
    message = (
        # Match the approved DLT template spelling exactly.
        f"Inforcrats | Secure Verification Code: {code} to authenticate and login. "
        "This OTP is valid for 10 minutes. For your security, "
        "please do not share this code with anyone."
    )
    template_id = config["template_id"]
    if recovery:
        if not reset_configured():
            raise DeliveryError("password reset SMS is not configured")
        message = config["reset_message"].replace("{code}", code)
        template_id = config["reset_template_id"]
    data = urlencode({
        "authkey": config["key"], "mobiles": number[1:], "message": message,
        "sender": config["sender"], "route": config["route"], "country": "0",
        "DLT_TE_ID": template_id, "response": "json",
    }).encode()
    # Explicit User-Agent avoids Cloudflare Error 1010 blocking Python-urllib's default signature.
    request = Request(
        "https://login.yourbulksms.com/api/sendhttp.php",
        data=data,
        headers={"Accept": "application/json", "User-Agent": "Workboard/1.0"},
        method="POST",
    )
    try:
        with build_opener(NoRedirect()).open(request, timeout=10) as response:
            raw = response.read(32769)
        if len(raw) > 32768:
            raise DeliveryError("oversized gateway payload")
        result = json.loads(raw)
    except HTTPError as exc:
        raise DeliveryError(f"gateway HTTP {exc.code}") from None
    except (URLError, OSError, HTTPException, ValueError):
        raise DeliveryError("gateway request failed") from None
    if not isinstance(result, dict):
        raise DeliveryError("unexpected gateway payload")
    code_value = str(result.get(config["success_field"], ""))
    accepted_codes = {value.strip() for value in config["success_value"].split(",") if value.strip()}
    if code_value not in accepted_codes:
        # Never log arbitrary gateway content that may echo request data.
        if re.fullmatch(r"[0-9]{1,3}", code_value):
            raise DeliveryError(f"gateway rejected code={code_value}")
        raise DeliveryError("gateway response did not confirm acceptance")


def _cipher():
    import base64
    import hashlib

    from cryptography.fernet import Fernet

    material = hashlib.sha256(("workboard-sms-outbox:" + settings.LOGIN_SMS["pepper"]).encode()).digest()
    return Fernet(base64.urlsafe_b64encode(material))


def encrypt_code(code):
    return _cipher().encrypt(code.encode())


def deliver_next():
    from cryptography.fernet import InvalidToken
    from django.db import transaction
    from django.utils import timezone

    from ..models import SmsCodeChallenge

    with transaction.atomic():
        challenge = SmsCodeChallenge.objects.select_for_update(skip_locked=True).filter(
            delivery_pending=True
        ).order_by("updated_at").first()
        if not challenge:
            return False
        try:
            if challenge.expires_at <= timezone.now() or challenge.consumed:
                challenge.consumed = True
            else:
                from ..recovery_views import recovery_key, send_recovery_email
                recovery = challenge.user_id is not None and challenge.key == recovery_key(challenge.user_id)
                if recovery and not challenge.number:
                    send_recovery_email(challenge)
                else:
                    code = _cipher().decrypt(bytes(challenge.delivery_payload)).decode("ascii")
                    if recovery:
                        send_code(challenge.number, code, recovery=True)
                    else:
                        send_code(challenge.number, code)
        except (DeliveryError, InvalidToken, OSError, ValueError) as exc:
            detail = f" ({exc})" if isinstance(exc, DeliveryError) and str(exc) else ""
            logger.warning("Workboard SMS provider rejected a notification or delivery could not be confirmed%s", detail)
            challenge.consumed = True
        challenge.delivery_pending = False
        challenge.delivery_payload = b""
        challenge.save(update_fields=("delivery_payload", "delivery_pending", "consumed"))
        return True


def drain_outbox():
    while deliver_next():
        pass


def _delivery_worker():
    global _delivery_running, _delivery_needed
    from django.db import close_old_connections, connections

    close_old_connections()
    try:
        while True:
            try:
                drain_outbox()
            except Exception:
                logger.exception("Unexpected error delivering queued Workboard SMS code")
            with _delivery_lock:
                if _delivery_needed:
                    _delivery_needed = False
                    continue
                _delivery_running = False
                return
    finally:
        connections.close_all()


def trigger_background_delivery():
    """Ensure a background worker thread drains queued SMS challenges."""
    global _delivery_running, _delivery_needed
    with _delivery_lock:
        _delivery_needed = True
        if _delivery_running:
            return
        _delivery_running = True
        _delivery_needed = False
    threading.Thread(target=_delivery_worker, name="login-sms-delivery", daemon=True).start()
