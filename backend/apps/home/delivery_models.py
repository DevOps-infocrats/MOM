from django.conf import settings
from django.db import models


class DeliveryCommitment(models.Model):
    class Role(models.TextChoices):
        ASSIGNEE = "ASSIGNEE", "Assignee"
        ACCOUNTABLE = "ACCOUNTABLE", "Accountable"
        REVIEWER = "REVIEWER", "Reviewer"

    task = models.ForeignKey("HomeTask", on_delete=models.CASCADE, related_name="delivery_commitments")
    member = models.ForeignKey("workspaces.WorkspaceMembership", on_delete=models.CASCADE)
    role = models.CharField(max_length=12, choices=Role.choices)
    label = models.CharField(max_length=160)
    original_due_at = models.DateTimeField()
    planned_minutes = models.PositiveIntegerField()
    calendar = models.JSONField()
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    prep_started_at = models.DateTimeField(null=True, blank=True)
    handed_off_at = models.DateTimeField(null=True, blank=True)
    voided_at = models.DateTimeField(null=True, blank=True)
    voided_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    void_reason = models.CharField(max_length=400, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("task", "member", "role"), condition=models.Q(voided_at__isnull=True), name="delivery_current_commitment_uniq"),
            models.CheckConstraint(condition=models.Q(planned_minutes__gt=0), name="delivery_planned_minutes_positive"),
        ]


class DeliveryWait(models.Model):
    class Decision(models.TextChoices):
        PENDING = "PENDING", "Needs review"
        APPROVED = "APPROVED", "Excused delay"
        REJECTED = "REJECTED", "Not excused"

    commitment = models.ForeignKey(DeliveryCommitment, on_delete=models.CASCADE, related_name="waits")
    predecessor = models.ForeignKey("HomeTask", null=True, on_delete=models.SET_NULL, related_name="+")
    started_at = models.DateTimeField()
    ended_at = models.DateTimeField(null=True, blank=True)
    release_condition = models.CharField(max_length=10)
    buffer_minutes = models.PositiveIntegerField(default=0)
    decision = models.CharField(max_length=10, choices=Decision.choices, default=Decision.PENDING)
    decision_reason = models.CharField(max_length=400, blank=True)
    decided_at = models.DateTimeField(null=True, blank=True)
    decided_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("commitment", "predecessor"), condition=models.Q(decision="PENDING"), name="delivery_one_pending_wait_per_dependency"),
        ]
