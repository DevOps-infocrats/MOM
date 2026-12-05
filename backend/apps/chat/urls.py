from django.urls import path

from .views import AttachmentDownloadView, MessageDetailView, ReadStateView, ReactionView, RoomDetailView, RoomListCreateView, RoomMessagesView, RoomMentionCandidatesView, SearchView, SocketTicketView, TaskMessageDetailView, TaskMessagesView, TaskMentionCandidatesView

urlpatterns = [
    path("rooms/", RoomListCreateView.as_view(), name="chat-rooms"),
    path("rooms/<uuid:room_id>/", RoomDetailView.as_view(), name="chat-room-detail"),
    path("rooms/<uuid:room_id>/messages/", RoomMessagesView.as_view(), name="chat-room-messages"),
    path("rooms/<uuid:room_id>/mention-candidates/", RoomMentionCandidatesView.as_view(), name="chat-room-mention-candidates"),
    path("rooms/<uuid:room_id>/read/", ReadStateView.as_view(), name="chat-room-read"),
    path("messages/<uuid:message_id>/", MessageDetailView.as_view(), name="chat-message-detail"),
    path("messages/<uuid:message_id>/reaction/", ReactionView.as_view(), name="chat-message-reaction"),
    path("tasks/<uuid:task_id>/messages/", TaskMessagesView.as_view(), name="chat-task-messages"),
    path("tasks/<uuid:task_id>/mention-candidates/", TaskMentionCandidatesView.as_view(), name="chat-task-mention-candidates"),
    path("tasks/<uuid:task_id>/read/", ReadStateView.as_view(), name="chat-task-read"),
    path("tasks/messages/<uuid:message_id>/", TaskMessageDetailView.as_view(), name="chat-task-message-detail"),
    path("tasks/messages/<uuid:task_message_id>/reaction/", ReactionView.as_view(), name="chat-task-message-reaction"),
    path("attachments/<uuid:attachment_id>/download/", AttachmentDownloadView.as_view(), name="chat-attachment-download"),
    path("socket-ticket/", SocketTicketView.as_view(), name="chat-socket-ticket"),
    path("search/", SearchView.as_view(), name="chat-search"),
]
