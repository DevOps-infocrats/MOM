from types import SimpleNamespace

from django.db.models import Q

from apps.workspaces.models import WorkspaceMembership

from .access import visible_task_filter
from .models import HomeInboxItem, HomeTask


def notify_task_created(task, actor):
    """One private Primary entry per involved member; never broadcast to the workspace."""
    assignee_ids = set(task.assignees.values_list("pk", flat=True))
    reviewer_ids = set(task.reviewers.values_list("pk", flat=True))
    accountable = task.accountable_membership
    recipient_ids = assignee_ids | reviewer_ids | {actor.pk}
    if accountable:
        recipient_ids.add(accountable.user_id)
    members = WorkspaceMembership.objects.filter(
        workspace=task.workspace, state=WorkspaceMembership.State.ACTIVE,
        user_id__in=recipient_ids, access_scope="",
    ).select_related("user")
    entries = []
    for member in members:
        guard = visible_task_filter(SimpleNamespace(user=member.user), workspace=task.workspace)
        if not HomeTask.objects.filter(guard, pk=task.pk, archived_at__isnull=True).exists():
            continue
        title = (
            "Task created" if member.user_id == actor.pk else
            "A task was assigned to you" if member.user_id in assignee_ids else
            "You are accountable for a new task" if accountable and accountable.user_id == member.user_id else
            "A new task needs your review"
        )
        entries.append(HomeInboxItem(
            user_id=member.user_id, workspace=task.workspace, task=task,
            kind=HomeInboxItem.Kind.TASK_CREATED, title=title, summary=task.title,
        ))
    created = HomeInboxItem.objects.bulk_create(entries)
    if created:
        from apps.task_push.service import enqueue_task_push
        for entry in created:
            enqueue_task_push(entry)


def keep_visible_task_notifications(queryset, request, workspace, *, task_only=False):
    task_rows = Q(kind__in=(HomeInboxItem.Kind.TASK_CREATED, HomeInboxItem.Kind.TASK_BLOCKER))
    visible_ids = HomeTask.objects.filter(
        visible_task_filter(request, workspace=workspace), workspace=workspace, archived_at__isnull=True,
    ).values("pk")
    visible_entries = task_rows & Q(task_id__in=visible_ids)
    return queryset.filter(visible_entries if task_only else ~task_rows | visible_entries)
