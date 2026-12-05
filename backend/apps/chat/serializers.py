from django.contrib.auth import get_user_model
from django.db.models import Count
from rest_framework import serializers

from apps.home.models import HomeComment
from apps.workspaces.models import WorkspaceMembership

from .models import ChatAttachment, ChatMention, ChatMessage, ChatParticipant, ChatReaction, ChatReadState, ChatRoom, TaskChatMetadata


def _attachment_data(attachments):
    return [{"id": str(item.id), "name": item.original_name, "content_type": item.content_type, "size": item.size, "download_url": f"/api/v1/chat/attachments/{item.id}/download/"} for item in attachments]


def _reactions(parent_field, parent_id, user_id):
    rows = ChatReaction.objects.filter(**{parent_field: parent_id}).values("emoji").annotate(count=Count("id"))
    mine = set(ChatReaction.objects.filter(**{parent_field: parent_id}, user_id=user_id).values_list("emoji", flat=True))
    return [{"emoji": row["emoji"], "count": row["count"], "mine": row["emoji"] in mine} for row in rows]


def serialize_room_message(message, user_id=None):
    metadata = {
        "id": str(message.id), "room": str(message.room_id), "author": str(message.author_id),
        "author_name": message.author.full_name or message.author.email, "body": "Message deleted" if message.deleted_at else message.body,
        "parent": str(message.parent_id) if message.parent_id else None, "reply_count": message.replies.count(),
        "edited_at": message.edited_at.isoformat() if message.edited_at else None,
        "deleted_at": message.deleted_at.isoformat() if message.deleted_at else None,
        "mentioned_user_ids": list(message.mentions.values_list("user_id", flat=True)),
        "attachments": _attachment_data(message.attachments.all()), "reactions": _reactions("message_id", message.id, user_id),
        "created_at": message.created_at.isoformat(),
    }
    metadata["mentioned_user_ids"] = [str(value) for value in metadata["mentioned_user_ids"]]
    return metadata


def serialize_task_message(comment, user_id=None):
    metadata = TaskChatMetadata.objects.filter(comment=comment).first()
    deleted_at = metadata.deleted_at if metadata else None
    edited_at = metadata.edited_at if metadata else None
    mentioned = list(comment.chat_mentions.values_list("user_id", flat=True))
    return {
        "id": str(comment.id), "task": str(comment.task_id), "author": str(comment.author_id),
        "author_name": comment.author.full_name or comment.author.email,
        "body": "Message deleted" if deleted_at else comment.body,
        "parent": str(comment.parent_id) if comment.parent_id else None, "reply_count": comment.replies.count(),
        "edited_at": edited_at.isoformat() if edited_at else None, "deleted_at": deleted_at.isoformat() if deleted_at else None,
        "mentioned_user_ids": [str(value) for value in mentioned],
        "attachments": _attachment_data(comment.chat_attachments.all()), "reactions": _reactions("task_comment_id", comment.id, user_id),
        "created_at": comment.created_at.isoformat(),
    }


def _room_name(room, current_user_id):
    if room.kind == ChatRoom.Kind.TEAM and room.team_id:
        return room.team.name
    if room.kind == ChatRoom.Kind.CHANNEL:
        return room.name
    names = list(ChatParticipant.objects.filter(room=room).exclude(user_id=current_user_id).select_related("user").values_list("user__full_name", "user__email"))
    return ", ".join((name or email).strip() for name, email in names) or "New conversation"


def serialize_room(room, user):
    read_state = ChatReadState.objects.filter(room=room, user=user).first()
    messages = room.messages.exclude(author=user)
    if read_state:
        messages = messages.filter(created_at__gt=read_state.last_read_at)
    unread = messages.count()
    last = room.messages.select_related("author").order_by("-created_at").first()
    last_message = serialize_room_message(last, user.id) if last else None
    return {
        "id": str(room.id), "workspace": str(room.workspace_id), "kind": room.kind,
        "name": _room_name(room, user.id), "team_id": str(room.team_id) if room.team_id else None,
        "participant_ids": [str(value) for value in room.participants.values_list("user_id", flat=True)],
        "participant_count": room.participants.count(), "unread_count": unread,
        "last_message": last_message, "created_at": room.created_at.isoformat(),
    }


class RoomCreateSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=(ChatRoom.Kind.CHANNEL, ChatRoom.Kind.DIRECT, ChatRoom.Kind.GROUP))
    name = serializers.CharField(max_length=100, required=False, allow_blank=True)
    participant_ids = serializers.ListField(child=serializers.UUIDField(), required=False, allow_empty=True)

    def validate(self, attrs):
        workspace = self.context["workspace"]
        actor = self.context["request"].user
        kind = attrs["kind"]
        if kind == ChatRoom.Kind.CHANNEL:
            attrs["name"] = attrs.get("name", "").strip()
            if not attrs["name"]:
                raise serializers.ValidationError({"name": "Enter a channel name."})
            if not self.context.get("can_manage"):
                raise serializers.ValidationError("You cannot create workspace channels.")
            return attrs
        ids = set(attrs.get("participant_ids", [])) | {actor.id}
        active_ids = set(WorkspaceMembership.objects.filter(workspace=workspace, state=WorkspaceMembership.State.ACTIVE, user_id__in=ids).values_list("user_id", flat=True))
        if active_ids != ids:
            raise serializers.ValidationError({"participant_ids": "Choose active members of this workspace."})
        if kind == ChatRoom.Kind.DIRECT and len(ids) != 2:
            raise serializers.ValidationError({"participant_ids": "A direct message must have exactly two people."})
        if kind == ChatRoom.Kind.GROUP and len(ids) < 3:
            raise serializers.ValidationError({"participant_ids": "A group conversation needs at least two other participants."})
        attrs["participant_ids"] = ids
        return attrs


def validate_mentions(user_ids, room=None, task=None):
    ids = set(user_ids or [])
    if not ids:
        return []
    workspace = room.workspace if room else task.workspace
    active_ids = set(WorkspaceMembership.objects.filter(workspace=workspace, state=WorkspaceMembership.State.ACTIVE, user_id__in=ids).values_list("user_id", flat=True))
    if active_ids != ids:
        raise serializers.ValidationError({"mentioned_user_ids": "Mentions must target active workspace members."})
    if room:
        from .access import can_access_room
        room_members = {user_id for user_id in ids if can_access_room(get_user_model().objects.get(pk=user_id), room)}
        if room_members != ids:
            raise serializers.ValidationError({"mentioned_user_ids": "Mentioned members must have access to this conversation."})
    else:
        # A task mention may only target people who can open that task.
        from .access import task_visible
        users = get_user_model().objects.filter(pk__in=ids)
        visible = {user.id for user in users if task_visible(user, task)}
        if visible != ids:
            raise serializers.ValidationError({"mentioned_user_ids": "Mentioned members must have access to this task."})
    return list(ids)
