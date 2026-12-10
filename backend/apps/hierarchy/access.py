from django.db.models import Q
from rest_framework.exceptions import PermissionDenied

from apps.workspaces.context import active_membership_for, active_workspace_for
from apps.workspaces.models import WorkspaceMembership
from apps.workspaces.member_scope import scope_contains, scope_target
from .models import Folder, ScopeAccessGrant, Space, SpaceAccess, WorkList


def accessible_spaces(request, *, write=False, workspace=None):
    workspace = workspace or active_workspace_for(request)
    membership = active_membership_for(request, workspace)
    spaces = Space.objects.filter(workspace=workspace)
    if membership.access_scope:
        target = scope_target(request, membership)
        if write or not target or any(item.archived_at for item in _scope_chain(target)):
            return spaces.none()
        return spaces.filter(pk=target.space_id)
    if membership.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN) or membership.has_permission("manage_projects"):
        return spaces
    grant = Q(access_grants__user=request.user)
    if write:
        grant &= Q(access_grants__role=SpaceAccess.Role.EDITOR)
    return spaces.filter(Q(visibility=Space.Visibility.WORKSPACE) | Q(created_by=request.user) | (Q(visibility=Space.Visibility.PRIVATE) & grant)).distinct()


def can_edit_space(request, space):
    return accessible_spaces(request, write=True, workspace=space.workspace).filter(pk=space.pk).exists()


def require_space_edit(request, space):
    if not can_edit_space(request, space):
        raise PermissionDenied("You cannot edit this Space or its descendants.")


def require_space_manage(request, space):
    if not can_manage_space(request, space):
        raise PermissionDenied("Only a workspace owner, admin, or Space creator can manage this Space.")


def can_manage_project_access(request, space):
    membership = active_membership_for(request, space.workspace)
    return (membership.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN)
            or membership.has_permission("manage_project_access")
            or space.created_by_id == request.user.id)


def require_project_access_manage(request, space):
    if not can_manage_project_access(request, space):
        raise PermissionDenied("You do not have permission to manage project members.")


def require_workspace_project_manage(request):
    membership = active_membership_for(request)
    if membership.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN) and not membership.has_permission("manage_projects"):
        raise PermissionDenied("You do not have permission to manage workspace projects.")


def can_manage_space(request, space):
    membership = active_membership_for(request, space.workspace)
    return not membership.access_scope and (membership.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN) or membership.has_permission("manage_projects") or space.created_by_id == request.user.id)


def _workspace_admin(request, workspace):
    membership = active_membership_for(request, workspace)
    return membership.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN) or membership.has_permission("manage_projects")


def _scope_chain(obj):
    if isinstance(obj, WorkList):
        chain = []
        folder = obj.folder
        while folder:
            chain.append(folder)
            folder = folder.parent
        chain.reverse()
        chain.append(obj)
        return chain
    chain = []
    folder = obj
    while folder:
        chain.append(folder)
        folder = folder.parent
    return list(reversed(chain))


def can_access_scope(request, obj, *, write=False):
    from apps.project_planning.policy import MANAGE, project_on_chain, role_for
    space = obj.space
    membership = active_membership_for(request, space.workspace)
    chain = _scope_chain(obj)
    project = project_on_chain(request, chain, space.workspace_id)
    if project:
        role = role_for(project, membership)
        if not role or project.archived_at or space.archived_at or project.root_folder.archived_at:
            return False
        if write and (role not in MANAGE or getattr(request, "_project_planning_write", None) != project.id):
            return False
    if membership.access_scope:
        return not write and scope_contains(request, membership, obj, chain)
    if _workspace_admin(request, space.workspace):
        return True
    if not (accessible_spaces(request, write=write, workspace=space.workspace).filter(pk=space.pk).exists()):
        return False
    for scope in chain:
        if project and scope.pk == project.root_folder_id:
            continue  # Project grants, not generic folder permissions, authorize this root.
        if scope.visibility != "PRIVATE":
            continue
        grants = ScopeAccessGrant.objects.filter(user=request.user)
        if write:
            grants = grants.filter(role=ScopeAccessGrant.Role.EDITOR)
        if isinstance(scope, Folder):
            allowed = grants.filter(folder=scope).exists()
        else:
            allowed = grants.filter(work_list=scope).exists()
        if not allowed:
            return False
    return True


def accessible_folders(request, *, write=False, workspace=None):
    ids = [row.id for row in Folder.objects.filter(space__in=accessible_spaces(request, workspace=workspace)).select_related("space", "parent") if can_access_scope(request, row, write=write)]
    return Folder.objects.filter(id__in=ids)


def accessible_lists(request, *, write=False, workspace=None):
    ids = [row.id for row in WorkList.objects.filter(space__in=accessible_spaces(request, workspace=workspace)).select_related("space", "folder", "folder__parent") if can_access_scope(request, row, write=write)]
    return WorkList.objects.filter(id__in=ids)
