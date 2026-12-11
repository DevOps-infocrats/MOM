from django.db.models import Q
from rest_framework.exceptions import PermissionDenied

from apps.hierarchy.access import accessible_lists, can_access_scope
from apps.workspaces.models import WorkspaceMembership, WorkspaceRole
from apps.workspaces.context import active_membership_for, active_workspace_for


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


def reporting_assignee_ids(request, manager):
    """Active human reports shared through the workspace directory, not a task's accountable label."""
    if (manager.access_scope or manager.state != WorkspaceMembership.State.ACTIVE
            or not request.user.is_active or manager.work_role == WorkspaceRole.Preset.DEVELOPER):
        return frozenset()
    read_only = getattr(request, "method", None) in ("GET", "HEAD")
    key = (manager.workspace_id, manager.pk)
    if read_only:
        cache = getattr(request, "_reporting_assignee_ids", None)
        if cache is None:
            cache = request._reporting_assignee_ids = {}
        if key in cache:
            return cache[key]
    rows = WorkspaceMembership.objects.filter(
        workspace_id=manager.workspace_id, state=WorkspaceMembership.State.ACTIVE,
        user__is_active=True, access_scope="", portal_admin_anchor=False,
        manager_id__isnull=False,
    ).values_list("pk", "manager_id", "user_id")
    children = {}
    for membership_id, manager_id, user_id in rows:
        children.setdefault(manager_id, []).append((membership_id, user_id))
    seen = {manager.pk}
    users = set()
    stack = [manager.pk]
    while stack:
        for membership_id, user_id in children.get(stack.pop(), ()):
            if membership_id not in seen:
                seen.add(membership_id)
                users.add(user_id)
                stack.append(membership_id)
    result = frozenset(users)
    if read_only:
        cache[key] = result
    return result


def supervises_task_assignee(request, member, task):
    return (member.workspace_id == task.workspace_id
            and task.assignees.filter(pk__in=reporting_assignee_ids(request, member)).exists())


def _task_visibility(request, workspace):
    actor = active_membership_for(request, workspace, required=False)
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
    # Hierarchy access, like direct assignment, never overrides the source list or project.
    reported = Q(assignees__in=reporting_assignee_ids(request, actor))
    return guard & boundary & (assigned | Q(owner_id=request.user.pk) | reported | Q(work_list_id__in=managed_lists))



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
    actor = active_membership_for(request, task.workspace)
    if actor and actor.access_scope:
        raise PermissionDenied("Scoped viewers cannot change tasks.")
    from apps.project_planning.policy import canonical_project, require_project_mutation
    require_project_mutation(task, request, actor)
    if actor.has_permission("manage_tasks"):
        return
    assigned = task.assignees.filter(pk=request.user.pk).exists()
    owner = task.owner_id == request.user.pk
    if actor.work_role == WorkspaceRole.Preset.DEVELOPER:
        if owner or assigned:
            return
        raise PermissionDenied("Only the owner or an assigned developer can edit this task.")
    if (not assigned and not owner and actor.role == WorkspaceMembership.Role.MEMBER
            and supervises_task_assignee(request, actor, task) and not canonical_project(task)):
        if not actor.has_permission("edit_tasks") or getattr(request, "method", None) == "DELETE":
            raise PermissionDenied("Reporting access does not grant permission for this change.")
    if task.work_list_id and not can_access_scope(request, task.work_list, write=True) and not assigned:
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
