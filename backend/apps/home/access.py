from django.db.models import Q
from rest_framework.exceptions import PermissionDenied

from apps.hierarchy.access import accessible_lists, can_access_scope
from apps.workspaces.models import WorkspaceMembership, WorkspaceRole
from apps.workspaces.context import active_workspace_for


def visible_task_filter(request, workspace=None):
    workspace = workspace or active_workspace_for(request)
    # Serializing a task tree reuses the same guard; never cache across requests
    # or while a mutation may be changing the data used to determine visibility.
    read_only = getattr(request, "method", None) in ("GET", "HEAD")
    if not read_only:
        return _task_visibility(request, workspace)
    key = (request.user.pk, workspace.pk)
    cache = getattr(request, "_task_visibility_cache", None)
    if cache is None:
        cache = request._task_visibility_cache = {}
    if key not in cache:
        cache[key] = _task_visibility(request, workspace)
    return cache[key]


def _task_visibility(request, workspace):
    actor = WorkspaceMembership.objects.select_related("custom_role__parent").filter(
        workspace=workspace, user=request.user, state=WorkspaceMembership.State.ACTIVE,
    ).first()
    if not actor or (not actor.access_scope and not actor.has_permission("use_tasks")):
        return Q(pk__in=[])
    from apps.project_planning.policy import task_visibility_guard
    accessible = accessible_lists(request, workspace=workspace).filter(archived_at__isnull=True, space__archived_at__isnull=True)
    guard = task_visibility_guard(request, workspace, actor, accessible)
    assigned = Q(assignees=request.user)
    lists = accessible.values("id")
    if actor.access_scope:
        # A scoped invitation narrows access. It never substitutes for assignment.
        return guard & assigned & Q(work_list_id__in=lists)
    if actor.has_permission("manage_tasks"):
        return guard
    boundary = Q(work_list__isnull=True) | Q(work_list_id__in=lists)
    if actor.role == WorkspaceMembership.Role.ADMIN:
        # Administrative read access does not re-enable a denied edit permission.
        return guard & boundary

    # Project managers retain oversight inside their own accessible projects.
    from apps.project_planning.models import ProjectList
    managed_lists = ProjectList.objects.filter(project__workspace=workspace).filter(
        Q(project__owner_membership=actor) | Q(project__grants__membership=actor, project__grants__role="MANAGER"),
    ).values("work_list_id")
    # A team, mirror, reviewer, watcher, or creator relationship is not an
    # assignment. A direct assignment cannot override the source list's privacy.
    return guard & boundary & (assigned | Q(work_list_id__in=managed_lists))



def may_update_assigned_status(request, member, task):
    """Status-only edits never bypass source membership, assignment, or project rules."""
    if (not member or member.workspace_id != task.workspace_id
            or member.state != WorkspaceMembership.State.ACTIVE or member.access_scope
            or not task.assignees.filter(pk=request.user.pk).exists()
            or (task.work_list_id and not can_access_scope(request, task.work_list))):
        return False
    from apps.project_planning.policy import canonical_project
    return not canonical_project(task)


def require_task_edit(request, task):
    actor = WorkspaceMembership.objects.select_related("custom_role__parent").filter(
        workspace=task.workspace, user=request.user, state=WorkspaceMembership.State.ACTIVE,
    ).first()
    if actor and actor.access_scope:
        raise PermissionDenied("Scoped viewers cannot change tasks.")
    from apps.project_planning.policy import require_project_mutation
    require_project_mutation(task, request, actor)
    if actor and actor.has_permission("manage_tasks"):
        return
    if actor and actor.work_role == WorkspaceRole.Preset.DEVELOPER:
        if task.owner_id == request.user.pk or task.assignees.filter(pk=request.user.pk).exists():
            return
        raise PermissionDenied("Only the owner or an assigned developer can edit this task.")
    if task.work_list_id and not can_access_scope(request, task.work_list, write=True) and not task.assignees.filter(pk=request.user.pk).exists():
        raise PermissionDenied("You cannot edit a task in this List.")



def visible_meetings(request, membership):
    from django.db.models import Exists, OuterRef, Q
    from .models import HomeMeeting, HomeMeetingAttendee
    from apps.workspaces.models import WorkspaceMembership

    rows = HomeMeeting.objects.filter(workspace_id=membership.workspace_id)
    if membership.work_role == WorkspaceRole.Preset.DEVELOPER:
        return rows.none()
    if membership.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
        return rows
    attendee = HomeMeetingAttendee.objects.filter(meeting_id=OuterRef("pk"), user_id=request.user.id)
    return rows.filter(Q(sharing=HomeMeeting.Sharing.WORKSPACE) | Q(owner_id=request.user.id) | Q(Exists(attendee)))


def can_edit_meeting(request, meeting, membership):
    from apps.workspaces.models import WorkspaceMembership

    return (membership.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN)
            or meeting.owner_id == request.user.id or meeting.attendees.filter(user_id=request.user.id).exists())
