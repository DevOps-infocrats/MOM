"""Constrained workspace membership: safe viewer routes and hierarchy boundary."""
from rest_framework.exceptions import PermissionDenied, ValidationError

_READ = {
    "workspace-detail", "workspace-priority-colors",
    "space-list", "space-detail", "space-statuses", "folder-list", "folder-detail",
    "work-list-list", "work-list-detail", "work-list-statuses", "group-list", "group-detail",
    "home-global-search", "home-task-list", "home-task-detail", "home-task-status-list", "home-task-work-items",
    "home-task-brd", "home-task-download-brd",
}


def require_member_scope_surface(request, membership):
    if not membership.access_scope:
        return
    resolved = getattr(request, "resolver_match", None)
    # Test clients may use force_authenticate, but URL policy still applies.
    if request.method in ("GET", "HEAD") and resolved and resolved.url_name in _READ:
        return
    raise PermissionDenied("This membership has view-only access to its selected Portfolio or Project.")


def enrollment_scope(request, workspace, actor, details):
    """Validate before creating any account, membership, or setup email."""
    from apps.hierarchy.access import can_access_scope, _scope_chain
    from apps.hierarchy.models import Folder, WorkList
    from apps.project_planning.policy import project_on_chain

    kind = details.get("access_scope", "WORKSPACE")
    target_id = details.get("access_scope_id")
    if kind == "WORKSPACE":
        if target_id:
            raise ValidationError({"access_scope_id": "Workspace access does not take a target."})
        return {}
    if not actor.has_permission("manage_project_access") and actor.role not in ("OWNER", "ADMIN"):
        raise PermissionDenied("You cannot grant access to a Portfolio or Project.")
    if any((details.get("role") != "MEMBER", details.get("custom_role_id"), details.get("team_id"))):
        raise ValidationError({"access_scope": "Choose Member without a team or privilege role for scoped access."})
    model = Folder if kind == "SUBSPACE" else WorkList
    target = model.objects.filter(pk=target_id, space__workspace=workspace, space__archived_at__isnull=True,
                                  archived_at__isnull=True).select_related("space").first()
    if (not target or not can_access_scope(request, target)
            or any(item.archived_at for item in _scope_chain(target))):
        raise ValidationError({"access_scope_id": "Choose an active destination you can access in this workspace."})
    if project_on_chain(request, _scope_chain(target), workspace.pk):
        raise ValidationError({"access_scope_id": "Use the project's own member access settings for this destination."})
    return {"access_scope": kind, "access_scope_id": target.pk}


def scope_target(request, membership):
    if not membership.access_scope:
        return None
    from apps.hierarchy.models import Folder, WorkList
    cache = getattr(request, "_onboarded_scope_targets", None)
    if cache is None:
        cache = request._onboarded_scope_targets = {}
    if membership.pk not in cache:
        model = {"SUBSPACE": Folder, "PORTFOLIO": WorkList}.get(membership.access_scope)
        cache[membership.pk] = (model.objects.filter(pk=membership.access_scope_id, archived_at__isnull=True,
                                space__workspace_id=membership.workspace_id, space__archived_at__isnull=True)
                                .select_related("space").first() if model else None)
    return cache[membership.pk]


def scope_contains(request, membership, obj, chain):
    """The selected container plus only the navigation ancestors, never siblings."""
    from apps.hierarchy.access import _scope_chain
    from apps.hierarchy.models import Folder

    target = scope_target(request, membership)
    if not target or target.space_id != obj.space_id:
        return False
    target_chain = _scope_chain(target)
    if any(item.archived_at for item in chain) or any(item.archived_at for item in target_chain):
        return False
    if type(obj) is type(target) and obj.pk == target.pk:
        return True
    if isinstance(obj, Folder) and obj.pk in {folder.pk for folder in target_chain if isinstance(folder, Folder)}:
        return True  # Allows navigation to the destination, not sibling lists.
    if membership.access_scope != "SUBSPACE":
        return False
    candidate_chain = [entry.pk for entry in chain]
    if target.pk not in candidate_chain:
        return False
    # A newly/private child scope requires its own grant; it is not inherited.
    return not any(entry.visibility == "PRIVATE" for entry in chain[candidate_chain.index(target.pk) + 1:])
