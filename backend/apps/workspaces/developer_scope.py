"""Fail closed on unaudited routes for a team-scoped Developer membership."""
from rest_framework.exceptions import PermissionDenied

from .models import WorkspaceRole


_DEVELOPER_READ = frozenset({
    "workspace-detail", "workspace-members", "workspace-teams", "workspace-team-members",
    "workspace-priority-colors", "workspace-task-views",
    "workspace-watching", "workspace-watching-task",
    "home-task-list", "home-task-detail", "home-task-status-list", "home-inbox-list",
    "home-task-brd", "home-task-download-brd", "home-task-blockers",
    "home-global-search", "home-overview", "home-overview-all-tasks", "home-overview-preferences",
    "home-overview-task-view-preferences",
})
_DEVELOPER_WRITES = {
    "home-inbox-read": frozenset({"POST"}),
    "home-inbox-state": frozenset({"POST"}),
    "home-inbox-clear-all": frozenset({"POST"}),
    "home-overview-preferences": frozenset({"PUT"}),
    "home-task-assigned-status": frozenset({"PATCH"}),
    "home-overview-task-view-preferences": frozenset({"PUT"}),
    "workspace-task-views": frozenset({"POST"}),
    "home-task-brd": frozenset({"POST"}),
    "home-task-blockers": frozenset({"POST"}),
    "home-task-blocker-action": frozenset({"POST"}),
    "workspace-task-view-detail": frozenset({"PATCH", "DELETE"}),
    "workspace-watching-task": frozenset({"PATCH"}),
    "workspace-watching-checkpoint": frozenset({"PATCH"}),
}


def require_developer_surface(request, membership):
    if membership.work_role != WorkspaceRole.Preset.DEVELOPER:
        return
    route = getattr(request, "resolver_match", None)
    name = route.url_name if route else None
    if request.method in ("GET", "HEAD") and name in _DEVELOPER_READ:
        return
    if request.method in _DEVELOPER_WRITES.get(name, ()):
        return
    raise PermissionDenied("Developer access is limited to scoped tasks and their own teams.")
