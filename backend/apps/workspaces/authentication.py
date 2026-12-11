"""JWT authentication with a default-deny surface for Developer workspaces."""
from uuid import UUID

from rest_framework.exceptions import PermissionDenied
from rest_framework_simplejwt.authentication import JWTAuthentication

from .developer_scope import require_developer_surface
from .member_scope import require_member_scope_surface
from .models import WorkspaceMembership, WorkspaceRole
from .portal_access import is_portal_admin_user
from .feature_policy import require_feature_surface, route_permissions


class WorkspaceJWTAuthentication(JWTAuthentication):
    def authenticate(self, request):
        identity = super().authenticate(request)
        if identity is None:
            return None
        user, _ = identity
        if is_portal_admin_user(user):
            return identity  # Scoped member policies do not restrict a trusted portal admin.
        narrowed = WorkspaceMembership.objects.filter(user=user, state=WorkspaceMembership.State.ACTIVE).exclude(access_scope="")
        # Most accounts have no scoped memberships and keep their current routes.
        developers = WorkspaceMembership.objects.select_related("custom_role").filter(
            user=user, state=WorkspaceMembership.State.ACTIVE, role=WorkspaceMembership.Role.MEMBER,
            custom_role__preset=WorkspaceRole.Preset.DEVELOPER,
        )
        route = request.resolver_match
        name = route.url_name if route else ""
        if name == "health" or (route and route.namespace == "authentication") or (
                name == "workspace-list" and request.method in ("GET", "HEAD")):
            return identity

        # Inbox has no workspace foreign key and can contain history from more
        # than one workspace, so an alternate workspace header is not a scope.
        if name and name.startswith("home-inbox-") and (developers.exists() or narrowed.exists()):
            raise PermissionDenied("Inbox history is not available for team-scoped Developer accounts.")
        # Workspace directory APIs resolve a URL workspace; other modules use
        # the active header (or the first active workspace if absent).
        selector = ((route.kwargs.get("pk") or route.kwargs.get("workspace_id")) if route and name and name.startswith("workspace-") else None)
        selector = selector or request.headers.get("X-Workspace-ID")
        if selector:
            try:
                selected = UUID(str(selector))
                membership = developers.filter(workspace_id=selected).first()
                limited = narrowed.filter(workspace_id=selected).first()
            except (TypeError, ValueError):
                membership = limited = None  # The source workspace resolver rejects malformed IDs.
        elif developers.exists() or narrowed.exists():
            first = WorkspaceMembership.objects.filter(
                user=user, state=WorkspaceMembership.State.ACTIVE,
            ).order_by("joined_at").values_list("workspace_id", flat=True).first()
            membership = developers.filter(workspace_id=first).first()
            limited = narrowed.filter(workspace_id=first).first()
        else:
            membership = limited = None
        if route_permissions(request):
            feature_member = WorkspaceMembership.objects.filter(user=user, state=WorkspaceMembership.State.ACTIVE).select_related("custom_role__parent")
            if selector:
                try:
                    feature_member = feature_member.filter(workspace_id=UUID(str(selector)))
                except (TypeError, ValueError):
                    raise PermissionDenied("The selected workspace id is invalid.")
            feature_member = feature_member.order_by("joined_at").first()
            if feature_member:
                require_feature_surface(request, feature_member)
        if limited:
            require_member_scope_surface(request, limited)
        if membership:
            require_developer_surface(request, membership)
        return identity
