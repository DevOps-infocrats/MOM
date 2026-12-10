"""Canonical project task mapping, versions, safe pagination and command replay."""
import hashlib
import json

from django.core import signing
from django.db.models import F, Q
from rest_framework.exceptions import APIException, NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response

from apps.hierarchy.access import accessible_lists, accessible_spaces
from apps.home.models import HomeTask
from apps.workspaces.context import active_membership_for
from apps.workspaces.models import WorkspaceMembership
from .models import ProjectCommand
from .policy import MANAGE, is_admin, role_for, visible_projects

MAX_DEPTH = 12


class PlannerError(APIException):
    def __init__(self, status, code, message):
        self.status_code = status
        super().__init__({"code": code, "detail": message})


def actor(request, *, lock=False):
    from django.conf import settings
    if not settings.PROJECT_PLANNING_ENABLED:
        raise NotFound("Project Planner is not enabled.")
    if not request.headers.get("X-Workspace-ID"):
        raise PlannerError(400, "WORKSPACE_REQUIRED", "Select a workspace.")
    member = active_membership_for(request)
    if not lock:
        return member
    # Per-actor command replay check runs under this transaction lock.
    member = WorkspaceMembership.objects.select_for_update().filter(pk=member.pk, state="ACTIVE").first()
    if not member:
        raise PermissionDenied("An active workspace membership is required.")
    return member


def get_project(request, member, pk, *, lock=False):
    from .models import Project
    if lock:
        project = Project.objects.select_for_update().filter(pk=pk, workspace_id=member.workspace_id).first()
        if not project or not visible_projects(request, member, archived=True).filter(pk=pk).exists():
            raise NotFound("Project not found.")
        return project
    project = visible_projects(request, member, archived=True).select_related("space", "root_folder", "owner_membership").filter(pk=pk).first()
    if not project:
        raise NotFound("Project not found.")
    return project


def assert_open(project):
    if project.archived_at or project.space.archived_at or project.root_folder.archived_at:
        raise PlannerError(409, "PROJECT_ARCHIVED", "Restore this project before editing its plan.")


def require_manager(project, member):
    if role_for(project, member) not in MANAGE:
        raise PermissionDenied("A project manager is required.")


def version(project, target=None):
    return f'"pp-{project.id}-{target or "project"}-v{project.row_version}"'


def check_version(request, project, target=None):
    supplied = request.headers.get("If-Match")
    if not supplied:
        raise PlannerError(428, "VERSION_REQUIRED", "Refresh the record before editing.")
    if supplied != version(project, target):
        raise PlannerError(412, "STALE_VERSION", "The project changed. Refresh the record and review your edit.")


def bump(project):
    project.row_version += 1
    project.save(update_fields=("row_version", "updated_at"))


def respond(payload, status=200, *, tag=None, location=None):
    result = Response(payload, status=status)
    result["Cache-Control"] = "private, no-store"
    if tag:
        result["ETag"] = tag
    if location:
        result["Location"] = location
    return result


def cleaned(serializer_type, data):
    parser = serializer_type(data=data)
    parser.is_valid(raise_exception=True)
    return parser.validated_data


def date_order(data, project=None):
    start = data.get("start_date", getattr(project, "start_date", None))
    end = data.get("target_end_date", getattr(project, "target_end_date", None))
    if start and end and start > end:
        raise ValidationError({"target_end_date": "End date cannot come before the start date."})


def command(request, member):
    from rest_framework import serializers
    key = request.headers.get("Idempotency-Key")
    if not key:
        raise PlannerError(400, "IDEMPOTENCY_KEY_REQUIRED", "Send an Idempotency-Key on this action.")
    key = serializers.UUIDField().run_validation(key)
    digest = hashlib.sha256(json.dumps([request.path, request.method, request.data], sort_keys=True, default=str).encode()).hexdigest()
    prior = ProjectCommand.objects.filter(workspace_id=member.workspace_id, actor=member, key=key).first()
    if prior and prior.digest != digest:
        raise PlannerError(409, "IDEMPOTENCY_CONFLICT", "This request key already belongs to another request.")
    return key, digest, prior


def remember(member, key, digest, project, result_id=None):
    ProjectCommand.objects.create(workspace_id=member.workspace_id, actor=member, key=key,
                                  digest=digest, project=project, result_id=result_id)


def scope_hash(request, member):
    data = [member.workspace_id, member.id, request.path, sorted((key, values) for key, values in request.query_params.lists() if key != "cursor")]
    return hashlib.sha256(json.dumps(data, sort_keys=True, default=str).encode()).hexdigest()


def paginate(request, member, queryset, *, order=("id",)):
    """Signed keyset cursor; reload access scopes on every request."""
    try:
        limit = int(request.query_params.get("limit", 50))
    except (TypeError, ValueError) as exc:
        raise PlannerError(400, "INVALID_INPUT", "Limit must be an integer from 1 to 100.") from exc
    if not 1 <= limit <= 100:
        raise PlannerError(400, "INVALID_INPUT", "Limit must be from 1 to 100.")
    signature = scope_hash(request, member)
    cursor = request.query_params.get("cursor")
    if cursor:
        try:
            value = signing.loads(cursor, salt="workboard.project.keyset.v1", max_age=1800)
            assert value["scope"] == signature and len(value["keys"]) == len(order)
        except (signing.BadSignature, KeyError, AssertionError, TypeError) as exc:
            raise PlannerError(400, "INVALID_CURSOR", "Restart paging with the current filters.") from exc
        after = Q(pk__in=[])
        matched = Q()
        for field, key in zip(order, value["keys"]):
            name = field.lstrip("-")
            clause = Q(**{name+"__lt" if field.startswith("-") else name+"__gt": key}) if key is not None else Q(pk__in=[])
            if key is not None and not field.startswith("-"):
                clause |= Q(**{name+"__isnull": True})
            after |= matched & clause
            matched &= Q(**{name: key})
        queryset = queryset.filter(after)
    ordered = [F(field.lstrip("-")).desc(nulls_last=True) if field.startswith("-")
               else F(field).asc(nulls_last=True) for field in order]
    rows = list(queryset.order_by(*ordered)[:limit+1])
    token = None
    if len(rows) > limit:
        last = rows[limit-1]
        keys = [getattr(last, name.lstrip("-")) for name in order]
        token = signing.dumps({"scope": signature, "keys": [str(k) if k is not None else None for k in keys]}, salt="workboard.project.keyset.v1")
    return rows[:limit], token


def project_lists(request, project):
    return accessible_lists(request, workspace=project.workspace).filter(
        project_binding__project=project, archived_at__isnull=True, space__archived_at__isnull=True)


def projects_tasks(request, project):
    from apps.home.access import visible_task_filter

    return HomeTask.objects.filter(
        visible_task_filter(request, project.workspace),
        workspace=project.workspace, work_list_id__in=project_lists(request, project).values("id"),
        archived_at__isnull=True,
    ).distinct().select_related("work_list", "workspace").prefetch_related("assignees")


def project_task_roots(rows):
    # Show assigned subtasks at list level when their parent is not visible.
    return rows.exclude(parent_id__in=rows.order_by().values("pk"))


def eligible_members(request, project, *, writers=False):
    """Return members who actually have a project role and an accessible Space."""
    from types import SimpleNamespace
    candidates = (WorkspaceMembership.objects.filter(workspace=project.workspace, state="ACTIVE")
                  .filter(Q(role__in=("OWNER","ADMIN")) | Q(pk=project.owner_membership_id)
                          | Q(project_grants__project=project)).select_related("workspace", "user").distinct())
    for member in candidates:
        role = role_for(project, member)
        if writers and role not in (*MANAGE, "MEMBER"):
            continue
        target = SimpleNamespace(user=member.user, headers={"X-Workspace-ID": str(project.workspace_id)})
        if accessible_spaces(target, workspace=project.workspace).filter(pk=project.space_id).exists():
            yield member, role
