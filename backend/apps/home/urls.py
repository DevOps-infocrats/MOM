from rest_framework.routers import DefaultRouter
from django.urls import include, path

from .views import CommentViewSet, InboxViewSet, MeetingViewSet, PostViewSet, TaskFieldDefinitionViewSet, TaskStatusViewSet, TaskViewSet, overview

router = DefaultRouter()
router.register("tasks", TaskViewSet, basename="home-task")
router.register("task-fields", TaskFieldDefinitionViewSet, basename="home-task-field")
router.register("task-statuses", TaskStatusViewSet, basename="home-task-status")
router.register("inbox", InboxViewSet, basename="home-inbox")
router.register("posts", PostViewSet, basename="home-post")
router.register("meetings", MeetingViewSet, basename="home-meeting")
router.register("comments", CommentViewSet, basename="home-comment")

urlpatterns = [path("overview/", overview, name="home-overview"), path("", include(router.urls))]
