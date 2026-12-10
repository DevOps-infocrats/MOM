from uuid import UUID

from rest_framework.exceptions import PermissionDenied

from .models import WorkspaceMembership
from .developer_scope import require_developer_surface
from .member_scope import require_member_scope_surface
from .feature_policy import require_feature_surface


def active_workspace_for(request):
    workspace_id = request.headers.get("X-Workspace-ID")
    memberships = WorkspaceMembership.objects.filter(user=request.user, state=WorkspaceMembership.State.ACTIVE).select_related("workspace", "custom_role")
    if workspace_id:
        try:
            workspace_id = UUID(workspace_id)
        except (TypeError, ValueError, AttributeError) as exc:
            raise PermissionDenied("The selected workspace id is invalid.") from exc
        membership = memberships.filter(workspace_id=workspace_id).first()
        if not membership:
            raise PermissionDenied("You are not an active member of the selected workspace.")
        require_developer_surface(request, membership)
        require_member_scope_surface(request, membership)
        require_feature_surface(request, membership)
        return membership.workspace
    membership = memberships.order_by("joined_at").first()
    if not membership:
        raise PermissionDenied("This account does not have an active workspace.")
    require_developer_surface(request, membership)
    require_member_scope_surface(request, membership)
    require_feature_surface(request, membership)
    return membership.workspace


def active_membership_for(request, workspace=None):
    workspace = workspace or active_workspace_for(request)
    membership = WorkspaceMembership.objects.filter(workspace=workspace, user=request.user, state=WorkspaceMembership.State.ACTIVE).first()
    if not membership:
        raise PermissionDenied("You are not an active member of the selected workspace.")
    return membership
