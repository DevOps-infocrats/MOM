"""Workspace-admin API reference and a deliberately separate integration surface."""
import hashlib
import re
import secrets
from datetime import timedelta
from functools import lru_cache
from uuid import UUID

from django.db import transaction
from django.db.models import F, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.authentication import BaseAuthentication
from rest_framework.decorators import api_view, authentication_classes, permission_classes, throttle_classes
from rest_framework.exceptions import AuthenticationFailed, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.schemas.generators import EndpointEnumerator
from rest_framework.throttling import SimpleRateThrottle

from apps.home.access import visible_task_filter
from apps.home.models import HomeTask

from .audit import record_audit
from .context import active_membership_for, active_workspace_for
from .models import WorkspaceApiKey, Workspace, WorkspaceMembership

PREFIX = "wd_live_"
SCOPES = ("workspace:read", "tasks:read")
ADMIN_ROLES = ("OWNER", "ADMIN")
TOKEN_RE = re.compile(r"wd_live_[A-Za-z0-9_-]{43}")


def _digest(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def _admin(request):
    member = active_membership_for(request, active_workspace_for(request))
    if member.access_scope or member.role not in ADMIN_ROLES:
        raise PermissionDenied("Only workspace owners and administrators can access API Docs.")
    return member


def _private(data, status=200):
    response = Response(data, status=status)
    response["Cache-Control"] = "private, no-store"
    return response


def _row(key, actor):
    now = timezone.now()
    member = key.membership
    state = ("Revoked" if key.revoked_at else "Expired" if key.expires_at <= now
             else "Disabled" if member.state != "ACTIVE" or member.role not in ADMIN_ROLES
             or member.access_scope or not member.user.is_active else "Active")
    return {"id": key.pk, "label": key.label, "prefix": key.prefix, "scopes": key.scopes,
            "created_at": key.created_at, "expires_at": key.expires_at, "last_used_at": key.last_used_at,
            "state": state, "created_by": member.user.full_name, "can_rotate": member.pk == actor.pk}


def _issue(member, *, label, scopes, expires):
    # A session-wide portal privilege must not turn into a portable scoped credential.
    row = WorkspaceMembership.objects.filter(pk=member.pk, state="ACTIVE", role__in=ADMIN_ROLES,
                                             access_scope="", user__is_active=True).first()
    if row is None:
        raise PermissionDenied("Only active workspace owners or admins can issue integration keys.")
    member = row
    raw = PREFIX + secrets.token_urlsafe(32)
    key = WorkspaceApiKey.objects.create(
        membership=member, digest=_digest(raw), prefix=raw[:16], label=label, scopes=scopes, expires_at=expires,
    )
    return key, raw


class KeyInput(serializers.Serializer):
    label = serializers.CharField(max_length=100)
    scopes = serializers.ListField(child=serializers.ChoiceField(choices=SCOPES), allow_empty=False, max_length=2)
    days = serializers.ChoiceField(choices=(7, 30, 90), default=30)


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
def api_keys(request):
    actor = _admin(request)
    if request.method == "GET":
        rows = WorkspaceApiKey.objects.filter(membership__workspace=actor.workspace).select_related("membership__user").order_by(
            F("revoked_at").asc(nulls_first=True), F("expires_at").desc(), "-pk")[:100]
        return _private({"keys": [_row(key, actor) for key in rows]})
    serializer = KeyInput(data=request.data)
    serializer.is_valid(raise_exception=True)
    data = serializer.validated_data
    with transaction.atomic():
        Workspace.objects.select_for_update().get(pk=actor.workspace_id)
        active_count = WorkspaceApiKey.objects.filter(membership__workspace=actor.workspace, revoked_at__isnull=True,
                                                       expires_at__gt=timezone.now()).count()
        if active_count >= 20:
            raise ValidationError({"label": "Revoke an existing key before creating another (20 active keys per workspace)."})
        key, raw = _issue(actor, label=data["label"], scopes=sorted(set(data["scopes"])),
                          expires=timezone.now() + timedelta(days=data["days"]))
        record_audit(request, actor.workspace, "integration.key_created", "integration_key", key.pk,
                     {"label": key.label, "scopes": key.scopes, "prefix": key.prefix})
    return _private({"key": _row(key, actor), "secret": raw}, 201)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def api_key_action(request, key_id, operation):
    actor = _admin(request)
    if operation not in ("rotate", "revoke"):
        raise ValidationError({"operation": "Choose rotate or revoke."})
    with transaction.atomic():
        key = get_object_or_404(WorkspaceApiKey.objects.select_for_update().filter(
            membership__workspace=actor.workspace), pk=key_id)
        if operation == "rotate":
            if key.membership_id != actor.pk:
                raise PermissionDenied("Only the key’s creator can rotate it. You can revoke it and issue your own key.")
            if key.revoked_at or key.expires_at <= timezone.now():
                raise ValidationError({"key": "Only active keys can be rotated. Create a new key instead."})
            replacement, raw = _issue(actor, label=key.label, scopes=key.scopes, expires=key.expires_at)
            key.revoked_at = timezone.now()
            key.save(update_fields=("revoked_at",))
            record_audit(request, actor.workspace, "integration.key_rotated", "integration_key", key.pk,
                         {"replacement_id": replacement.pk, "prefix": replacement.prefix})
            return _private({"key": _row(replacement, actor), "secret": raw}, 201)
        if not key.revoked_at:
            key.revoked_at = timezone.now()
            key.save(update_fields=("revoked_at",))
            record_audit(request, actor.workspace, "integration.key_revoked", "integration_key", key.pk,
                         {"prefix": key.prefix})
    return _private({"key": _row(key, actor)})


EXTERNAL = {
    "/api/v1/integrations/workspace/": {
        "scope": "workspace:read", "title": "Get workspace", "description": "Return the ID and name of the workspace bound to the key.",
        "params": [], "example": {"id": "workspace-uuid", "name": "Design workspace"},
    },
    "/api/v1/integrations/tasks/": {
        "scope": "tasks:read", "title": "List tasks", "description": "List visible, non-archived tasks. Results are ordered by ID; pass next_cursor as after.",
        "params": [{"name": "q", "in": "query", "type": "string", "description": "Title search, up to 120 characters"},
                   {"name": "limit", "in": "query", "type": "integer", "description": "1–100; default 30"},
                   {"name": "after", "in": "query", "type": "UUID", "description": "Cursor from the previous page"}],
        "example": {"results": [{"id": "task-uuid", "title": "Review designs", "status": "TODO", "priority": "NORMAL",
                                 "due_at": None, "updated_at": "2026-12-10T09:00:00Z"}], "next_cursor": None},
    },
    "/api/v1/integrations/tasks/{task_id}/": {
        "scope": "tasks:read", "title": "Get task", "description": "Return one visible, non-archived task.",
        "params": [{"name": "task_id", "in": "path", "type": "UUID", "required": True, "description": "Task ID"}],
        "example": {"id": "task-uuid", "title": "Review designs", "status": "TODO", "priority": "NORMAL",
                    "due_at": None, "updated_at": "2026-12-10T09:00:00Z"},
    },
}


@lru_cache(maxsize=1)
def _routes():
    rows = {}
    for path, method, callback in EndpointEnumerator().get_api_endpoints():
        if not path.startswith("/api/v1/"):
            continue
        group = path.split("/")[3].replace("-", " ").title()
        action = getattr(callback, "actions", {}).get(method.lower())
        title = action.replace("_", " ").title() if action else callback.cls.__name__
        title = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", title).replace("_", " ").strip().title()
        if title.endswith(" View"):
            title = title[:-5]
        fields = [{"name": name, "in": "path", "required": True, "type": "string", "description": "Route identifier"}
                  for name in re.findall(r"\{(\w+)\}", path)]
        permissions = getattr(callback.cls, "permission_classes", ())
        public = bool(permissions) and all(cls.__name__ == "AllowAny" for cls in permissions)
        auth = "Public" if public else "Session bearer"
        entry = {"path": path, "method": method, "group": group, "title": title,
                 "auth": auth, "params": fields}
        if path in EXTERNAL and method == "GET":
            entry.update(EXTERNAL[path], auth="API key")
        rows[(path, method)] = entry
    return sorted(rows.values(), key=lambda item: (item["auth"] != "API key", item["group"], item["path"], item["method"]))


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def api_reference(request):
    member = _admin(request)
    return _private({"workspace_id": member.workspace_id, "endpoints": _routes()})


class InvalidIntegrationKeyThrottle(SimpleRateThrottle):
    rate = "40/min"

    def get_cache_key(self, request, view):
        # Authentication is not finished here: never read request.user.
        return "workday-api-invalid:" + self.get_ident(request)


class IntegrationKeyAuthentication(BaseAuthentication):
    def authenticate_header(self, request):
        return "X-API-Key"

    def authenticate(self, request):
        raw = request.headers.get("X-API-Key")
        if not raw:
            return None
        # Invalid credentials are rate-limited before returning auth failures.
        def reject():
            if not InvalidIntegrationKeyThrottle().allow_request(request, self):
                from rest_framework.exceptions import Throttled
                raise Throttled(60)
            raise AuthenticationFailed("Invalid or inactive API key.")
        if not TOKEN_RE.fullmatch(raw):
            reject()
        key = WorkspaceApiKey.objects.filter(digest=_digest(raw), revoked_at__isnull=True,
            expires_at__gt=timezone.now(), membership__state="ACTIVE", membership__access_scope="",
            membership__role__in=ADMIN_ROLES, membership__user__is_active=True).select_related(
                "membership__workspace", "membership__user", "membership__custom_role").first()
        if key is None:
            reject()
        selector = request.headers.get("X-Workspace-ID")
        if selector:
            try:
                matches = UUID(selector) == key.membership.workspace_id
            except ValueError:
                matches = False
            if not matches:
                raise PermissionDenied("This API key belongs to a different workspace.")
        return key.membership.user, key


class IntegrationKeyThrottle(SimpleRateThrottle):
    rate = "120/min"

    def get_cache_key(self, request, view):
        if not request.auth:
            return None
        return "workday-api-key:" + str(request.auth.pk)


def _authorized(request, scope):
    key = request.auth
    if scope not in key.scopes:
        raise PermissionDenied("This API key is missing the required scope.")
    if scope == "tasks:read" and not key.membership.has_permission("use_tasks"):
        raise PermissionDenied("Tasks are disabled for this membership.")
    now = timezone.now()
    WorkspaceApiKey.objects.filter(pk=key.pk).filter(
        Q(last_used_at__isnull=True) | Q(last_used_at__lt=now - timedelta(seconds=60)),
    ).update(last_used_at=now)
    return key.membership.workspace


@api_view(["GET"])
@authentication_classes([IntegrationKeyAuthentication])
@permission_classes([IsAuthenticated])
@throttle_classes([IntegrationKeyThrottle])
def integration_workspace(request):
    workspace = _authorized(request, "workspace:read")
    return _private({"id": workspace.pk, "name": workspace.name})


class TaskFilters(serializers.Serializer):
    q = serializers.CharField(max_length=120, allow_blank=True, required=False)
    limit = serializers.IntegerField(min_value=1, max_value=100, default=30)
    after = serializers.UUIDField(required=False)


@api_view(["GET"])
@authentication_classes([IntegrationKeyAuthentication])
@permission_classes([IsAuthenticated])
@throttle_classes([IntegrationKeyThrottle])
def integration_tasks(request, task_id=None):
    workspace = _authorized(request, "tasks:read")
    tasks = HomeTask.objects.filter(visible_task_filter(request, workspace), workspace=workspace,
                                   archived_at__isnull=True).order_by("id").distinct().values(
        "id", "title", "status", "priority", "due_at", "updated_at",
    )
    if task_id:
        return _private(get_object_or_404(tasks, pk=task_id))
    serializer = TaskFilters(data=request.query_params)
    serializer.is_valid(raise_exception=True)
    filters = serializer.validated_data
    if filters.get("q"):
        tasks = tasks.filter(title__icontains=filters["q"])
    if filters.get("after"):
        tasks = tasks.filter(pk__gt=filters["after"])
    limit = filters["limit"]
    results = list(tasks[:limit + 1])
    return _private({"results": results[:limit], "next_cursor": results[limit - 1]["id"] if len(results) > limit else None})
