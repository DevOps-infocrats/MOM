from django.contrib import admin
from django.urls import include, path
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from apps.workspaces.api_center import api_reference, api_keys, api_key_action, integration_workspace, integration_tasks


@api_view(["GET"])
@permission_classes([AllowAny])
def health(_request):
    return Response({"status": "ok", "service": "portal-api"})


urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/v1/health/", health, name="health"),
    path("api/v1/api-docs/", api_reference, name="api-reference"),
    path("api/v1/api-docs/keys/", api_keys, name="api-keys"),
    path("api/v1/api-docs/keys/<int:key_id>/<str:operation>/", api_key_action, name="api-key-action"),
    path("api/v1/integrations/workspace/", integration_workspace, name="integration-workspace"),
    path("api/v1/integrations/tasks/", integration_tasks, name="integration-tasks"),
    path("api/v1/integrations/tasks/<uuid:task_id>/", integration_tasks, name="integration-task"),
    path("api/v1/auth/", include("apps.authentication.urls")),
    path("api/v1/workspaces/", include("apps.workspaces.urls")),
    path("api/v1/hierarchy/", include("apps.hierarchy.urls")),
    path("api/v1/home/", include("apps.home.urls")),
    path("api/v1/task-push/", include("apps.task_push.urls")),
    path("api/v1/portal-settings/", include("apps.portal_settings.urls")),
    path("api/v1/project-planning/", include("apps.project_planning.urls")),
    path("api/v1/planner/", include("apps.planner.urls")),
    path("api/v1/chat/", include("apps.chat.urls")),
]
