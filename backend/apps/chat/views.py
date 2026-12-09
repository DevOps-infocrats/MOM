import hashlib
import json
import secrets
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import UploadedFile
from django.db import transaction
from django.http import FileResponse
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.home.models import HomeComment, HomeInboxItem, HomeTask
from apps.hierarchy.access import require_workspace_project_manage
from apps.workspaces.audit import record_audit
from apps.workspaces.context import active_membership_for, active_workspace_for
from apps.workspaces.models import Team, WorkspaceMembership

from .access import can_access_room, can_manage_chat, membership_for, require_message_delete_window, require_message_edit_window, require_message_owner, require_room_access, require_task_access, require_task_comment, task_visible
from .models import ChatAttachment, ChatMention, ChatMessage, ChatParticipant, ChatReadState, ChatReaction, ChatRoom, ChatSocketTicket, TaskChatMetadata
from .serializers import RoomCreateSerializer, serialize_room, serialize_room_message, serialize_task_message, validate_mentions
from .services import message_event, room_group, task_group, task_message_event


MAX_ATTACHMENT_SIZE = 25 * 1024 * 1024
ALLOWED_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".txt", ".csv", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx"}


def _files(request):
    files = request.FILES.getlist("files")
    if len(files) > 5:
        raise serializers.ValidationError({"files": "Attach up to 5 files per message."})
    for file in files:
        if file.size > MAX_ATTACHMENT_SIZE:
            raise serializers.ValidationError({"files": f"{file.name} exceeds the 25 MB per-file limit."})
        extension = file.name.lower().rsplit(".", 1)[-1] if "." in file.name else ""
        if f".{extension}" not in ALLOWED_EXTENSIONS:
            raise serializers.ValidationError({"files": f"{file.name} is not a supported attachment type."})
    return files


def _mention_ids(request):
    value = request.data.get("mentioned_user_ids", [])
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (TypeError, ValueError):
            value = [item for item in value.split(",") if item]
    if not isinstance(value, list):
        raise serializers.ValidationError({"mentioned_user_ids": "Send a list of member ids."})
    return [serializers.UUIDField().run_validation(item) for item in value]


def _store_attachments(*, files, user, message=None, task_comment=None):
    for file in files:
        ChatAttachment.objects.create(
            message=message, task_comment=task_comment, file=file,
            original_name=file.name[:255], content_type=getattr(file, "content_type", "application/octet-stream")[:120],
            size=file.size, uploaded_by=user,
        )


def _notify(user, title, summary):
    HomeInboxItem.objects.create(user=user, title=title[:240], summary=summary[:1000])


def _notify_mentions(user, targets, room=None, task=None, body=""):
    for target in targets:
        if target.id == user.id:
            continue
        location = room.name if room and room.name else (room.team.name if room and room.team_id else "a direct conversation") if room else task.title
        _notify(target, f"{user.full_name or user.email} mentioned you", f"{location}: {body[:180]}")


def _notify_new_message(user, targets, room):
    location = room.name or (room.team.name if room.team_id else "a direct conversation")
    for target in targets:
        _notify(target, f"New message from {user.full_name or user.email}", f"{location}: Open Chat to view the message.")


def _serialize_task_list(messages, user_id):
    return [serialize_task_message(message, user_id) for message in messages]


class RoomListCreateView(APIView):
    permission_classes = (IsAuthenticated,)

    def get(self, request):
        workspace = active_workspace_for(request)
        ChatRoom.objects.bulk_create(
            [ChatRoom(workspace=workspace, team=team, kind=ChatRoom.Kind.TEAM, name=team.name) for team in Team.objects.filter(workspace=workspace).exclude(pk__in=ChatRoom.objects.filter(workspace=workspace, team__isnull=False).values("team_id"))],
            ignore_conflicts=True,
        )
        rooms = ChatRoom.objects.filter(workspace=workspace, is_archived=False).select_related("team").prefetch_related("participants__user")
        kind = request.query_params.get("kind")
        if kind:
            rooms = rooms.filter(kind=kind.upper())
        data = [serialize_room(room, request.user) for room in rooms if can_access_room(request.user, room)]
        data.sort(key=lambda row: (not bool(row["unread_count"]), row["last_message"]["created_at"] if row["last_message"] else row["created_at"]), reverse=True)
        return Response(data)

    def post(self, request):
        workspace = active_workspace_for(request)
        serializer = RoomCreateSerializer(data=request.data, context={"request": request, "workspace": workspace, "can_manage": can_manage_chat(request.user, workspace)})
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        with transaction.atomic():
            if values["kind"] == ChatRoom.Kind.CHANNEL:
                if ChatRoom.objects.filter(workspace=workspace, kind=ChatRoom.Kind.CHANNEL, name__iexact=values["name"], is_archived=False).exists():
                    raise serializers.ValidationError({"name": "A channel with this name already exists."})
                room = ChatRoom.objects.create(workspace=workspace, kind=ChatRoom.Kind.CHANNEL, name=values["name"], created_by=request.user)
                record_audit(request, workspace, "chat.channel_created", "chat_room", room.id, {"name": room.name})
            else:
                kind = values["kind"]
                participant_ids = values["participant_ids"]
                if kind == ChatRoom.Kind.DIRECT:
                    for candidate in ChatRoom.objects.filter(workspace=workspace, kind=kind, is_archived=False).prefetch_related("participants"):
                        if {item.user_id for item in candidate.participants.all()} == participant_ids:
                            return Response(serialize_room(candidate, request.user), status=status.HTTP_200_OK)
                room = ChatRoom.objects.create(workspace=workspace, kind=kind, created_by=request.user)
                ChatParticipant.objects.bulk_create([ChatParticipant(room=room, user_id=user_id, added_by=request.user) for user_id in participant_ids])
            return Response(serialize_room(room, request.user), status=status.HTTP_201_CREATED)


class RoomDetailView(APIView):
    permission_classes = (IsAuthenticated,)

    def patch(self, request, room_id):
        workspace = active_workspace_for(request)
        room = ChatRoom.objects.filter(pk=room_id, workspace=workspace, is_archived=False).first()
        if not room:
            raise NotFound("Conversation not found.")
        if not can_manage_chat(request.user, workspace):
            raise PermissionDenied("You cannot manage workspace chat rooms.")
        if room.kind != ChatRoom.Kind.CHANNEL:
            raise serializers.ValidationError("Only workspace channels can be renamed or archived here.")
        name = request.data.get("name")
        if name is not None:
            name = str(name).strip()
            if not name or len(name) > 100:
                raise serializers.ValidationError({"name": "Enter a channel name up to 100 characters."})
            room.name = name
        if request.data.get("is_archived") is True:
            room.is_archived = True
        room.save()
        return Response(serialize_room(room, request.user))

    def post(self, request, room_id):
        workspace = active_workspace_for(request)
        room = ChatRoom.objects.filter(pk=room_id, workspace=workspace, kind=ChatRoom.Kind.GROUP, is_archived=False).first()
        if not room:
            raise NotFound("Group conversation not found.")
        require_room_access(request.user, room)
        ids = request.data.get("participant_ids", [])
        if not isinstance(ids, list) or not ids:
            raise serializers.ValidationError({"participant_ids": "Choose at least one workspace member."})
        active = set(WorkspaceMembership.objects.filter(workspace=workspace, state=WorkspaceMembership.State.ACTIVE, user_id__in=ids).values_list("user_id", flat=True))
        parsed = {serializers.UUIDField().run_validation(value) for value in ids}
        if parsed != active:
            raise serializers.ValidationError({"participant_ids": "Choose active members of this workspace."})
        ChatParticipant.objects.bulk_create([ChatParticipant(room=room, user_id=value, added_by=request.user) for value in parsed], ignore_conflicts=True)
        return Response(serialize_room(room, request.user))


class RoomMessagesView(APIView):
    permission_classes = (IsAuthenticated,)
    parser_classes = (JSONParser, FormParser, MultiPartParser)

    def get(self, request, room_id):
        workspace = active_workspace_for(request)
        room = ChatRoom.objects.filter(pk=room_id, workspace=workspace, is_archived=False).first()
        if not room:
            raise NotFound("Conversation not found.")
        require_room_access(request.user, room)
        messages = room.messages.select_related("author", "parent").prefetch_related("attachments", "mentions").order_by("-created_at", "-id")
        before = request.query_params.get("before")
        if before:
            messages = messages.filter(created_at__lt=serializers.DateTimeField().run_validation(before))
        limit = min(max(int(request.query_params.get("limit", 50)), 1), 100)
        rows = list(messages[:limit])
        rows.reverse()
        return Response({"results": [serialize_room_message(message, request.user.id) for message in rows], "has_more": messages.count() > limit})

    def post(self, request, room_id):
        workspace = active_workspace_for(request)
        room = ChatRoom.objects.filter(pk=room_id, workspace=workspace, is_archived=False).first()
        if not room:
            raise NotFound("Conversation not found.")
        require_room_access(request.user, room)
        body = str(request.data.get("body", "")).strip()
        parent_id = request.data.get("parent")
        client_id = request.data.get("client_id")
        files = _files(request)
        if not body and not files:
            raise serializers.ValidationError({"body": "Write a message or attach a file."})
        if len(body) > 10000:
            raise serializers.ValidationError({"body": "Messages are limited to 10,000 characters."})
        parent = None
        if parent_id:
            parent = room.messages.filter(pk=parent_id).first()
            if not parent:
                raise serializers.ValidationError({"parent": "Choose a message in this conversation."})
        mention_ids = validate_mentions(_mention_ids(request), room=room)
        if client_id:
            client_id = serializers.UUIDField().run_validation(client_id)
            prior = room.messages.filter(author=request.user, client_id=client_id).first()
            if prior:
                return Response(serialize_room_message(prior, request.user.id), status=status.HTTP_200_OK)
        with transaction.atomic():
            message = ChatMessage.objects.create(room=room, author=request.user, parent=parent, body=body, client_id=client_id)
            _store_attachments(files=files, user=request.user, message=message)
            ChatMention.objects.bulk_create([ChatMention(message=message, user_id=user_id) for user_id in mention_ids])
            message_event(message)
            targets = get_user_model().objects.filter(pk__in=mention_ids)
            _notify_mentions(request.user, targets, room=room, body=body)
            if room.kind in (ChatRoom.Kind.DIRECT, ChatRoom.Kind.GROUP):
                mention_set = set(mention_ids)
                recipients = get_user_model().objects.filter(chat_participations__room=room).exclude(pk=request.user.pk).distinct()
                _notify_new_message(request.user, recipients.exclude(pk__in=mention_set), room=room)
        return Response(serialize_room_message(message, request.user.id), status=status.HTTP_201_CREATED)


class RoomMentionCandidatesView(APIView):
    """Return only workspace members who can actually open this room."""
    permission_classes = (IsAuthenticated,)

    def get(self, request, room_id):
        workspace = active_workspace_for(request)
        room = ChatRoom.objects.filter(pk=room_id, workspace=workspace, is_archived=False).select_related("team").first()
        if not room:
            raise NotFound("Conversation not found.")
        require_room_access(request.user, room)
        memberships = WorkspaceMembership.objects.filter(
            workspace=workspace, state=WorkspaceMembership.State.ACTIVE
        ).select_related("user").order_by("user__full_name", "user__email")
        results = [
            {"user_id": str(item.user_id), "full_name": item.user.full_name or "", "email": item.user.email}
            for item in memberships if can_access_room(item.user, room)
        ]
        return Response({"results": results})


class MessageDetailView(APIView):
    permission_classes = (IsAuthenticated,)
    parser_classes = (JSONParser,)

    def patch(self, request, message_id):
        workspace = active_workspace_for(request)
        message = ChatMessage.objects.filter(pk=message_id, room__workspace=workspace, room__is_archived=False).select_related("room", "author").first()
        if not message:
            raise NotFound("Message not found.")
        require_room_access(request.user, message.room)
        require_message_owner(request.user, message.author, workspace)
        if message.deleted_at:
            raise serializers.ValidationError("Deleted messages cannot be edited.")
        require_message_edit_window(message.created_at)
        body = str(request.data.get("body", "")).strip()
        if not body or len(body) > 10000:
            raise serializers.ValidationError({"body": "Enter a message up to 10,000 characters."})
        message.body = body
        message.edited_at = timezone.now()
        message.save(update_fields=("body", "edited_at", "updated_at"))
        record_audit(request, workspace, "chat.message_edited", "chat_message", message.id, {"room_id": str(message.room_id)})
        message_event(message, "message.updated")
        return Response(serialize_room_message(message, request.user.id))

    def delete(self, request, message_id):
        workspace = active_workspace_for(request)
        message = ChatMessage.objects.filter(pk=message_id, room__workspace=workspace, room__is_archived=False).select_related("room", "author").first()
        if not message:
            raise NotFound("Message not found.")
        require_room_access(request.user, message.room)
        require_message_owner(request.user, message.author, workspace)
        if not message.deleted_at:
            require_message_delete_window(message.created_at)
            for attachment in message.attachments.all():
                attachment.file.delete(save=False)
            message.attachments.all().delete()
            message.body = ""
            message.deleted_at = timezone.now()
            message.save(update_fields=("body", "deleted_at", "updated_at"))
            record_audit(request, workspace, "chat.message_deleted", "chat_message", message.id, {"room_id": str(message.room_id)})
            message_event(message, "message.deleted")
        return Response(status=status.HTTP_204_NO_CONTENT)


class TaskMessagesView(APIView):
    permission_classes = (IsAuthenticated,)
    parser_classes = (JSONParser, FormParser, MultiPartParser)

    def get(self, request, task_id):
        workspace = active_workspace_for(request)
        task = HomeTask.objects.filter(pk=task_id, workspace=workspace).first()
        if not task:
            raise NotFound("Task conversation not found.")
        require_task_access(request.user, task)
        messages = HomeComment.objects.filter(task=task).select_related("author").prefetch_related("chat_attachments", "chat_mentions").order_by("-created_at", "-id")
        before = request.query_params.get("before")
        if before:
            messages = messages.filter(created_at__lt=serializers.DateTimeField().run_validation(before))
        limit = min(max(int(request.query_params.get("limit", 100)), 1), 200)
        rows = list(messages[:limit])
        rows.reverse()
        return Response({"results": _serialize_task_list(rows, request.user.id), "has_more": messages.count() > limit})

    def post(self, request, task_id):
        workspace = active_workspace_for(request)
        task = HomeTask.objects.filter(pk=task_id, workspace=workspace).first()
        if not task:
            raise NotFound("Task conversation not found.")
        require_task_comment(request.user, task)
        body = str(request.data.get("body", "")).strip()
        files = _files(request)
        if not body and not files:
            raise serializers.ValidationError({"body": "Write a message or attach a file."})
        if len(body) > 10000:
            raise serializers.ValidationError({"body": "Messages are limited to 10,000 characters."})
        parent_id = request.data.get("parent")
        parent = HomeComment.objects.filter(pk=parent_id, task=task).first() if parent_id else None
        if parent_id and not parent:
            raise serializers.ValidationError({"parent": "Choose a message in this task conversation."})
        mention_ids = validate_mentions(_mention_ids(request), task=task)
        with transaction.atomic():
            comment = HomeComment.objects.create(task=task, author=request.user, parent=parent, body=body)
            _store_attachments(files=files, user=request.user, task_comment=comment)
            ChatMention.objects.bulk_create([ChatMention(task_comment=comment, user_id=user_id) for user_id in mention_ids])
            record_audit(request, workspace, "comment.created", "comment", comment.id, {"task_id": str(task.id)})
            task_message_event(comment)
            _notify_mentions(request.user, get_user_model().objects.filter(pk__in=mention_ids), task=task, body=body)
        return Response(serialize_task_message(comment, request.user.id), status=status.HTTP_201_CREATED)


class TaskMentionCandidatesView(APIView):
    """Return only active members who can see the task conversation."""
    permission_classes = (IsAuthenticated,)

    def get(self, request, task_id):
        workspace = active_workspace_for(request)
        task = HomeTask.objects.filter(pk=task_id, workspace=workspace, archived_at__isnull=True).select_related("workspace").first()
        if not task:
            raise NotFound("Task conversation not found.")
        require_task_access(request.user, task)
        memberships = WorkspaceMembership.objects.filter(
            workspace=workspace, state=WorkspaceMembership.State.ACTIVE
        ).select_related("user").order_by("user__full_name", "user__email")
        results = [
            {"user_id": str(item.user_id), "full_name": item.user.full_name or "", "email": item.user.email}
            for item in memberships if task_visible(item.user, task)
        ]
        return Response({"results": results})


class TaskMessageDetailView(APIView):
    permission_classes = (IsAuthenticated,)
    parser_classes = (JSONParser,)

    def patch(self, request, message_id):
        workspace = active_workspace_for(request)
        comment = HomeComment.objects.filter(pk=message_id, task__workspace=workspace).select_related("task", "author").first()
        if not comment:
            raise NotFound("Task message not found.")
        require_task_comment(request.user, comment.task)
        require_message_owner(request.user, comment.author, workspace)
        meta = TaskChatMetadata.objects.filter(comment=comment).first()
        if meta and meta.deleted_at:
            raise serializers.ValidationError("Deleted messages cannot be edited.")
        require_message_edit_window(comment.created_at)
        body = str(request.data.get("body", "")).strip()
        if not body or len(body) > 10000:
            raise serializers.ValidationError({"body": "Enter a message up to 10,000 characters."})
        meta, _ = TaskChatMetadata.objects.get_or_create(comment=comment)
        meta.edited_at = timezone.now()
        meta.save(update_fields=("edited_at",))
        comment.body = body
        comment.save(update_fields=("body",))
        record_audit(request, workspace, "comment.updated", "comment", comment.id, {"task_id": str(comment.task_id)})
        task_message_event(comment, "message.updated")
        return Response(serialize_task_message(comment, request.user.id))

    def delete(self, request, message_id):
        workspace = active_workspace_for(request)
        comment = HomeComment.objects.filter(pk=message_id, task__workspace=workspace).select_related("task", "author").first()
        if not comment:
            raise NotFound("Task message not found.")
        require_task_comment(request.user, comment.task)
        require_message_owner(request.user, comment.author, workspace)
        meta = TaskChatMetadata.objects.filter(comment=comment).first()
        if not meta or not meta.deleted_at:
            require_message_delete_window(comment.created_at)
            meta, _ = TaskChatMetadata.objects.get_or_create(comment=comment)
            for attachment in comment.chat_attachments.all():
                attachment.file.delete(save=False)
            comment.chat_attachments.all().delete()
            comment.body = ""
            comment.save(update_fields=("body",))
            meta.deleted_at = timezone.now()
            meta.save(update_fields=("deleted_at",))
            record_audit(request, workspace, "comment.deleted", "comment", comment.id, {"task_id": str(comment.task_id)})
            task_message_event(comment, "message.deleted")
        return Response(status=status.HTTP_204_NO_CONTENT)


class ReadStateView(APIView):
    permission_classes = (IsAuthenticated,)

    def post(self, request, *, room_id=None, task_id=None):
        workspace = active_workspace_for(request)
        if room_id:
            room = ChatRoom.objects.filter(pk=room_id, workspace=workspace, is_archived=False).first()
            if not room:
                raise NotFound("Conversation not found.")
            require_room_access(request.user, room)
            ChatReadState.objects.update_or_create(user=request.user, room=room, defaults={"task": None, "last_read_at": timezone.now()})
            return Response({"read_at": timezone.now().isoformat()})
        task = HomeTask.objects.filter(pk=task_id, workspace=workspace).first()
        if not task:
            raise NotFound("Task conversation not found.")
        require_task_access(request.user, task)
        ChatReadState.objects.update_or_create(user=request.user, task=task, defaults={"room": None, "last_read_at": timezone.now()})
        return Response({"read_at": timezone.now().isoformat()})


class ReactionView(APIView):
    permission_classes = (IsAuthenticated,)

    def post(self, request, *, message_id=None, task_message_id=None):
        emoji = str(request.data.get("emoji", "")).strip()
        if emoji not in {"👍", "❤️", "🎉", "👀", "✅", "🙏", "😂"}:
            raise serializers.ValidationError({"emoji": "Choose a supported reaction."})
        if message_id:
            message = ChatMessage.objects.filter(pk=message_id, room__workspace=active_workspace_for(request), room__is_archived=False).select_related("room").first()
            if not message:
                raise NotFound("Message not found.")
            require_room_access(request.user, message.room)
            target = {"message": message, "task_comment": None}
        else:
            comment = HomeComment.objects.filter(pk=task_message_id, task__workspace=active_workspace_for(request)).select_related("task").first()
            if not comment:
                raise NotFound("Task message not found.")
            require_task_comment(request.user, comment.task)
            target = {"message": None, "task_comment": comment}
        reaction, created = ChatReaction.objects.get_or_create(**target, user=request.user, emoji=emoji)
        if not created:
            reaction.delete()
        if message_id:
            message_event(target["message"], "reactions.updated")
            return Response(serialize_room_message(target["message"], request.user.id))
        task_message_event(target["task_comment"], "reactions.updated")
        return Response(serialize_task_message(target["task_comment"], request.user.id))


class AttachmentDownloadView(APIView):
    permission_classes = (IsAuthenticated,)

    def get(self, request, attachment_id):
        attachment = ChatAttachment.objects.filter(pk=attachment_id).select_related("message__room", "task_comment__task").first()
        if not attachment:
            raise NotFound("Attachment not found.")
        if attachment.message_id:
            require_room_access(request.user, attachment.message.room)
            if attachment.message.deleted_at:
                raise NotFound("Attachment not found.")
        else:
            require_task_access(request.user, attachment.task_comment.task)
            if TaskChatMetadata.objects.filter(comment=attachment.task_comment, deleted_at__isnull=False).exists():
                raise NotFound("Attachment not found.")
        try:
            handle = attachment.file.open("rb")
        except (OSError, ValueError):
            raise NotFound("Attachment file is unavailable.")
        response = FileResponse(handle, as_attachment=True, filename=attachment.original_name, content_type=attachment.content_type)
        response["X-Content-Type-Options"] = "nosniff"
        return response


class SocketTicketView(APIView):
    permission_classes = (IsAuthenticated,)

    def post(self, request):
        workspace = active_workspace_for(request)
        active_membership_for(request, workspace)
        ChatSocketTicket.objects.filter(expires_at__lt=timezone.now() - timedelta(hours=1)).delete()
        raw = secrets.token_urlsafe(32)
        ChatSocketTicket.objects.create(token_hash=hashlib.sha256(raw.encode()).hexdigest(), user=request.user, workspace=workspace, expires_at=timezone.now() + timedelta(seconds=60))
        return Response({"ticket": raw, "expires_in": 60})


class SearchView(APIView):
    permission_classes = (IsAuthenticated,)

    def get(self, request):
        workspace = active_workspace_for(request)
        query = str(request.query_params.get("q", "")).strip()
        if len(query) < 2:
            return Response({"results": []})
        rooms = [room for room in ChatRoom.objects.filter(workspace=workspace, is_archived=False).select_related("team") if can_access_room(request.user, room)]
        room_ids = [room.id for room in rooms]
        messages = ChatMessage.objects.filter(room_id__in=room_ids, deleted_at__isnull=True, body__icontains=query).select_related("author", "room").order_by("-created_at")[:40]
        from apps.home.access import visible_task_filter
        task_ids = HomeTask.objects.filter(workspace=workspace, archived_at__isnull=True).filter(visible_task_filter(request, workspace)).values("id")
        comments = HomeComment.objects.filter(task_id__in=task_ids, body__icontains=query).select_related("task", "author").order_by("-created_at")[:40]
        result = [{"kind": "room", "room": serialize_room(message.room, request.user), "message": serialize_room_message(message, request.user.id)} for message in messages]
        result += [{"kind": "task", "task_id": str(comment.task_id), "task_title": comment.task.title, "message": serialize_task_message(comment, request.user.id)} for comment in comments]
        result.sort(key=lambda item: item["message"]["created_at"], reverse=True)
        return Response({"results": result[:50]})
