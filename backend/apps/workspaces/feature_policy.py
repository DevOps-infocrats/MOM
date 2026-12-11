"""Feature access never grants access to an individual object."""
from rest_framework.exceptions import PermissionDenied

FEATURE_KEYS = (
    "use_tasks", "create_tasks", "edit_tasks", "delete_tasks", "use_spaces", "use_projects",
    "use_planner", "use_meetings", "use_inbox", "use_posts", "use_comments",
    "use_chat", "use_connectors", "use_teams", "use_reporting", "use_docs",
)
SIDEBAR_KEYS = tuple("show_" + name for name in (
    "overview", "my_tasks", "spaces", "projects", "planner", "meetings", "inbox", "posts",
    "replies", "assigned_comments", "chat", "connectors", "teams", "members", "reporting",
    "performance", "ai", "docs", "more", "settings", "task_shortcuts",
))
DEVELOPER_DEFAULTS = {"use_tasks", "use_teams", "use_inbox"}


def surface_default(permission, preset=None):
    if permission in FEATURE_KEYS:
        return preset != "DEVELOPER" or permission in DEVELOPER_DEFAULTS
    return permission in SIDEBAR_KEYS


def route_permissions(request):
    route = getattr(request, "resolver_match", None)
    if not route:
        return ()
    name = route.url_name or ""
    path = route.route or ""
    if name.startswith("home-docs"):
        return ("use_docs",)
    if name.startswith("home-task"):
        if name in {"home-task-list", "home-task-subtasks"} and request.method == "POST":
            return "use_tasks", "create_tasks"
        if name in ("home-task-detail", "home-task-delete-todo") and request.method == "DELETE":
            return "use_tasks", "delete_tasks"
        if name == "home-task-detail" and request.method in {"PUT", "PATCH"}:
            return "use_tasks", "edit_tasks"
        return ("use_tasks",)
    if name.startswith("home-overview") or name in {"home-personal-assignments", "workspace-watching", "workspace-watching-task", "workspace-watching-checkpoint"}:
        return ("use_tasks",)
    if name.startswith(("home-inbox", "task-push")):
        return ("use_inbox",)
    if name.startswith("home-meeting"):
        if name.endswith(("create-task", "convert", "convert-to-task")):
            return "use_meetings", "use_tasks", "create_tasks"
        return ("use_meetings",)
    if name.startswith("home-comment"):
        return "use_comments", "use_tasks"
    if name.startswith("home-post"):
        return ("use_posts",)
    if name.startswith(("home-teams-", "home-zoom-", "home-google-", "home-account-")):
        return ("use_connectors",)
    if name.startswith("chat-"):
        return ("use_chat", "use_tasks") if name.startswith("chat-task-") else ("use_chat",)
    if name in {"workspace-members", "workspace-teams", "workspace-team-members"} or name.startswith("workspace-team-"):
        return ("use_teams",)
    if path.startswith("api/v1/hierarchy/"):
        if name.endswith("-tasks") or name.endswith("-task-calendar"):
            return "use_spaces", "use_tasks"
        return ("use_spaces",)
    if path.startswith("api/v1/planner/"):
        return "use_planner", "use_tasks"
    if path.startswith("api/v1/project-planning/"):
        if "tasks/" in path or "wbs/" in path:
            if "/tasks/" in path and request.method == "POST":
                return "use_projects", "use_tasks", "create_tasks"
            if "/tasks/" in path and request.method == "PATCH":
                return "use_projects", "use_tasks", "edit_tasks"
            return "use_projects", "use_tasks"
        return ("use_projects",)
    return ()


def require_feature_surface(request, membership):
    # Scoped viewers keep their separate, narrower allowlist.
    if membership.access_scope:
        return
    if any(not membership.has_permission(key) for key in route_permissions(request)):
        raise PermissionDenied("This feature is disabled for your workspace role.")
