import logging

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db import transaction

from .models import ChatMessage

logger = logging.getLogger(__name__)


def room_group(room_id):
    return f"chat_room_{str(room_id).replace('-', '')}"


def task_group(task_id):
    return f"chat_task_{str(task_id).replace('-', '')}"


def broadcast(group, payload):
    layer = get_channel_layer()
    if layer is None:
        return

    def send():
        try:
            async_to_sync(layer.group_send)(group, {"type": "chat.event", "group": group, "payload": payload})
        except Exception:
            logger.exception("Chat realtime broadcast failed for group %s", group)

    transaction.on_commit(send)


def message_event(message: ChatMessage, event_type="message"):
    from .serializers import serialize_room_message
    broadcast(room_group(message.room_id), {"type": event_type, "room_id": str(message.room_id), "message": serialize_room_message(message)})


def task_message_event(comment, event_type="message"):
    from .serializers import serialize_task_message
    broadcast(task_group(comment.task_id), {"type": event_type, "task_id": str(comment.task_id), "message": serialize_task_message(comment)})
