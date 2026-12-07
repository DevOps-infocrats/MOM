import uuid

from django.db import models


class PlannerBlock(models.Model):
    class Kind(models.TextChoices):
        TASK = "TASK", "Task"
        FOCUS = "FOCUS", "Focus"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    membership = models.ForeignKey("workspaces.WorkspaceMembership", on_delete=models.CASCADE, related_name="planner_blocks")
    task = models.ForeignKey("home.HomeTask", null=True, blank=True, on_delete=models.SET_NULL, related_name="planner_blocks")
    kind = models.CharField(max_length=5, choices=Kind.choices)
    label = models.CharField(max_length=120, blank=True)
    starts_at = models.DateTimeField()
    ends_at = models.DateTimeField()
    version = models.PositiveIntegerField(default=1)
    request_key = models.UUIDField()
    request_fingerprint = models.CharField(max_length=64)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("starts_at", "id")
        constraints = [
            models.UniqueConstraint(fields=("membership", "request_key"), name="planner_member_request_uniq"),
            models.CheckConstraint(condition=models.Q(ends_at__gt=models.F("starts_at")), name="planner_block_positive_duration"),
            models.CheckConstraint(condition=models.Q(version__gte=1), name="planner_block_positive_version"),
            models.CheckConstraint(condition=(
                models.Q(kind="FOCUS", task__isnull=True) & ~models.Q(label="")
                | models.Q(kind="TASK", label="")
            ), name="planner_block_kind_shape"),
        ]
        indexes = [
            models.Index(fields=("membership", "starts_at"), condition=models.Q(cancelled_at__isnull=True), name="planner_active_member_start"),
            models.Index(fields=("membership", "ends_at"), name="planner_member_end"),
        ]
