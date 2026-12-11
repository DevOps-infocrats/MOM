from uuid import UUID

from rest_framework.exceptions import PermissionDenied

from .models import Workspace, WorkspaceMembership
from .developer_scope import require_developer_surface
from .member_scope import require_member_scope_surface
from .feature_policy import require_feature_surface
from .portal_access import has_portal_workspace_access, workspace_actor_for_user


def active_workspace_for(request):
    workspace_id = request.headers.get("X-Workspace-ID")
    portal = has_portal_workspace_access(request)
    memberships = WorkspaceMembership.objects.filter(user=request.user, state=WorkspaceMembership.State.ACTIVE).select_related("workspace", "custom_role")
    if workspace_id:
        try:
            workspace_id = UUID(workspace_id)
        except (TypeError, ValueError, AttributeError) as exc:
            raise PermissionDenied("The selected workspace id is invalid.") from exc
        if portal:
            workspace = Workspace.objects.filter(pk=workspace_id).first()
            if workspace is None:
                raise PermissionDenied("The selected workspace is unavailable.")
            return workspace
        membership = memberships.filter(workspace_id=workspace_id).first()
        if not membership:
            raise PermissionDenied("You are not an active member of the selected workspace.")
    else:
        membership = memberships.order_by("joined_at").first()
        if portal:
            workspace = membership.workspace if membership else Workspace.objects.order_by("created_at", "pk").first()
            if workspace:
                return workspace
        if not membership:
            raise PermissionDenied("This account does not have an active workspace.")
    require_developer_surface(request, membership)
    require_member_scope_surface(request, membership)
    require_feature_surface(request, membership)
    return membership.workspace


def active_membership_for(request, workspace=None, *, lock=False, required=True):
    workspace = workspace or active_workspace_for(request)
    portal = has_portal_workspace_access(request)
    # Key-authenticated requests keep their explicitly granted workspace and base membership.
    key = getattr(request, "auth", None)
    if not portal and getattr(key, "membership_id", None) and key.membership.workspace_id != workspace.pk:
        raise PermissionDenied("This API key belongs to a different workspace.")
    member = workspace_actor_for_user(workspace, request.user, portal=portal, lock=lock)
    if member is None and required:
        raise PermissionDenied("You are not an active member of the selected workspace.")
    return member
