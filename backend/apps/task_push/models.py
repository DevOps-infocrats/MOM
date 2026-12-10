import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone


class TaskPushDevice(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    endpoint = models.URLField(max_length=2048)
    endpoint_hash = models.CharField(max_length=64, unique=True, editable=False)
    p256dh = models.CharField(max_length=96)
    auth = models.CharField(max_length=40)
    expires_at = models.DateTimeField()


class TaskPushDelivery(models.Model):
    device = models.ForeignKey(TaskPushDevice, on_delete=models.CASCADE)
    inbox_item = models.ForeignKey("home.HomeInboxItem", on_delete=models.CASCADE)
    next_attempt_at = models.DateTimeField(default=timezone.now, db_index=True)
    attempts = models.PositiveSmallIntegerField(default=0)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("device", "inbox_item"), name="task_push_once_per_device"),
        ]
