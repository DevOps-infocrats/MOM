from django.db.models import Q
from rest_framework.exceptions import PermissionDenied

from apps.workspaces.context import active_membership_for, active_workspace_for
from apps.workspaces.models import WorkspaceMembership
from .models import Folder, ScopeAccessGrant, Space, SpaceAccess, WorkList


def accessible_spaces(request, *, write=False):
    workspace = active_workspace_for(request)
    membership = active_membership_for(request, workspace)
    spaces = Space.objects.filter(workspace=workspace)
    if membership.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
        return spaces
    grant = Q(access_grants__user=request.user)
    if write:
        grant &= Q(access_grants__role=SpaceAccess.Role.EDITOR)
    return spaces.filter(Q(visibility=Space.Visibility.WORKSPACE) | Q(created_by=request.user) | (Q(visibility=Space.Visibility.PRIVATE) & grant)).distinct()


def can_edit_space(request, space):
    return accessible_spaces(request, write=True).filter(pk=space.pk).exists()


def require_space_edit(request, space):
    if not can_edit_space(request, space):
        raise PermissionDenied("You cannot edit this Space or its descendants.")


def require_space_manage(request, space):
    if not can_manage_space(request, space):
        raise PermissionDenied("Only a workspace owner, admin, or Space creator can manage this Space.")


def can_manage_space(request, space):
    membership = active_membership_for(request)
    return membership.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN) or space.created_by_id == request.user.id


def _workspace_admin(request):
    membership = active_membership_for(request)
    return membership.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN)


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
    if _workspace_admin(request):
        return True
    space = obj.space
    if not (accessible_spaces(request, write=write).filter(pk=space.pk).exists()):
        return False
    for scope in _scope_chain(obj):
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


def accessible_folders(request, *, write=False):
    ids = [row.id for row in Folder.objects.filter(space__in=accessible_spaces(request)).select_related("space", "parent") if can_access_scope(request, row, write=write)]
    return Folder.objects.filter(id__in=ids)


def accessible_lists(request, *, write=False):
    ids = [row.id for row in WorkList.objects.filter(space__in=accessible_spaces(request)).select_related("space", "folder", "folder__parent") if can_access_scope(request, row, write=write)]
    return WorkList.objects.filter(id__in=ids)
