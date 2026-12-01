from django.db import transaction

from .models import HomeTask, HomeTaskScheduleRevision
from .serializers import TaskSerializer


def record_schedule_revision(task_id, actor, cause, reason="", cause_task=None, forecast_serializer=None):
    """Persist a task's first planned snapshot and append later plan/forecast changes."""
    with transaction.atomic():
        # `work_list` is nullable; on PostgreSQL, locking every selected join
        # would try to lock the nullable side of an outer join. Only the task
        # row is the serialization point for schedule revision writes.
        task = HomeTask.objects.select_for_update(of=("self",)).select_related("workspace", "work_list__space").get(pk=task_id)
        has_schedule_input = any((task.planned_start_date, task.planned_start_at, task.due_at)) or task.planned_duration_minutes is not None
        has_dependencies = task.predecessor_edges.exists() or task.blocked_by.exists()
        if not has_schedule_input and not has_dependencies:
            return None
        task_serializer = forecast_serializer or TaskSerializer()
        forecast_start = task_serializer.get_forecast_start_at(task)
        forecast_finish = task_serializer.get_forecast_end_at(task)
        if not has_schedule_input and forecast_start is None and forecast_finish is None:
            return None
        latest = task.schedule_revisions.order_by("-revision").first()
        if not task.schedule_revisions.filter(kind=HomeTaskScheduleRevision.Kind.BASELINE).exists():
            kind = HomeTaskScheduleRevision.Kind.BASELINE
            reason = reason or "Initial schedule baseline captured."
        else:
            plan_changed = latest is None or (
                latest.planned_start_date != task.planned_start_date
                or latest.planned_start_at != task.planned_start_at
                or latest.due_at != task.due_at
                or latest.planned_duration_minutes != task.planned_duration_minutes
                or latest.dependency_buffer_minutes != task.dependency_buffer_minutes
            )
            forecast_changed = latest is None or latest.forecast_start_at != forecast_start or latest.forecast_finish_at != forecast_finish
            if not plan_changed and not forecast_changed:
                return None
            kind = HomeTaskScheduleRevision.Kind.PLAN_CHANGE if plan_changed else HomeTaskScheduleRevision.Kind.FORECAST
            if not reason:
                reason = "Planned schedule fields changed." if plan_changed else "Forecast recalculated from dependency or calendar state."
        return HomeTaskScheduleRevision.objects.create(
            task=task,
            revision=(latest.revision + 1) if latest else 1,
            kind=kind,
            planned_start_date=task.planned_start_date,
            planned_start_at=task.planned_start_at,
            due_at=task.due_at,
            planned_duration_minutes=task.planned_duration_minutes,
            dependency_buffer_minutes=task.dependency_buffer_minutes,
            forecast_start_at=forecast_start,
            forecast_finish_at=forecast_finish,
            cause=cause,
            cause_task=cause_task,
            actor=actor,
            reason=reason[:500],
        )


def record_downstream_schedule_revisions(source_task, actor, reason, forecast_serializer=None):
    """Append changed forecasts through the source task's reachable successor chain."""
    with transaction.atomic():
        pending = [source_task]
        visited = {source_task.pk}
        serializer = forecast_serializer or TaskSerializer()
        while pending:
            predecessor = pending.pop(0)
            edges = predecessor.successor_edges.select_related("successor").filter(successor__archived_at__isnull=True)
            for edge in edges:
                successor = edge.successor
                if successor.pk in visited:
                    continue
                visited.add(successor.pk)
                record_schedule_revision(
                    successor.pk,
                    actor,
                    "DEPENDENCY_FORECAST_PROPAGATION",
                    reason,
                    cause_task=source_task,
                    forecast_serializer=serializer,
                )
                pending.append(successor)
