import asyncio
import hashlib
import time
from datetime import timedelta

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.db import transaction
from django.utils import timezone

from apps.home.models import HomeTask
from apps.workspaces.models import WorkspaceMembership, WorkspaceRole

from .access import can_access_room, task_visible
from .models import ChatRoom, ChatSocketTicket
from .services import room_group, task_group


@database_sync_to_async
def consume_ticket(raw):
    if not raw or len(raw) > 256:
        return None
    token_hash = hashlib.sha256(raw.encode()).hexdigest()
    with transaction.atomic():
        ticket = ChatSocketTicket.objects.select_for_update().select_related("user", "workspace").filter(token_hash=token_hash).first()
        if not ticket or ticket.used_at or ticket.expires_at <= timezone.now():
            return None
        membership = WorkspaceMembership.objects.select_related("custom_role").filter(
            user=ticket.user, workspace=ticket.workspace, state=WorkspaceMembership.State.ACTIVE).first()
        if not membership or membership.access_scope or membership.work_role == WorkspaceRole.Preset.DEVELOPER or not membership.has_permission("use_chat"):
            ticket.used_at = timezone.now()
            ticket.save(update_fields=("used_at",))
            return None
        ticket.used_at = timezone.now()
        ticket.save(update_fields=("used_at",))
        return {"user_id": ticket.user_id, "workspace_id": ticket.workspace_id, "name": ticket.user.full_name or ticket.user.email}


@database_sync_to_async
def chat_enabled(user_id, workspace_id):
    membership = WorkspaceMembership.objects.select_related("custom_role").filter(
        user_id=user_id, workspace_id=workspace_id, state=WorkspaceMembership.State.ACTIVE).first()
    return bool(membership and not membership.access_scope and membership.work_role != WorkspaceRole.Preset.DEVELOPER and membership.has_permission("use_chat"))


@database_sync_to_async
def authorize_subscription(user_id, workspace_id, kind, resource_id):
    if kind == "room":
        room = ChatRoom.objects.filter(pk=resource_id, workspace_id=workspace_id, is_archived=False).select_related("team").first()
        return room_group(room.id) if room and can_access_room_id(user_id, room) else None
    if kind == "task":
        task = HomeTask.objects.filter(pk=resource_id, workspace_id=workspace_id, archived_at__isnull=True).select_related("workspace").first()
        if task and task_visible_user_id(user_id, task):
            return task_group(task.id)
    return None


def can_access_room_id(user_id, room):
    from django.contrib.auth import get_user_model
    user = get_user_model().objects.filter(pk=user_id).first()
    return bool(user and can_access_room(user, room))


def task_visible_user_id(user_id, task):
    from django.contrib.auth import get_user_model
    user = get_user_model().objects.filter(pk=user_id).first()
    return bool(user and task_visible(user, task))


class ChatConsumer(AsyncJsonWebsocketConsumer):
    async def connect(self):
        self.user_id = None
        self.workspace_id = None
        self.display_name = "Workspace member"
        self.groups_joined = set()
        self.last_typing_at = 0.0
        await self.accept()
        self.auth_timeout_task = asyncio.create_task(self._close_if_unauthenticated())

    async def _close_if_unauthenticated(self):
        await asyncio.sleep(5)
        if not self.user_id:
            await self.close(code=4401)

    async def receive_json(self, content, **kwargs):
        action = content.get("type") if isinstance(content, dict) else None
        if not self.user_id:
            if action != "auth":
                await self.close(code=4401)
                return
            identity = await consume_ticket(content.get("ticket", ""))
            if not identity:
                await self.close(code=4401)
                return
            self.user_id = identity["user_id"]
            self.workspace_id = identity["workspace_id"]
            self.display_name = identity["name"]
            self.auth_timeout_task.cancel()
            await self.send_json({"type": "authenticated"})
            return

        if not await chat_enabled(self.user_id, self.workspace_id):
            await self.close(code=4403)
            return

        if action == "subscribe":
            kind = content.get("kind")
            resource_id = content.get("id")
            if kind not in ("room", "task") or not resource_id:
                await self.send_json({"type": "error", "detail": "Choose a valid chat conversation."})
                return
            group = await authorize_subscription(self.user_id, self.workspace_id, kind, resource_id)
            if not group:
                await self.send_json({"type": "error", "detail": "You do not have access to this conversation."})
                return
            if group not in self.groups_joined:
                await self.channel_layer.group_add(group, self.channel_name)
                self.groups_joined.add(group)
                await self.channel_layer.group_send(group, {"type": "chat.event", "group": group, "payload": {"type": "presence", "user_id": str(self.user_id), "name": self.display_name, "online": True}})
            await self.send_json({"type": "subscribed", "kind": kind, "id": str(resource_id)})
            return

        if action == "unsubscribe":
            kind = content.get("kind")
            resource_id = content.get("id")
            group = room_group(resource_id) if kind == "room" else task_group(resource_id) if kind == "task" else None
            if group and group in self.groups_joined:
                await self.channel_layer.group_discard(group, self.channel_name)
                self.groups_joined.discard(group)
            return

        if action == "typing":
            now = time.monotonic()
            if now - self.last_typing_at < 0.8:
                return
            self.last_typing_at = now
            kind, resource_id = content.get("kind"), content.get("id")
            group = room_group(resource_id) if kind == "room" else task_group(resource_id) if kind == "task" else None
            if group and group in self.groups_joined and await authorize_subscription(self.user_id, self.workspace_id, kind, resource_id):
                await self.channel_layer.group_send(group, {"type": "chat.event", "group": group, "payload": {"type": "typing", "user_id": str(self.user_id), "name": self.display_name}})
            return

        await self.send_json({"type": "error", "detail": "Unsupported chat event."})

    async def chat_event(self, event):
        if not self.user_id or not await chat_enabled(self.user_id, self.workspace_id):
            await self.close(code=4403)
            return
        group = event.get("group", "")
        if group.startswith("chat_task_"):
            # Assignment can change while a socket is already subscribed.
            task_id = group.removeprefix("chat_task_")
            if not await authorize_subscription(self.user_id, self.workspace_id, "task", task_id):
                await self.channel_layer.group_discard(group, self.channel_name)
                self.groups_joined.discard(group)
                return
        payload = event.get("payload", {})
        if payload.get("user_id") == str(self.user_id) and payload.get("type") in ("typing", "presence"):
            return
        await self.send_json(payload)

    async def disconnect(self, close_code):
        task = getattr(self, "auth_timeout_task", None)
        if task:
            task.cancel()
        for group in list(getattr(self, "groups_joined", set())):
            try:
                await self.channel_layer.group_send(group, {"type": "chat.event", "group": group, "payload": {"type": "presence", "user_id": str(self.user_id), "name": self.display_name, "online": False}})
                await self.channel_layer.group_discard(group, self.channel_name)
            except Exception:
                pass
