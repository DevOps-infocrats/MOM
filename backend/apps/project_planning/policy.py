"""Project roles intersect the existing Space and descendant scope checks."""
from django.db.models import Q
from rest_framework.exceptions import NotFound, PermissionDenied

from apps.workspaces.models import WorkspaceMembership, WorkspaceRole
from .models import Project, ProjectList

ADMIN_ROLES = (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN)
MANAGE = ("ADMIN", "MANAGER")


def is_admin(member):
    return member.role in ADMIN_ROLES or member.work_role == WorkspaceRole.Preset.MANAGEMENT


def role_for(project, member):
    if member is None or member.workspace_id != project.workspace_id or member.state != WorkspaceMembership.State.ACTIVE:
        return None
    if is_admin(member):
        return "ADMIN"
    if member.id == project.owner_membership_id:
        return "MANAGER"
    return project.grants.filter(membership=member).values_list("role", flat=True).first()


def visible_projects(request, member, *, archived=False):
    from apps.hierarchy.access import accessible_spaces
    rows = Project.objects.filter(workspace_id=member.workspace_id,
                                  space_id__in=accessible_spaces(request, workspace=member.workspace).values("id"))
    if not archived:
        rows = rows.filter(archived_at__isnull=True, space__archived_at__isnull=True, root_folder__archived_at__isnull=True)
    if not is_admin(member):
        rows = rows.filter(Q(owner_membership_id=member.id) | Q(grants__membership_id=member.id))
    return rows.distinct()


def project_on_chain(request, chain, workspace_id):
    ids = [scope.id for scope in chain if scope._meta.model_name == "folder"]
    if not ids:
        return None
    cache = getattr(request, "_project_root_cache", None)
    if cache is None:
        cache = {}
        request._project_root_cache = cache
    if workspace_id not in cache:
        cache[workspace_id] = {row.root_folder_id: row for row in Project.objects.filter(workspace_id=workspace_id).select_related("root_folder")}
    return next((cache[workspace_id][key] for key in ids if key in cache[workspace_id]), None)


def canonical_project(task):
    if not task.work_list_id:
        return None
    return Project.objects.filter(list_bindings__work_list_id=task.work_list_id, workspace_id=task.workspace_id).first()


def task_visibility_guard(request, workspace, member, accessible):
    if not member:
        return Q(pk__in=[])
    mapped = ProjectList.objects.filter(project__workspace=workspace).values("work_list_id")
    if not mapped.exists():
        return Q(workspace_id=workspace.pk)
    allowed = ProjectList.objects.filter(project_id__in=visible_projects(request, member).values("id")).values("work_list_id")
    # Mirrors, task assignment and team membership never widen project boundaries.
    # Descendant private folders/lists are evaluated by the existing hierarchy access service.
    eligible = accessible.filter(pk__in=allowed, archived_at__isnull=True)
    return (~Q(work_list_id__in=mapped) | Q(work_list_id__in=eligible.values("id"))) & Q(workspace_id=workspace.pk)


def require_project_mutation(task, request, member):
    project = canonical_project(task)
    if project is None:
        return
    if project.archived_at or project.space.archived_at:
        raise NotFound("Task not found.")
    if getattr(request, "_project_planning_write", None) != project.id or role_for(project, member) not in ("ADMIN", "MANAGER", "MEMBER"):
        raise PermissionDenied("Edit this work from its Project Planner.")
