from django.utils import timezone

from apps.workspaces.models import WorkspaceMembership
from .delivery_models import DeliveryCommitment
from .delivery_scoring import snapshot_calendar
from .models import HomeTask


def track_planned_assignment(task, actor):
    """Snapshot a new, individually accountable task while it still has time left."""
    if (task.task_type not in (HomeTask.TaskType.TASK, HomeTask.TaskType.MILESTONE)
            or not task.due_at or not task.planned_duration_minutes or task.due_at <= timezone.now()
            or task.completed_at or task.archived_at):
        return
    ids = list(task.assignees.order_by("pk").values_list("pk", flat=True)[:2])
    if len(ids) != 1 or task.agent_assignments.exists():
        return
    member = WorkspaceMembership.objects.filter(
        workspace=task.workspace, user_id=ids[0], state=WorkspaceMembership.State.ACTIVE, access_scope="",
    ).first()
    if not member or task.delivery_commitments.filter(role=DeliveryCommitment.Role.ASSIGNEE).exists():
        # Don't silently erase a prior assignment, even if excluded or reassigned.
        return
    DeliveryCommitment.objects.get_or_create(
        task=task, member=member, role=DeliveryCommitment.Role.ASSIGNEE, voided_at=None,
        defaults={
            "label": "Task delivery", "original_due_at": getattr(task, "planned_due_at", None) or task.due_at,
            "planned_minutes": task.planned_duration_minutes, "calendar": snapshot_calendar(task.workspace),
            "created_by": actor,
        },
    )
