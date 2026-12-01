from uuid import UUID

from rest_framework.exceptions import PermissionDenied

from .models import WorkspaceMembership


def active_workspace_for(request):
    workspace_id = request.headers.get("X-Workspace-ID")
    memberships = WorkspaceMembership.objects.filter(user=request.user, state=WorkspaceMembership.State.ACTIVE).select_related("workspace")
    if workspace_id:
        try:
            workspace_id = UUID(workspace_id)
        except (TypeError, ValueError, AttributeError) as exc:
            raise PermissionDenied("The selected workspace id is invalid.") from exc
        membership = memberships.filter(workspace_id=workspace_id).first()
        if not membership:
            raise PermissionDenied("You are not an active member of the selected workspace.")
        return membership.workspace
    membership = memberships.order_by("joined_at").first()
    if not membership:
        raise PermissionDenied("This account does not have an active workspace.")
    return membership.workspace


def active_membership_for(request, workspace=None):
    workspace = workspace or active_workspace_for(request)
    membership = WorkspaceMembership.objects.filter(workspace=workspace, user=request.user, state=WorkspaceMembership.State.ACTIVE).first()
    if not membership:
        raise PermissionDenied("You are not an active member of the selected workspace.")
    return membership
