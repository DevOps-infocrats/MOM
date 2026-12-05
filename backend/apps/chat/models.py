import uuid

from django.conf import settings
from django.db import models
from django.db.models import Q
from django.db.models.functions import Lower
from django.utils import timezone


class ChatRoom(models.Model):
    class Kind(models.TextChoices):
        CHANNEL = "CHANNEL", "Workspace channel"
        TEAM = "TEAM", "Team room"
        DIRECT = "DIRECT", "Direct message"
        GROUP = "GROUP", "Group message"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="chat_rooms")
    team = models.OneToOneField("workspaces.Team", null=True, blank=True, on_delete=models.CASCADE, related_name="chat_room")
    kind = models.CharField(max_length=10, choices=Kind.choices)
    name = models.CharField(max_length=100, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="created_chat_rooms")
    is_archived = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("kind", "name", "created_at")
        constraints = [
            models.UniqueConstraint(Lower("name"), "workspace", condition=Q(kind="CHANNEL") & ~Q(is_archived=True), name="chat_channel_name_ci_uniq"),
            models.CheckConstraint(condition=(~Q(kind="TEAM") | Q(team__isnull=False)), name="chat_team_room_has_team"),
        ]
        indexes = [models.Index(fields=("workspace", "kind", "is_archived"), name="chat_room_workspace_kind_idx")]


class ChatParticipant(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    room = models.ForeignKey(ChatRoom, on_delete=models.CASCADE, related_name="participants")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="chat_participations")
    added_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="added_chat_participants")
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("room", "user"), name="chat_participant_room_user_uniq")]
        indexes = [models.Index(fields=("user", "room"), name="chat_participant_user_room_idx")]


class ChatMessage(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    room = models.ForeignKey(ChatRoom, on_delete=models.CASCADE, related_name="messages")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="chat_messages")
    parent = models.ForeignKey("self", null=True, blank=True, on_delete=models.SET_NULL, related_name="replies")
    body = models.TextField(blank=True)
    client_id = models.UUIDField(null=True, blank=True)
    edited_at = models.DateTimeField(null=True, blank=True)
    deleted_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("created_at", "id")
        constraints = [models.UniqueConstraint(fields=("room", "author", "client_id"), condition=Q(client_id__isnull=False), name="chat_message_client_id_uniq")]
        indexes = [models.Index(fields=("room", "created_at"), name="chat_message_room_created_idx")]


class TaskChatMetadata(models.Model):
    comment = models.OneToOneField("home.HomeComment", on_delete=models.CASCADE, related_name="chat_metadata")
    edited_at = models.DateTimeField(null=True, blank=True)
    deleted_at = models.DateTimeField(null=True, blank=True)


class ChatAttachment(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    message = models.ForeignKey(ChatMessage, null=True, blank=True, on_delete=models.CASCADE, related_name="attachments")
    task_comment = models.ForeignKey("home.HomeComment", null=True, blank=True, on_delete=models.CASCADE, related_name="chat_attachments")
    file = models.FileField(upload_to="chat/%Y/%m/")
    original_name = models.CharField(max_length=255)
    content_type = models.CharField(max_length=120)
    size = models.PositiveBigIntegerField()
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="chat_attachments")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.CheckConstraint(condition=(Q(message__isnull=False, task_comment__isnull=True) | Q(message__isnull=True, task_comment__isnull=False)), name="chat_attachment_one_parent")]


class ChatReaction(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    message = models.ForeignKey(ChatMessage, null=True, blank=True, on_delete=models.CASCADE, related_name="reactions")
    task_comment = models.ForeignKey("home.HomeComment", null=True, blank=True, on_delete=models.CASCADE, related_name="chat_reactions")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="chat_reactions")
    emoji = models.CharField(max_length=24)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=(Q(message__isnull=False, task_comment__isnull=True) | Q(message__isnull=True, task_comment__isnull=False)), name="chat_reaction_one_parent"),
            models.UniqueConstraint(fields=("message", "user", "emoji"), condition=Q(message__isnull=False), name="chat_reaction_message_unique"),
            models.UniqueConstraint(fields=("task_comment", "user", "emoji"), condition=Q(task_comment__isnull=False), name="chat_reaction_comment_unique"),
        ]


class ChatMention(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    message = models.ForeignKey(ChatMessage, null=True, blank=True, on_delete=models.CASCADE, related_name="mentions")
    task_comment = models.ForeignKey("home.HomeComment", null=True, blank=True, on_delete=models.CASCADE, related_name="chat_mentions")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="chat_mentions")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=(Q(message__isnull=False, task_comment__isnull=True) | Q(message__isnull=True, task_comment__isnull=False)), name="chat_mention_one_parent"),
            models.UniqueConstraint(fields=("message", "user"), condition=Q(message__isnull=False), name="chat_mention_message_unique"),
            models.UniqueConstraint(fields=("task_comment", "user"), condition=Q(task_comment__isnull=False), name="chat_mention_comment_unique"),
        ]


class ChatReadState(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="chat_read_states")
    room = models.ForeignKey(ChatRoom, null=True, blank=True, on_delete=models.CASCADE, related_name="read_states")
    task = models.ForeignKey("home.HomeTask", null=True, blank=True, on_delete=models.CASCADE, related_name="chat_read_states")
    last_read_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=(Q(room__isnull=False, task__isnull=True) | Q(room__isnull=True, task__isnull=False)), name="chat_read_state_one_parent"),
            models.UniqueConstraint(fields=("user", "room"), condition=Q(room__isnull=False), name="chat_read_room_user_uniq"),
            models.UniqueConstraint(fields=("user", "task"), condition=Q(task__isnull=False), name="chat_read_task_user_uniq"),
        ]


class ChatSocketTicket(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    token_hash = models.CharField(max_length=64, unique=True)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="chat_socket_tickets")
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="chat_socket_tickets")
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
