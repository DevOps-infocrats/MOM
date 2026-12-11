from django.db import IntegrityError, transaction
from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.hierarchy.access import _scope_chain, accessible_lists, can_access_scope
from apps.hierarchy.models import WorkList
from apps.workspaces.audit import record_audit
from types import SimpleNamespace
from apps.workspaces.developer_scope import require_developer_surface
from apps.workspaces.context import active_membership_for
from apps.workspaces.models import Workspace, WorkspaceMembership
from .access import visible_task_filter
from .models import HomeTask, HomeTaskProgressUpdate, HomeTaskWorkItem, WatcherGrant
from .serializers import TaskWorkItemSerializer, require_task_progress_ready
from .statuses import task_status_options
from .views import TaskViewSet
from apps.hierarchy.statuses import is_completed


def membership(request, workspace_id, *, admin=False, lock=False):
    workspace = Workspace.objects.filter(pk=workspace_id).first()
    member = active_membership_for(request, workspace, lock=lock, required=False) if workspace else None
    if member is None:
        raise PermissionDenied("An active workspace membership is required.")
    require_developer_surface(request, member)
    from apps.workspaces.member_scope import require_member_scope_surface
    require_member_scope_surface(request, member)
    if admin and member.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
        raise PermissionDenied("Only workspace owners and admins can manage watchers.")
    return member


def portfolios(request, member, *, standard_only=False):
    # A watcher grant does not elevate hierarchy/project membership. Archive
    # and privacy changes take effect on the next request.
    rows = accessible_lists(request, workspace=member.workspace).filter(
        archived_at__isnull=True, space__archived_at__isnull=True,
        project_binding__isnull=True,
    ).select_related("folder", "space")
    if standard_only:
        rows = rows.filter(space__visibility="WORKSPACE").exclude(visibility="PRIVATE")
    ids = []
    for row in rows:
        folder = row.folder
        while folder and not folder.archived_at and not (standard_only and folder.visibility == "PRIVATE"):
            folder = folder.parent
        if folder is None:
            ids.append(row.id)
    return WorkList.objects.filter(pk__in=ids)


def eligible_tasks(request, member):
    return HomeTask.objects.filter(workspace_id=member.workspace_id, archived_at__isnull=True).filter(
        Q(work_list__isnull=True) | Q(work_list_id__in=portfolios(request, member).values("pk"))
    )


def grants_for(member):
    return WatcherGrant.objects.filter(member__workspace_id=member.workspace_id)


def watched_tasks(request, member, mode=None):
    grants = grants_for(member).filter(member=member)
    # Any direct decision takes precedence, including View over inherited Manage.
    direct = grants.filter(task__isnull=False)
    selected = grants.filter(mode=mode) if mode else grants.exclude(mode=WatcherGrant.Mode.EXCLUDE)
    inherited = Q(work_list_id__in=selected.exclude(portfolio=None).values("portfolio_id"))
    if selected.filter(whole_workspace=True).exists():
        inherited |= Q(work_list__isnull=True, list_memberships__isnull=True) | Q(work_list_id__in=portfolios(request, member, standard_only=True).values("pk"))
    boundary = Q(pk__in=selected.filter(task__isnull=False).values("task_id")) | (inherited & ~Q(pk__in=direct.values("task_id")))
    return eligible_tasks(request, member).filter(boundary, visible_task_filter(request, member.workspace)).distinct()


class GrantInput(serializers.Serializer):
    member_id = serializers.UUIDField()
    scope = serializers.ChoiceField(choices=["TASK", "PORTFOLIO", "WORKSPACE"])
    target_id = serializers.UUIDField()
    mode = serializers.ChoiceField(choices=["VIEW", "MANAGE"], default=WatcherGrant.Mode.VIEW)


class GrantMode(serializers.Serializer):
    mode = serializers.ChoiceField(choices=["VIEW", "MANAGE"])


def grant_data(row):
    scope = "WORKSPACE" if row.whole_workspace else "TASK" if row.task_id else "PORTFOLIO"
    name = row.member.workspace.name if row.whole_workspace else row.task.title if row.task_id else row.portfolio.name
    return dict(id=row.pk, scope=scope,
                target_id=row.task_id or row.portfolio_id or row.member.workspace_id, target_name=name,
                member_name=row.member.user.full_name or row.member.user.email,
                granted_by=row.granted_by.full_name or row.granted_by.email if row.granted_by else None,
                created_at=row.created_at, mode=row.mode)


def validate_fields(data, allowed):
    if not hasattr(data, "keys") or set(data.keys()) - allowed or not data:
        raise ValidationError("Provide only the supported fields.")


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
def watchers(request, workspace_id):
    if request.method == "GET":
        member = membership(request, workspace_id, admin=True)
        rows = grants_for(member).select_related("member__user", "member__workspace", "granted_by", "task", "portfolio").order_by("-created_at")
        return Response([grant_data(row) for row in rows])
    validate_fields(request.data, {"member_id", "scope", "target_id", "mode"})
    payload = GrantInput(data=request.data)
    payload.is_valid(raise_exception=True)
    data = payload.validated_data
    with transaction.atomic():
        actor = membership(request, workspace_id, admin=True)
        recipient = get_object_or_404(WorkspaceMembership.objects.select_for_update(), workspace_id=workspace_id,
                                      pk=data["member_id"], state=WorkspaceMembership.State.ACTIVE)
        if recipient.access_scope:
            raise ValidationError("This member already has restricted onboarding access.")
        if data["scope"] == "WORKSPACE":
            if data["target_id"] != actor.workspace_id:
                raise ValidationError({"target_id": "Select the current workspace."})
            target_fields = {"whole_workspace": True}
        else:
            kind = "task" if data["scope"] == "TASK" else "portfolio"
            targets = eligible_tasks(request, actor).filter(visible_task_filter(request, actor.workspace)).distinct() if kind == "task" else portfolios(request, actor)
            target = get_object_or_404(targets, pk=data["target_id"])
            recipient_request = SimpleNamespace(user=recipient.user)
            recipient_targets = eligible_tasks(recipient_request, recipient) if kind == "task" else portfolios(recipient_request, recipient)
            if not recipient_targets.filter(pk=target.pk).exists():
                raise ValidationError("This member cannot access the target's private location. A watcher does not override private access.")
            target_fields = {kind: target}
        try:
            with transaction.atomic():
                grant = WatcherGrant.objects.create(member=recipient, granted_by=request.user, mode=data["mode"], **target_fields)
        except IntegrityError as exc:
            raise ValidationError("This member is already watching that item. Edit the existing grant.") from exc
        record_audit(request, actor.workspace, "watcher.granted", "watcher_grant", grant.pk,
                     {"scope": data["scope"], "target_id": str(data["target_id"]), "mode": grant.mode, "member_id": str(recipient.pk)})
    return Response(grant_data(grant), status=201)


@api_view(["PATCH", "DELETE"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def watcher_grant(request, workspace_id, grant_id):
    actor = membership(request, workspace_id, admin=True)
    grant = get_object_or_404(grants_for(actor), pk=grant_id)
    WorkspaceMembership.objects.select_for_update().get(pk=grant.member_id)
    grant = get_object_or_404(grants_for(actor).select_for_update(), pk=grant_id)
    if request.method == "DELETE":
        record_audit(request, actor.workspace, "watcher.revoked", "watcher_grant", grant.pk,
                     {"member_id": str(grant.member_id), "target_id": str(grant.task_id or grant.portfolio_id or actor.workspace_id), "mode": grant.mode})
        grant.delete()
        return Response(status=204)
    validate_fields(request.data, {"mode"})
    data = GrantMode(data=request.data)
    data.is_valid(raise_exception=True)
    previous = grant.mode
    grant.mode = data.validated_data["mode"]
    grant.save(update_fields=("mode",))
    record_audit(request, actor.workspace, "watcher.access_changed", "watcher_grant", grant.pk,
                 {"before": previous, "after": grant.mode})
    return Response({"mode": grant.mode})


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def watcher_targets(request, workspace_id):
    actor = membership(request, workspace_id, admin=True)
    query = request.query_params.get("q", "").strip()[:120]
    if request.query_params.get("scope") == "WORKSPACE":
        return Response([dict(id=actor.workspace_id, name=actor.workspace.name, context="Current workspace")])
    if request.query_params.get("scope") == "PORTFOLIO":
        rows = portfolios(request, actor).filter(name__icontains=query).order_by("name", "id")[:100]
        return Response([dict(id=row.pk, name=row.name, context=row.space.name) for row in rows.select_related("space")])
    if request.query_params.get("scope") != "TASK":
        raise ValidationError("Select Workspace, Portfolio, or Task.")
    rows = (eligible_tasks(request, actor).filter(visible_task_filter(request, actor.workspace),
            title__icontains=query).distinct().select_related("work_list").order_by("title", "id")[:100])
    return Response([dict(id=row.pk, name=row.title, context=row.work_list.name if row.work_list_id else "Workspace task") for row in rows])


def task_data(task, can_manage):
    return dict(id=task.pk, title=task.title, description=task.description, status=task.status,
                portfolio=task.work_list.name if task.work_list_id else None, can_manage=can_manage,
                status_options=task_status_options(task.work_list, task.workspace),
                checkpoints=[dict(id=item.pk, title=item.title, is_completed=item.is_completed,
                                  weight_percent=item.weight_percent) for item in task.work_items.all()],
                progress_percent=task.progress_percent)


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def watching(request, workspace_id):
    member = membership(request, workspace_id)
    query = request.query_params.get("q", "").strip()[:120]
    try:
        offset = max(0, int(request.query_params.get("offset", 0)))
    except ValueError as exc:
        raise ValidationError("Invalid offset.") from exc
    rows = watched_tasks(request, member).filter(title__icontains=query).select_related("work_list").order_by("title", "id")
    match = list(rows[offset:offset + 51])
    return Response({"results": [dict(id=t.pk, title=t.title, status=t.status,
                     portfolio=t.work_list.name if t.work_list_id else None) for t in match[:50]],
                     "next_offset": offset + 50 if len(match) > 50 else None})


def locked_watched_task(request, member, task_id):
    # Acquire member first in writes, so a revocation can never be skipped
    # between permission checking and mutation.
    task = get_object_or_404(HomeTask.objects.select_for_update(), pk=task_id, workspace_id=member.workspace_id)
    if not watched_tasks(request, member).filter(pk=task.pk).exists():
        from rest_framework.exceptions import NotFound
        raise NotFound()
    if not watched_tasks(request, member, WatcherGrant.Mode.MANAGE).filter(pk=task.pk).exists():
        raise PermissionDenied("This watcher has view-only access.")
    return task


@api_view(["GET", "PATCH"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def watching_task(request, workspace_id, task_id):
    member = membership(request, workspace_id, lock=request.method == "PATCH")
    if request.method == "GET":
        task = get_object_or_404(watched_tasks(request, member), pk=task_id)
        return Response(task_data(task, watched_tasks(request, member, WatcherGrant.Mode.MANAGE).filter(pk=task_id).exists()))
    validate_fields(request.data, {"title", "description", "status"})
    # Use the same workspace-bound serializer and update workflow as normal tasks.
    from apps.workspaces.context import active_workspace_for
    if active_workspace_for(request).pk != member.workspace_id:
        raise PermissionDenied("Switch to this workspace before making changes.")
    task = locked_watched_task(request, member, task_id)
    view = TaskViewSet()
    view.request = request
    view.format_kwarg = None
    view.action = "partial_update"
    serializer = view.get_serializer(task, data=request.data, partial=True)
    serializer.is_valid(raise_exception=True)
    view._perform_authorized_update(serializer)
    return Response(task_data(task, True))


@api_view(["PATCH"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def watching_checkpoint(request, workspace_id, task_id, item_id):
    member = membership(request, workspace_id, lock=True)
    validate_fields(request.data, {"is_completed"})
    if type(request.data.get("is_completed")) is not bool:
        raise ValidationError({"is_completed": "Select complete or incomplete."})
    task = locked_watched_task(request, member, task_id)
    item = get_object_or_404(task.work_items.select_for_update(), pk=item_id)
    complete = request.data["is_completed"]
    if item.is_completed == complete:
        return Response(task_data(task, True))
    if not complete and is_completed(task.status, task_status_options(task.work_list, task.workspace)):
        raise ValidationError({"is_completed": "Reopen the task before reopening a completed checkpoint."})
    if complete:
        require_task_progress_ready(task)
    serializer = TaskWorkItemSerializer(item, data={"is_completed": complete}, partial=True, context={"task": task})
    serializer.is_valid(raise_exception=True)
    serializer.save(completed_at=timezone.now() if complete else None, completed_by=request.user if complete else None)
    progress = sum(task.work_items.filter(is_completed=True).values_list("weight_percent", flat=True))
    if task.progress_percent != progress:
        task.progress_percent = progress
        task.save(update_fields=("progress_percent", "updated_at"))
        HomeTaskProgressUpdate.objects.create(task=task, author=request.user, progress_percent=progress, note="Watcher updated a checkpoint.")
    record_audit(request, member.workspace, "task.work_item_updated", "task_work_item", item.pk,
                 {"is_completed": complete, "progress_percent": progress})
    return Response(task_data(task, True))

def watcher_location(request, member, portfolio):
    """Authorize the target itself without expanding private hierarchy or project access."""
    from apps.project_planning.policy import project_on_chain
    if portfolio is None:
        return True
    chain = _scope_chain(portfolio)
    if (portfolio.space.workspace_id != member.workspace_id or portfolio.space.archived_at
            or any(item.archived_at for item in chain)
            or project_on_chain(request, chain, member.workspace_id)
            or getattr(portfolio, "project_binding", None) is not None):
        return False
    return can_access_scope(request, portfolio)


def is_standard_location(portfolio):
    return portfolio is None or (portfolio.space.visibility == "WORKSPACE"
                                 and all(item.visibility != "PRIVATE" for item in _scope_chain(portfolio)))


def watcher_candidates(workspace_id):
    return WorkspaceMembership.objects.filter(workspace_id=workspace_id, state=WorkspaceMembership.State.ACTIVE,
                                              access_scope="").select_related("user")


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def watcher_task_options(request, workspace_id):
    actor = membership(request, workspace_id, admin=True)
    portfolio = None
    raw = request.query_params.get("portfolio")
    raw_parent = request.query_params.get("parent")
    parent = None
    if raw_parent:
        parent_id = serializers.UUIDField().run_validation(raw_parent)
        parent = get_object_or_404(
            HomeTask.objects.filter(workspace_id=workspace_id, archived_at__isnull=True)
            .filter(visible_task_filter(request, actor.workspace)).distinct()
            .select_related("work_list__space", "work_list__folder"), pk=parent_id)
        portfolio = parent.work_list
    elif raw:
        key = serializers.UUIDField().run_validation(raw)
        portfolio = get_object_or_404(WorkList.objects.select_related("space", "folder"), pk=key, space__workspace_id=workspace_id)
    if not watcher_location(request, actor, portfolio):
        return Response({"available": False, "options": []})
    standard = is_standard_location(portfolio)
    boundary = Q(whole_workspace=True) if standard else Q(pk__in=[])
    if portfolio:
        boundary |= Q(portfolio=portfolio)
    modes = {}
    for grant in grants_for(actor).filter(boundary):
        entry = modes.setdefault(grant.member_id, {})
        entry["Workspace" if grant.whole_workspace else "Portfolio"] = grant.mode
    parent_modes = dict(grants_for(actor).filter(task=parent, mode__in=("VIEW", "MANAGE"))
                        .values_list("member_id", "mode")) if parent else {}
    options = []
    for candidate in watcher_candidates(workspace_id).order_by("user__full_name", "user__email", "id"):
        if not standard and not watcher_location(SimpleNamespace(user=candidate.user), candidate, portfolio):
            continue
        defaults = modes.get(candidate.id, {})
        modes_in_effect = list(defaults.values())
        options.append({"member_id": candidate.id, "name": candidate.user.full_name or candidate.user.email,
                        "mode": "MANAGE" if "MANAGE" in modes_in_effect else ("VIEW" if modes_in_effect else None),
                        "sources": list(defaults), "parent_mode": parent_modes.get(candidate.id)})
    return Response({"available": True, "options": options})


def save_task_watcher_overrides(request, task, overrides):
    actor = membership(request, task.workspace_id, admin=True)
    if len(overrides) > 100:
        raise ValidationError({"watcher_overrides": "Select at most 100 task-specific changes."})
    if not watcher_location(request, actor, task.work_list):
        raise ValidationError({"watcher_overrides": "Watchers are unavailable for this task location."})
    normalized = {serializers.UUIDField().run_validation(key): mode for key, mode in overrides.items()}
    members = list(watcher_candidates(task.workspace_id).filter(id__in=normalized).order_by("id").select_for_update(of=("self",)))
    if len(members) != len(normalized):
        raise ValidationError({"watcher_overrides": "Choose active members of this workspace without restricted access."})
    for member in members:
        if not watcher_location(SimpleNamespace(user=member.user), member, task.work_list):
            raise ValidationError({"watcher_overrides": "A selected watcher cannot access this task location."})
        grant = WatcherGrant.objects.create(task=task, member=member, mode=normalized[member.pk], granted_by=request.user)
        record_audit(request, task.workspace, "watcher.granted", "watcher_grant", grant.pk,
                     {"scope": "TASK", "target_id": str(task.pk), "mode": grant.mode, "member_id": str(member.pk)})
