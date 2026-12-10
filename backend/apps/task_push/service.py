import hashlib
import json
import re
from base64 import urlsafe_b64encode
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat, load_pem_private_key
from django.conf import settings
from django.db import transaction
from django.utils import timezone

from apps.home.models import HomeInboxItem
from apps.home.task_notifications import keep_visible_task_notifications
from apps.workspaces.models import WorkspaceMembership
from .models import TaskPushDelivery, TaskPushDevice

# Do not forward browser-supplied URLs to arbitrary destinations.
PROVIDERS = {
    "fcm.googleapis.com": ("/fcm/send/", "/wp/"),
    "updates.push.services.mozilla.com": ("/wpush/",),
    "web.push.apple.com": ("/",),
}
WINDOWS_PUSH = re.compile(r"wns[0-9]*(?:-[a-z0-9-]+)?\.notify\.windows\.com")
MAX_AGE = timedelta(hours=24)


def valid_endpoint(endpoint):
    try:
        url = urlsplit(endpoint)
        if (not endpoint.isascii() or re.search(r"[\s\\]", endpoint) or url.scheme != "https"
                or url.username or url.password or url.port not in (None, 443) or url.fragment):
            return False
        host = url.hostname or ""
        if WINDOWS_PUSH.fullmatch(host):
            if url.path in ("", "/"):
                return bool(parse_qs(url.query).get("token"))
            return url.path.startswith("/")
        prefixes = PROVIDERS.get(host, ())
        return any(url.path.startswith(prefix) and len(url.path) > len(prefix) for prefix in prefixes)
    except ValueError:
        return False


def key_material():
    path = settings.WORKDAY_PUSH_VAPID_PRIVATE_KEY_FILE
    subject = settings.WORKDAY_PUSH_VAPID_SUBJECT
    if not path or not subject.startswith("mailto:"):
        return None
    try:
        private = load_pem_private_key(Path(path).read_bytes(), password=None)
        if not isinstance(private, ec.EllipticCurvePrivateKey) or not isinstance(private.curve, ec.SECP256R1):
            return None
        key = private.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
        return path, subject, urlsafe_b64encode(key).decode().rstrip("=")
    except (OSError, ValueError, TypeError):
        return None


def endpoint_hash(value):
    return hashlib.sha256(value.encode()).hexdigest()


def enqueue_task_push(inbox_item):
    """Queue one event after inserting a recipient's primary notification."""
    if inbox_item.kind != HomeInboxItem.Kind.TASK_CREATED or inbox_item.state != "PRIMARY" or not inbox_item.workspace_id:
        return
    devices = TaskPushDevice.objects.filter(user_id=inbox_item.user_id, expires_at__gt=timezone.now())
    TaskPushDelivery.objects.bulk_create([
        TaskPushDelivery(device_id=pk, inbox_item_id=inbox_item.pk) for pk in devices.values_list("pk", flat=True)
    ], ignore_conflicts=True)


def _send(device, inbox_item, material):
    from pywebpush import WebPushException, webpush
    from requests import RequestException, Session

    class NoRedirectSession(Session):
        def __init__(self):
            super().__init__()
            self.trust_env = False

        def post(self, *args, **kwargs):
            return super().post(*args, **{**kwargs, "allow_redirects": False, "stream": True})

    if not valid_endpoint(device.endpoint):
        return 410
    path, subject, _ = material
    try:
        with NoRedirectSession() as session:
            response = webpush(
                subscription_info={"endpoint": device.endpoint, "keys": {"p256dh": device.p256dh, "auth": device.auth}},
                data=json.dumps({"id": str(inbox_item.pk), "workspace": str(inbox_item.workspace_id), "device": str(device.pk)}),
                vapid_private_key=str(path), vapid_claims={"sub": subject}, ttl=21600,
                timeout=6, requests_session=session,
            )
            return response.status_code
    except WebPushException as error:
        return error.response.status_code if error.response is not None else 503
    except (RequestException, ValueError):
        return 503


def dispatch_one(material):
    now = timezone.now()
    with transaction.atomic():
        row = (TaskPushDelivery.objects.select_for_update(skip_locked=True)
               .filter(next_attempt_at__lte=now).order_by("next_attempt_at", "id").first())
        if not row:
            return False
        row.attempts += 1
        row.next_attempt_at = now + timedelta(minutes=2)
        row.save(update_fields=("attempts", "next_attempt_at"))
    saved = TaskPushDelivery.objects.filter(pk=row.pk).select_related("device__user", "inbox_item__workspace").first()
    if not saved:
        return True
    device, item = saved.device, saved.inbox_item
    membership = WorkspaceMembership.objects.filter(
        workspace_id=item.workspace_id, user_id=item.user_id,
        state=WorkspaceMembership.State.ACTIVE, access_scope="",
    ).select_related("custom_role__parent").first() if item.workspace_id else None
    allowed = (
        membership and membership.has_permission("use_inbox") and device.expires_at > now and device.user.is_active
        and item.user_id == device.user_id and item.created_at > now - MAX_AGE
        and not item.is_read and item.state == "PRIMARY"
    )
    if allowed:
        allowed = keep_visible_task_notifications(
            HomeInboxItem.objects.filter(pk=item.pk), SimpleNamespace(user=device.user), item.workspace, task_only=True,
        ).exists()
    if not allowed:
        saved.delete()
        return True
    status = _send(device, item, material)
    if status in (404, 410):
        device.delete()
    elif status == 429 or status >= 500:
        if saved.attempts < 5:
            TaskPushDelivery.objects.filter(pk=saved.pk).update(
                next_attempt_at=now + timedelta(minutes=min(60, 2 ** saved.attempts)),
            )
        else:
            saved.delete()
    else:
        saved.delete()
    return True
