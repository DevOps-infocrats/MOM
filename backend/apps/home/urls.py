from rest_framework.routers import DefaultRouter
from django.urls import include, path, re_path
from .docs_library import docs_download, docs_library
from .global_search import global_search
from .task_blockers import blocker_recipients
from .account_connectors import account_callback, account_check, account_connect, account_disconnect, account_status

from .views import CommentViewSet, InboxViewSet, MeetingViewSet, MeetingAgendaItemViewSet, MeetingDecisionViewSet, MeetingActionItemViewSet, PostViewSet, TaskFieldDefinitionViewSet, TaskStatusViewSet, TaskViewSet, overview, overview_preferences, overview_all_tasks, overview_task_view_preferences, personal_assignments
from .microsoft_teams import teams_callback, teams_connect, teams_disconnect, teams_schedule_meeting, teams_status, teams_sync_calendar
from .zoom import zoom_callback, zoom_connect, zoom_disconnect, zoom_status, zoom_sync_meetings
from .google_calendar import google_calendar_callback, google_calendar_connect, google_calendar_disconnect, google_calendar_status, google_calendar_sync

router = DefaultRouter()
router.register("tasks", TaskViewSet, basename="home-task")
router.register("task-fields", TaskFieldDefinitionViewSet, basename="home-task-field")
router.register("task-statuses", TaskStatusViewSet, basename="home-task-status")
router.register("inbox", InboxViewSet, basename="home-inbox")
router.register("posts", PostViewSet, basename="home-post")
router.register("meetings", MeetingViewSet, basename="home-meeting")
router.register("meeting-agenda-items", MeetingAgendaItemViewSet, basename="home-meeting-agenda-item")
router.register("meeting-decisions", MeetingDecisionViewSet, basename="home-meeting-decision")
router.register("meeting-action-items", MeetingActionItemViewSet, basename="home-meeting-action-item")
router.register("comments", CommentViewSet, basename="home-comment")

urlpatterns = [
    path("blocker-recipients/", blocker_recipients, name="home-blocker-recipients"),
    path("search/", global_search, name="home-global-search"),
    path("docs/", docs_library, name="home-docs-library"),
    path("docs/<str:kind>/<str:file_id>/download/", docs_download, name="home-docs-download"),
    path("personal-assignments/", personal_assignments, name="home-personal-assignments"),
    path("overview/", overview, name="home-overview"),
    path("overview/preferences/", overview_preferences, name="home-overview-preferences"),
    path("overview/all-tasks/", overview_all_tasks, name="home-overview-all-tasks"),
    path("overview/task-view-preferences/", overview_task_view_preferences, name="home-overview-task-view-preferences"),
    path("teams/status/", teams_status, name="home-teams-status"),
    path("teams/connect/", teams_connect, name="home-teams-connect"),
    path("teams/callback/", teams_callback, name="home-teams-callback"),
    path("teams/disconnect/", teams_disconnect, name="home-teams-disconnect"),
    path("teams/sync-calendar/", teams_sync_calendar, name="home-teams-sync-calendar"),
    path("teams/schedule/", teams_schedule_meeting, name="home-teams-schedule"),
    path("zoom/status/", zoom_status, name="home-zoom-status"),
    path("zoom/connect/", zoom_connect, name="home-zoom-connect"),
    path("zoom/callback/", zoom_callback, name="home-zoom-callback"),
    path("zoom/disconnect/", zoom_disconnect, name="home-zoom-disconnect"),
    path("zoom/sync/", zoom_sync_meetings, name="home-zoom-sync"),
    re_path(r"^(?P<provider_name>gmail|github|figma|outlook-calendar|outlook-mail)/status/$", account_status, name="home-account-status"),
    re_path(r"^(?P<provider_name>gmail|github|figma|outlook-calendar|outlook-mail)/connect/$", account_connect, name="home-account-connect"),
    re_path(r"^(?P<provider_name>gmail|github|figma|outlook-calendar|outlook-mail)/callback/$", account_callback, name="home-account-callback"),
    re_path(r"^(?P<provider_name>gmail|github|figma|outlook-calendar|outlook-mail)/check/$", account_check, name="home-account-check"),
    re_path(r"^(?P<provider_name>gmail|github|figma|outlook-calendar|outlook-mail)/disconnect/$", account_disconnect, name="home-account-disconnect"),
    path("google/status/", google_calendar_status, name="home-google-calendar-status"),
    path("google/connect/", google_calendar_connect, name="home-google-calendar-connect"),
    path("google/callback/", google_calendar_callback, name="home-google-calendar-callback"),
    path("google/disconnect/", google_calendar_disconnect, name="home-google-calendar-disconnect"),
    path("google/sync/", google_calendar_sync, name="home-google-calendar-sync"),
    path("", include(router.urls)),
]
