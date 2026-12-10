from django.urls import path
from apps.home.delivery_views import delivery_insights, delivery_event
from apps.home.watching import watchers, watcher_targets, watcher_grant, watching, watching_task, watching_checkpoint, watcher_task_options
from rest_framework.routers import DefaultRouter

from .views import WorkspaceViewSet

router = DefaultRouter()
router.register("", WorkspaceViewSet, basename="workspace")
urlpatterns = [
    path("<uuid:workspace_id>/delivery-insights/", delivery_insights, name="workspace-delivery-insights"),
    path("<uuid:workspace_id>/delivery-insights/<int:commitment_id>/events/", delivery_event, name="workspace-delivery-events"),
    path("<uuid:workspace_id>/watchers/", watchers, name="workspace-watchers"),
    path("<uuid:workspace_id>/watchers/task-options/", watcher_task_options, name="workspace-watcher-task-options"),
    path("<uuid:workspace_id>/watchers/targets/", watcher_targets, name="workspace-watcher-targets"),
    path("<uuid:workspace_id>/watchers/<uuid:grant_id>/", watcher_grant, name="workspace-watcher-grant"),
    path("<uuid:workspace_id>/watching/", watching, name="workspace-watching"),
    path("<uuid:workspace_id>/watching/<uuid:task_id>/", watching_task, name="workspace-watching-task"),
    path("<uuid:workspace_id>/watching/<uuid:task_id>/checkpoints/<uuid:item_id>/", watching_checkpoint, name="workspace-watching-checkpoint"),
] + router.urls
