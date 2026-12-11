"""Portal-wide administrators are distinct from workspace-scoped admins."""
from copy import copy

from .models import WorkspaceApiKey, WorkspaceMembership


def is_portal_admin_user(user):
    return bool(user and user.is_authenticated and user.is_active and (user.is_superuser or user.role == "ADMIN"))


def has_portal_workspace_access(request):
    return is_portal_admin_user(request.user) and not isinstance(getattr(request, "auth", None), WorkspaceApiKey)


def effective_admin(row):
    # Never persist this effective role/state. The real owner and member record are unchanged.
    actor = copy(row)
    actor.role = WorkspaceMembership.Role.OWNER
    actor.state = WorkspaceMembership.State.ACTIVE
    actor.access_scope = ""
    actor.access_scope_id = None
    return actor


def workspace_actor_for_user(workspace, user, *, portal=False, lock=False):
    rows = WorkspaceMembership.objects.filter(workspace=workspace, user=user)
    if lock:
        rows = rows.select_for_update()
    else:
        rows = rows.select_related("custom_role__parent")
    if not portal or not is_portal_admin_user(user):
        member = rows.filter(state=WorkspaceMembership.State.ACTIVE).first()
        if member:
            member.user = user
        return member
    row = rows.first()
    if row is None:
        # Some existing APIs store a membership FK for audit or user preferences.
        # This anchor never grants inherited workspace access on its own.
        row, _ = WorkspaceMembership.objects.get_or_create(workspace=workspace, user=user, defaults={
            "role": WorkspaceMembership.Role.MEMBER, "state": WorkspaceMembership.State.SUSPENDED,
            "portal_admin_anchor": True,
        })
        if lock:
            row = rows.get()
    row.user = user
    return effective_admin(row)
