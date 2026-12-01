from django.db.models import Count, Q
from django.db import transaction
from django.contrib.auth import get_user_model
from datetime import date, datetime, time, timedelta
import math
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.workspaces.context import active_membership_for, active_workspace_for
from apps.workspaces.audit import record_audit
from apps.workspaces.models import Team, TeamMembership, TeamAgentMembership, WorkspaceAgent, WorkspaceMembership
from apps.hierarchy.models import TaskListMembership, WorkList
from apps.hierarchy.access import can_access_scope
from apps.hierarchy.statuses import is_completed
from .access import require_task_edit, visible_task_filter
from .models import HomeComment, HomeInboxItem, HomeMeeting, HomePost, HomeTask, HomeTaskStatus, HomeTaskCheckpoint, HomeTaskWorkItem, HomeTaskTimeEntry, HomeTaskTimer, HomeTaskFieldDefinition, HomeTaskFieldValue, HomeTaskProgressUpdate, HomeTaskReviewCycle, HomeTaskReviewDecision, HomeTaskDependency, HomeTaskDeploymentAttempt
from .serializers import CommentReadSerializer, CommentSerializer, InboxSerializer, InboxStateSerializer, MeetingSerializer, PostSerializer, TaskSerializer, TaskStatusSerializer, TaskCheckpointSerializer, TaskWorkItemSerializer, TaskWorkPlanGenerateSerializer, TaskTimeEntrySerializer, TaskTimerSerializer, TaskTimerStartSerializer, TaskFieldDefinitionSerializer, TaskProgressUpdateSerializer, TaskReviewCycleSerializer, TaskReviewDecisionInputSerializer, TaskDeploymentAttemptInputSerializer, TaskDeploymentAttemptSerializer, TaskScheduleRevisionSerializer, require_task_progress_ready
from .schedule_history import record_downstream_schedule_revisions, record_schedule_revision
from .statuses import task_status_options
from .scheduling import add_working_minutes, workday_start_on_or_after

class OwnedViewSet(viewsets.ModelViewSet):
    permission_classes = (IsAuthenticated,)


class TaskViewSet(OwnedViewSet):
    serializer_class = TaskSerializer

    @staticmethod
    def _assignment_snapshot(task):
        return {
            "team_id": str(task.team_id) if task.team_id else None,
            "team_name": task.team.name if task.team_id else None,
            "assignees": [{"user_id": str(row.user_id), "name": row.user.full_name or row.user.email,
                           "allocation_percent": row.allocation_percent}
                          for row in task.assignee_allocations.select_related("user").order_by("user_id")],
            "reviewer_ids": [{"user_id": str(user.id), "name": user.full_name or user.email}
                             for user in task.reviewers.order_by("id")],
            "agents": [{"agent_id": str(row.agent_id), "name": row.agent.name,
                        "allocation_percent": row.allocation_percent}
                       for row in task.agent_assignments.select_related("agent").order_by("agent_id")],
        }

    @staticmethod
    def _lock_and_validate_team_roster(serializer, task=None):
        """Serialize roster changes with task assignment writes.

        Serializer validation gives useful field errors, but it runs before the
        view's save transaction. Recheck under the Team row lock so a member
        cannot be removed between validation and persistence.
        """
        if task and not {"team", "assignees", "reviewers", "agent_assignee_ids"}.intersection(serializer.validated_data):
            return
        team = serializer.validated_data.get("team", task.team if task else None)
        if team is None:
            return
        try:
            locked_team = Team.objects.select_for_update().get(pk=team.pk, workspace_id=team.workspace_id)
        except Team.DoesNotExist as exc:
            raise serializers.ValidationError({"team_id": "Choose a team that still exists in this workspace."}) from exc
        assignees = serializer.validated_data.get("assignees", task.assignees.all() if task else ())
        reviewers = serializer.validated_data.get("reviewers", task.reviewers.all() if task else ())
        agents = serializer.validated_data.get("agent_assignee_ids", task.agent_assignments.select_related("agent").values_list("agent", flat=True) if task else ())
        active_member_ids = set(TeamMembership.objects.filter(
            team=locked_team,
            membership__state=WorkspaceMembership.State.ACTIVE,
        ).values_list("membership__user_id", flat=True))
        if any(user.pk not in active_member_ids for user in assignees):
            raise serializers.ValidationError({"assignee_ids": "Every assignee on a team task must be an active member of that team."})
        if any(user.pk not in active_member_ids for user in reviewers):
            raise serializers.ValidationError({"reviewer_ids": "Every reviewer on a team task must be an active member of that team."})
        active_agent_ids = set(TeamAgentMembership.objects.filter(team=locked_team, agent__state=WorkspaceAgent.State.ACTIVE, agent__workspace_id=locked_team.workspace_id).values_list("agent_id", flat=True))
        if any((agent.pk if hasattr(agent, "pk") else agent) not in active_agent_ids for agent in agents):
            raise serializers.ValidationError({"agent_assignee_ids": "Every agent assigned to a team task must be active and a member of that team."})

    def get_queryset(self):
        return HomeTask.objects.filter(visible_task_filter(self.request), workspace=active_workspace_for(self.request), archived_at__isnull=True).distinct().select_related("workspace", "team", "work_list__space").prefetch_related("assignees", "assignee_allocations", "agent_assignments__agent", "reviewers", "subtasks", "blocked_by", "list_memberships")

    @transaction.atomic
    def perform_create(self, serializer):
        self._lock_and_validate_team_roster(serializer)
        task = serializer.save(owner=self.request.user, workspace=active_workspace_for(self.request))
        if is_completed(task.status, task_status_options(task.work_list, task.workspace)):
            task.completed_at = timezone.now()
            task.save(update_fields=("completed_at", "updated_at"))
        record_audit(self.request, task.workspace, "task.created", "task", task.id, {"task_type": task.task_type})
        after = self._assignment_snapshot(task)
        if after["assignees"] or after["reviewer_ids"] or after["agents"]:
            record_audit(self.request, task.workspace, "task.assignments_changed", "task", task.id,
                         {"before": {"team_id": None, "team_name": None, "assignees": [], "reviewer_ids": [], "agents": []}, "after": after})
        record_schedule_revision(task.id, self.request.user, "TASK_CREATED")

    @transaction.atomic
    def perform_update(self, serializer):
        require_task_edit(self.request, serializer.instance)
        self._lock_and_validate_team_roster(serializer, serializer.instance)
        changed_fields = sorted(serializer.validated_data.keys())
        before_assignments = self._assignment_snapshot(serializer.instance)
        obj = serializer.save()
        if obj.work_list_id:
            TaskListMembership.objects.filter(task=obj, list_id=obj.work_list_id).delete()
        obj._prefetched_objects_cache.pop("list_memberships", None)
        obj.completed_at = (obj.completed_at or timezone.now()) if is_completed(obj.status, task_status_options(obj.work_list, obj.workspace)) else None
        obj.save(update_fields=("completed_at", "updated_at"))
        record_audit(self.request, obj.workspace, "task.updated", "task", obj.id, {"fields": changed_fields})
        after_assignments = self._assignment_snapshot(obj)
        if before_assignments != after_assignments:
            record_audit(self.request, obj.workspace, "task.assignments_changed", "task", obj.id,
                         {"before": before_assignments, "after": after_assignments})
        schedule_fields = {"planned_start_date", "planned_start_at", "due_at", "planned_duration_minutes", "dependency_buffer_minutes"}
        if schedule_fields.intersection(changed_fields) or "blocked_by" in changed_fields:
            cause = "DEPENDENCY_GRAPH_CHANGED" if "blocked_by" in changed_fields else "TASK_PLAN_EDIT"
            record_schedule_revision(obj.id, self.request.user, cause, "Task schedule or dependency settings were updated.")
        if schedule_fields.intersection(changed_fields) or "blocked_by" in changed_fields or "status" in changed_fields:
            cause = "status or release condition" if "status" in changed_fields else "schedule or dependency settings"
            record_downstream_schedule_revisions(obj, self.request.user, f"Recalculated after {obj.title} changed {cause}.")

    @action(detail=True, methods=("get",), url_path="schedule-revisions")
    def schedule_revisions(self, request, pk=None):
        task = self.get_object()
        revisions = task.schedule_revisions.select_related("actor", "cause_task").all()
        return Response(TaskScheduleRevisionSerializer(revisions, many=True).data)

    @action(detail=True, methods=("get",), url_path="assignment-history")
    def assignment_history(self, request, pk=None):
        task = self.get_object()
        events = task.workspace.audit_events.select_related("actor").filter(
            action="task.assignments_changed", entity_type="task", entity_id=str(task.id),
        ).order_by("-created_at")[:100]
        return Response([{
            "id": str(event.id),
            "actor_id": str(event.actor_id) if event.actor_id else None,
            "actor_name": (event.actor.full_name or event.actor.email) if event.actor else "Former member",
            "action": event.action,
            "metadata": event.metadata,
            "created_at": event.created_at,
        } for event in events])

    @action(detail=True, methods=("get", "post", "delete"), url_path="dependency-edges")
    def dependency_edges(self, request, pk=None):
        task = self.get_object()
        if request.method == "GET":
            edges = task.predecessor_edges.select_related("predecessor").all()
            return Response([{"id": str(edge.id), "predecessor_id": str(edge.predecessor_id), "predecessor_title": edge.predecessor.title, "relation_type": edge.relation_type, "release_condition": edge.release_condition, "buffer_override_minutes": edge.buffer_override_minutes} for edge in edges])
        require_task_edit(request, task)
        predecessor_id = serializers.UUIDField().run_validation(request.data.get("predecessor_id"))
        predecessor = get_object_or_404(HomeTask.objects.filter(visible_task_filter(request), workspace=task.workspace, archived_at__isnull=True).distinct(), pk=predecessor_id)
        require_task_edit(request, predecessor)
        if predecessor.pk == task.pk:
            raise serializers.ValidationError({"predecessor_id": "A task cannot depend on itself."})
        if request.method == "POST":
            relation_type = serializers.ChoiceField(choices=HomeTaskDependency.RelationType.choices).run_validation(request.data.get("relation_type", HomeTaskDependency.RelationType.FINISH_TO_START))
            release_condition = serializers.ChoiceField(choices=HomeTaskDependency.ReleaseCondition.choices).run_validation(request.data.get("release_condition", HomeTaskDependency.ReleaseCondition.COMPLETE))
            buffer_override = serializers.IntegerField(min_value=0, allow_null=True, required=False).run_validation(request.data.get("buffer_override_minutes"))
            # Lock the workspace row so concurrent graph edits in this workspace serialize.
            with transaction.atomic():
                type(task.workspace).objects.select_for_update().get(pk=task.workspace_id)
                pending, seen = [task], set()
                while pending:
                    node = pending.pop()
                    if node.pk == predecessor.pk:
                        raise serializers.ValidationError({"predecessor_id": "This dependency would create a cycle."})
                    if node.pk in seen:
                        continue
                    seen.add(node.pk)
                    pending.extend(HomeTask.objects.filter(successor_edges__predecessor=node, workspace=task.workspace).distinct())
                edge, _ = HomeTaskDependency.objects.update_or_create(
                    predecessor=predecessor, successor=task,
                    defaults={"relation_type": relation_type, "release_condition": release_condition, "buffer_override_minutes": buffer_override},
                )
                task.blocked_by.add(predecessor)
            record_schedule_revision(task.id, request.user, "DEPENDENCY_GRAPH_CHANGED", f"Dependency on {predecessor.title} was configured.", cause_task=predecessor)
            record_downstream_schedule_revisions(task, request.user, f"Recalculated after dependency on {predecessor.title} changed.")
            record_audit(request, task.workspace, "task.dependency_configured", "task_dependency", edge.id, {"predecessor_id": str(predecessor.id), "release_condition": release_condition, "buffer_override_minutes": buffer_override})
            return Response({"id": str(edge.id), "predecessor_id": str(predecessor.id), "predecessor_title": predecessor.title, "relation_type": edge.relation_type, "release_condition": edge.release_condition, "buffer_override_minutes": edge.buffer_override_minutes}, status=status.HTTP_201_CREATED)
        with transaction.atomic():
            edge = HomeTaskDependency.objects.select_for_update().filter(predecessor=predecessor, successor=task).first()
            if edge:
                edge.delete()
            task.blocked_by.remove(predecessor)
        record_schedule_revision(task.id, request.user, "DEPENDENCY_GRAPH_CHANGED", f"Dependency on {predecessor.title} was removed.", cause_task=predecessor)
        record_downstream_schedule_revisions(task, request.user, f"Recalculated after dependency on {predecessor.title} was removed.")
        record_audit(request, task.workspace, "task.dependency_removed", "task", task.id, {"predecessor_id": str(predecessor.id)})
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=("get", "post"), url_path="deployments")
    def deployments(self, request, pk=None):
        task = self.get_object()
        if request.method == "GET":
            return Response(TaskDeploymentAttemptSerializer(task.deployment_attempts.select_related("actor").all(), many=True).data)
        require_task_edit(request, task)
        membership = active_membership_for(request, task.workspace)
        if membership.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
            raise PermissionDenied("Only a workspace owner or admin can record deployment outcomes.")
        serializer = TaskDeploymentAttemptInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        attempt = HomeTaskDeploymentAttempt.objects.create(task=task, actor=request.user, **serializer.validated_data)
        record_audit(request, task.workspace, "task.deployment_recorded", "task_deployment_attempt", attempt.id, {"outcome": attempt.outcome, "environment": attempt.environment, "version": attempt.version})
        if attempt.outcome == HomeTaskDeploymentAttempt.Outcome.SUCCEEDED:
            record_downstream_schedule_revisions(task, request.user, f"Recalculated after successful deployment of {task.title}.")
        return Response(TaskDeploymentAttemptSerializer(attempt).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("get", "post", "patch"), url_path="checkpoints")
    def checkpoints(self, request, pk=None):
        task = self.get_object()
        if request.method == "POST":
            require_task_edit(request, task)
            serializer = TaskCheckpointSerializer(data=request.data, context={"task": task})
            serializer.is_valid(raise_exception=True)
            checkpoint = serializer.save(task=task)
            record_audit(request, task.workspace, "task.checkpoint_created", "task_checkpoint", checkpoint.id, {"target_percent": checkpoint.target_percent})
            return Response(TaskCheckpointSerializer(checkpoint).data, status=status.HTTP_201_CREATED)
        if request.method == "PATCH":
            require_task_edit(request, task)
            checkpoint_id = serializers.UUIDField().run_validation(request.data.get("checkpoint_id"))
            checkpoint = get_object_or_404(HomeTaskCheckpoint, pk=checkpoint_id, task=task)
            serializer = TaskCheckpointSerializer(checkpoint, data=request.data, partial=True, context={"task": task})
            serializer.is_valid(raise_exception=True)
            checkpoint = serializer.save()
            record_audit(request, task.workspace, "task.checkpoint_updated", "task_checkpoint", checkpoint.id, {"fields": sorted(serializer.validated_data.keys())})
            return Response(TaskCheckpointSerializer(checkpoint).data)
        return Response(TaskCheckpointSerializer(task.progress_checkpoints.all(), many=True).data)

    @action(detail=True, methods=("get", "post", "patch"), url_path="work-items")
    def work_items(self, request, pk=None):
        task = self.get_object()
        if request.method == "GET":
            rows = task.work_items.select_related("completed_by").all()
            total_weight = sum(item.weight_percent for item in rows)
            return Response({"results": TaskWorkItemSerializer(rows, many=True).data, "planned_percent": total_weight, "progress_percent": task.progress_percent})

        require_task_edit(request, task)
        with transaction.atomic():
            task = HomeTask.objects.select_for_update().get(pk=task.pk)
            if request.method == "POST":
                serializer = TaskWorkItemSerializer(data=request.data, context={"task": task})
                serializer.is_valid(raise_exception=True)
                item = serializer.save(task=task)
                action_name = "task.work_item_created"
            else:
                item_id = serializers.UUIDField().run_validation(request.data.get("work_item_id"))
                item = get_object_or_404(HomeTaskWorkItem.objects.select_for_update(), pk=item_id, task=task)
                if (
                    item.is_completed
                    and request.data.get("is_completed") is False
                    and is_completed(task.status, task_status_options(task.work_list, task.workspace))
                ):
                    raise serializers.ValidationError({"is_completed": "Reopen the task before reopening a completed work item."})
                serializer = TaskWorkItemSerializer(item, data=request.data, partial=True, context={"task": task})
                serializer.is_valid(raise_exception=True)
                if serializer.validated_data.get("is_completed") is True and not item.is_completed:
                    require_task_progress_ready(task)
                item = serializer.save()
                action_name = "task.work_item_updated"

            if "is_completed" in serializer.validated_data:
                item.is_completed = serializer.validated_data["is_completed"]
                item.completed_at = timezone.now() if item.is_completed else None
                item.completed_by = request.user if item.is_completed else None
                item.save(update_fields=("is_completed", "completed_at", "completed_by", "updated_at"))

            old_progress = task.progress_percent
            task.progress_percent = sum(row.weight_percent for row in task.work_items.filter(is_completed=True))
            task.save(update_fields=("progress_percent", "updated_at"))
            if task.progress_percent != old_progress:
                HomeTaskProgressUpdate.objects.create(
                    task=task,
                    author=request.user,
                    progress_percent=task.progress_percent,
                    note=f"Weighted work plan updated: {item.title} is {'complete' if item.is_completed else 'reopened'} ({item.weight_percent}%).",
                )
            record_audit(request, task.workspace, action_name, "task_work_item", item.id, {"sequence": item.sequence, "weight_percent": item.weight_percent, "is_completed": item.is_completed, "progress_percent": task.progress_percent})
            total_weight = sum(row.weight_percent for row in task.work_items.all())
            return Response({"work_item": TaskWorkItemSerializer(item).data, "planned_percent": total_weight, "progress_percent": task.progress_percent}, status=status.HTTP_201_CREATED if request.method == "POST" else status.HTTP_200_OK)

    @action(detail=True, methods=("post",), url_path="work-plan/generate")
    def generate_work_plan(self, request, pk=None):
        task = self.get_object()
        require_task_edit(request, task)
        input_serializer = TaskWorkPlanGenerateSerializer(data=request.data)
        input_serializer.is_valid(raise_exception=True)
        values = input_serializer.validated_data
        with transaction.atomic():
            task = HomeTask.objects.select_for_update().get(pk=task.pk)
            if task.work_items.exists():
                raise serializers.ValidationError({"work_items": "A weighted plan already exists. Add or edit its work items instead."})
            if task.progress_percent:
                raise serializers.ValidationError({"work_items": "A weighted plan must be created before manual progress is recorded."})

            slice_percent = values["slice_percent"]
            weights = []
            remaining = 100
            while remaining > 0:
                weight = min(slice_percent, remaining)
                weights.append(weight)
                remaining -= weight

            start_date = values.get("start_date") or task.planned_start_date
            end_date = values.get("end_date")
            scheduled_start = task.planned_start_at or (workday_start_on_or_after(start_date, task.workspace) if start_date else None)
            span_days = (end_date - start_date).days + 1 if start_date and end_date else None
            work_days = None
            if span_days is not None and not task.planned_duration_minutes:
                configured_days = set(task.workspace.work_days)
                holidays = set(task.workspace.holidays or [])
                work_days = [start_date + timedelta(days=offset) for offset in range(span_days)
                             if (start_date + timedelta(days=offset)).weekday() in configured_days
                             and (start_date + timedelta(days=offset)).isoformat() not in holidays]
            cumulative = 0
            items = []
            for sequence, weight in enumerate(weights, start=1):
                cumulative += weight
                target_at = None
                if task.planned_duration_minutes and scheduled_start:
                    target_at = add_working_minutes(scheduled_start, math.ceil(task.planned_duration_minutes * cumulative / 100), task.workspace)
                elif work_days:
                    index = min(len(work_days) - 1, max(0, math.ceil(len(work_days) * cumulative / 100) - 1))
                    target_date = work_days[index]
                    target_at = datetime.combine(target_date, task.workspace.workday_end, tzinfo=scheduled_start.tzinfo)
                elif span_days is not None:
                    offset = max(0, math.ceil(span_days * cumulative / 100) - 1)
                    target_date = min(start_date + timedelta(days=offset), end_date)
                    target_at = datetime.combine(target_date, time(12, 0), tzinfo=scheduled_start.tzinfo)
                items.append(HomeTaskWorkItem(task=task, sequence=sequence, title=f"Work slice {sequence}", weight_percent=weight, target_at=target_at))
            HomeTaskWorkItem.objects.bulk_create(items)
            rows = list(task.work_items.select_related("completed_by").all())
            record_audit(request, task.workspace, "task.work_plan_generated", "home_task", task.id, {"slice_percent": slice_percent, "work_item_count": len(items), "planned_percent": 100})
        return Response({"results": TaskWorkItemSerializer(rows, many=True).data, "planned_percent": 100, "progress_percent": task.progress_percent}, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("get", "post"), url_path="time-entries")
    def time_entries(self, request, pk=None):
        task = self.get_object()
        if request.method == "POST":
            require_task_edit(request, task)
            serializer = TaskTimeEntrySerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            entry = serializer.save(task=task, user=request.user)
            record_audit(request, task.workspace, "task.time_logged", "task_time_entry", entry.id, {"duration_minutes": entry.duration_minutes})
            return Response(TaskTimeEntrySerializer(entry).data, status=status.HTTP_201_CREATED)
        return Response(TaskTimeEntrySerializer(task.time_entries.all(), many=True).data)

    @action(detail=True, methods=("get", "post", "delete"), url_path="timer")
    def timer(self, request, pk=None):
        task = self.get_object()
        if request.method == "GET":
            timer = HomeTaskTimer.objects.filter(user=request.user).select_related("task").first()
            return Response(TaskTimerSerializer(timer).data if timer else None)
        require_task_edit(request, task)
        if request.method == "POST":
            serializer = TaskTimerStartSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            timer_data = serializer.validated_data
            with transaction.atomic():
                get_user_model().objects.select_for_update().get(pk=request.user.pk)
                active = HomeTaskTimer.objects.select_for_update().filter(user=request.user).first()
                if active and active.task_id != task.id:
                    raise serializers.ValidationError({"timer": "Stop the active timer on the other task first."})
                if active:
                    return Response(TaskTimerSerializer(active).data)
                timer = HomeTaskTimer.objects.create(task=task, user=request.user, **timer_data)
            record_audit(request, task.workspace, "task.timer_started", "task", task.id, {"timer_id": str(timer.id)})
            return Response(TaskTimerSerializer(timer).data, status=status.HTTP_201_CREATED)
        with transaction.atomic():
            timer = HomeTaskTimer.objects.select_for_update().filter(user=request.user, task=task).first()
            if not timer:
                return Response({"detail": "No running timer for this task."}, status=status.HTTP_404_NOT_FOUND)
            stopped_at = timezone.now()
            seconds = max(1, int((stopped_at - timer.started_at).total_seconds()))
            minutes = max(1, (seconds + 59) // 60)
            entry = HomeTaskTimeEntry.objects.create(task=task, user=request.user, duration_minutes=minutes, note=timer.note, is_billable=timer.is_billable, tags=timer.tags, started_at=timer.started_at)
            timer.delete()
        record_audit(request, task.workspace, "task.timer_stopped", "task_time_entry", entry.id, {"duration_minutes": minutes})
        return Response(TaskTimeEntrySerializer(entry).data)

    @action(detail=True, methods=("get", "post"), url_path="custom-fields")
    def custom_fields(self, request, pk=None):
        task = self.get_object()
        if request.method == "GET":
            values = {str(item.field_id): item.value for item in task.field_values.select_related("field")}
            fields = HomeTaskFieldDefinition.objects.filter(workspace=task.workspace).order_by("created_at", "name")
            return Response([{"id": str(field.id), "name": field.name, "field_type": field.field_type, "options": field.options, "value": values.get(str(field.id))} for field in fields])
        require_task_edit(request, task)
        field_id = serializers.UUIDField().run_validation(request.data.get("field_id"))
        field = get_object_or_404(HomeTaskFieldDefinition, pk=field_id, workspace=task.workspace)
        value = request.data.get("value")
        if value is not None:
            valid = {
                HomeTaskFieldDefinition.FieldType.TEXT: lambda v: isinstance(v, str) and len(v) <= 5000,
                HomeTaskFieldDefinition.FieldType.NUMBER: lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v),
                HomeTaskFieldDefinition.FieldType.DATE: lambda v: isinstance(v, str) and self._is_iso_date(v),
                HomeTaskFieldDefinition.FieldType.DROPDOWN: lambda v: isinstance(v, str) and v in field.options,
                HomeTaskFieldDefinition.FieldType.CHECKBOX: lambda v: isinstance(v, bool),
            }[field.field_type](value)
            if not valid:
                raise serializers.ValidationError({"value": f"Value does not match the {field.get_field_type_display()} field."})
        stored, _ = HomeTaskFieldValue.objects.update_or_create(task=task, field=field, defaults={"value": value, "updated_by": request.user})
        record_audit(request, task.workspace, "task.custom_field_updated", "task", task.id, {"field_id": str(field.id)})
        return Response({"field_id": str(field.id), "field_name": field.name, "field_type": field.field_type, "value": stored.value, "updated_at": stored.updated_at})

    @staticmethod
    def _is_iso_date(value):
        try:
            date.fromisoformat(value)
            return True
        except ValueError:
            return False

    @action(detail=True, methods=("get", "post"), url_path="progress-updates")
    def progress_updates(self, request, pk=None):
        task = self.get_object()
        if request.method == "POST":
            require_task_edit(request, task)
            serializer = TaskProgressUpdateSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            with transaction.atomic():
                task = HomeTask.objects.select_for_update().select_related("workspace").get(pk=task.pk)
                if task.work_items.exists():
                    raise serializers.ValidationError({"progress_percent": "This task uses weighted work items. Update a work item to change progress."})
                require_task_progress_ready(task)
                update = serializer.save(task=task, author=request.user)
                task.progress_percent = update.progress_percent
                task.save(update_fields=("progress_percent", "updated_at"))
                record_audit(request, task.workspace, "task.progress_updated", "task", task.id, {"progress_percent": update.progress_percent, "note": update.note})
            return Response(TaskProgressUpdateSerializer(update).data, status=status.HTTP_201_CREATED)
        return Response(TaskProgressUpdateSerializer(task.progress_updates.all(), many=True).data)

    @action(detail=True, methods=("get", "post"), url_path="reviews")
    def reviews(self, request, pk=None):
        task = self.get_object()
        if request.method == "POST":
            require_task_edit(request, task)
            require_task_progress_ready(task)
            if task.review_policy == HomeTask.ReviewPolicy.NONE:
                raise serializers.ValidationError({"review_policy": "Configure reviewers and a review policy before requesting review."})
            if task.review_cycles.filter(state=HomeTaskReviewCycle.State.PENDING).exists():
                raise serializers.ValidationError({"review": "A review cycle is already pending for this task."})
            reviewers = task.reviewers.filter(workspace_memberships__workspace=task.workspace, workspace_memberships__state=WorkspaceMembership.State.ACTIVE).distinct()
            if not reviewers.exists():
                raise serializers.ValidationError({"reviewer_ids": "No active task reviewers are available."})
            if reviewers.filter(pk=request.user.pk).exists():
                raise serializers.ValidationError({"reviewer_ids": "A requester cannot review their own cycle."})
            quorum = task.review_quorum if task.review_policy == HomeTask.ReviewPolicy.QUORUM else 1
            if quorum > reviewers.count():
                raise serializers.ValidationError({"review_quorum": "The configured quorum exceeds the active reviewers."})
            cycle = HomeTaskReviewCycle.objects.create(task=task, requested_by=request.user, policy=task.review_policy, quorum_required=quorum)
            cycle.reviewers.set(reviewers)
            record_audit(request, task.workspace, "task.review_requested", "task_review_cycle", cycle.id, {"policy": cycle.policy, "reviewer_count": reviewers.count()})
            return Response(TaskReviewCycleSerializer(cycle).data, status=status.HTTP_201_CREATED)
        queryset = task.review_cycles.prefetch_related("reviewers", "decisions__reviewer")
        return Response(TaskReviewCycleSerializer(queryset, many=True).data)

    @action(detail=True, methods=("post",), url_path=r"review-cycles/(?P<cycle_id>[^/.]+)/decision")
    def review_decision(self, request, pk=None, cycle_id=None):
        task = self.get_object()
        serializer = TaskReviewDecisionInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            cycle = get_object_or_404(HomeTaskReviewCycle.objects.select_for_update().prefetch_related("reviewers"), pk=cycle_id, task=task)
            if not cycle.reviewers.filter(pk=request.user.pk).exists():
                raise PermissionDenied("You are not assigned to review this task cycle.")
            if not WorkspaceMembership.objects.filter(workspace=task.workspace, user=request.user, state=WorkspaceMembership.State.ACTIVE).exists():
                raise PermissionDenied("Only active workspace members can submit a review decision.")
            if cycle.state != HomeTaskReviewCycle.State.PENDING:
                raise serializers.ValidationError({"cycle": "This review cycle is already closed."})
            if cycle.decisions.filter(reviewer=request.user).exists():
                raise serializers.ValidationError({"decision": "You have already submitted a decision for this cycle."})
            decision = HomeTaskReviewDecision.objects.create(cycle=cycle, reviewer=request.user, **serializer.validated_data)
            if decision.decision == HomeTaskReviewDecision.Decision.CHANGES_REQUESTED:
                cycle.state = HomeTaskReviewCycle.State.CHANGES_REQUESTED
                cycle.closed_at = timezone.now()
            else:
                approvals = cycle.decisions.filter(decision=HomeTaskReviewDecision.Decision.APPROVE).count()
                reviewer_count = cycle.reviewers.count()
                required = reviewer_count if cycle.policy == HomeTask.ReviewPolicy.ALL else (cycle.quorum_required if cycle.policy == HomeTask.ReviewPolicy.QUORUM else 1)
                if approvals >= required:
                    cycle.state = HomeTaskReviewCycle.State.APPROVED
                    cycle.closed_at = timezone.now()
            cycle.save(update_fields=("state", "closed_at"))
            record_audit(request, task.workspace, "task.review_decided", "task_review_cycle", cycle.id, {"decision": decision.decision, "state": cycle.state})
            if cycle.state == HomeTaskReviewCycle.State.APPROVED:
                record_downstream_schedule_revisions(task, request.user, f"Recalculated after approval of {task.title}.")
        cycle = HomeTaskReviewCycle.objects.prefetch_related("reviewers", "decisions__reviewer").get(pk=cycle.pk)
        return Response(TaskReviewCycleSerializer(cycle).data)

    def perform_destroy(self, instance):
        require_task_edit(self.request, instance)
        instance.archived_at = timezone.now()
        instance.save(update_fields=("archived_at", "updated_at"))
        record_audit(self.request, instance.workspace, "task.archived", "task", instance.id)

    @action(detail=True, methods=("post",))
    def subtasks(self, request, pk=None):
        parent = self.get_object()
        require_task_edit(request, parent)
        serializer = self.get_serializer(data={**request.data, "parent": str(parent.id)})
        serializer.is_valid(raise_exception=True)
        child = serializer.save(owner=request.user, workspace=parent.workspace, work_list=parent.work_list, work_group=parent.work_group)
        record_audit(request, parent.workspace, "task.subtask_created", "task", child.id, {"parent_id": str(parent.id)})
        return Response(serializer.data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("post",), url_path="add-to-list")
    def add_to_list(self, request, pk=None):
        task = self.get_object()
        require_task_edit(request, task)
        list_id = serializers.UUIDField().run_validation(request.data.get("list_id"))
        work_list = get_object_or_404(WorkList, pk=list_id, space__workspace=task.workspace, archived_at__isnull=True, space__archived_at__isnull=True)
        if not can_access_scope(request, work_list, write=True):
            raise PermissionDenied("You cannot add tasks to this List.")
        if task.work_list_id is None:
            task.work_list = work_list
            task.save(update_fields=("work_list", "updated_at"))
        elif task.work_list_id != work_list.id:
            TaskListMembership.objects.get_or_create(task=task, list=work_list)
        task._prefetched_objects_cache.pop("list_memberships", None)
        record_audit(request, task.workspace, "task.added_to_list", "task", task.id, {"list_id": str(work_list.id)})
        return Response(self.get_serializer(task).data)

    @action(detail=True, methods=("post",), url_path="remove-from-list")
    def remove_from_list(self, request, pk=None):
        task = self.get_object()
        require_task_edit(request, task)
        list_id = serializers.UUIDField().run_validation(request.data.get("list_id"))
        if task.work_list_id == list_id:
            raise serializers.ValidationError({"list_id": "Move the task to another home List before removing this List."})
        membership = TaskListMembership.objects.filter(task=task, list_id=list_id).select_related("list__space").first()
        if membership and not can_access_scope(request, membership.list, write=True):
            raise PermissionDenied("You cannot remove tasks from this List.")
        deleted, _ = TaskListMembership.objects.filter(task=task, list_id=list_id).delete()
        task._prefetched_objects_cache.pop("list_memberships", None)
        if deleted:
            record_audit(request, task.workspace, "task.removed_from_list", "task", task.id, {"list_id": str(list_id)})
        return Response(self.get_serializer(task).data)


class TaskFieldDefinitionViewSet(OwnedViewSet):
    serializer_class = TaskFieldDefinitionSerializer

    def get_queryset(self):
        return HomeTaskFieldDefinition.objects.filter(workspace=active_workspace_for(self.request)).select_related("created_by")

    def perform_create(self, serializer):
        workspace = active_workspace_for(self.request)
        field = serializer.save(workspace=workspace, created_by=self.request.user)
        record_audit(self.request, workspace, "task_field.created", "task_field", field.id, {"field_type": field.field_type})

    def _require_manager(self, field):
        membership = active_membership_for(self.request, field.workspace)
        if membership.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
            raise PermissionDenied("Only a workspace owner or admin can change shared task fields.")

    def perform_update(self, serializer):
        self._require_manager(serializer.instance)
        field = serializer.save()
        record_audit(self.request, field.workspace, "task_field.updated", "task_field", field.id)

    def perform_destroy(self, instance):
        self._require_manager(instance)
        record_audit(self.request, instance.workspace, "task_field.deleted", "task_field", instance.id)
        instance.delete()


class TaskStatusViewSet(OwnedViewSet):
    serializer_class = TaskStatusSerializer

    def get_queryset(self):
        return HomeTaskStatus.objects.filter(workspace=active_workspace_for(self.request))

    def perform_create(self, serializer):
        self.require_admin()
        workspace = active_workspace_for(self.request)
        status_item = serializer.save(owner=self.request.user, workspace=workspace)
        record_audit(self.request, workspace, "task_status.created", "task_status", status_item.id)

    def require_admin(self, workspace=None):
        membership = active_membership_for(self.request, workspace)
        if membership.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
            raise PermissionDenied("Only a workspace owner or admin can configure task statuses.")

    @action(detail=False, methods=("post",))
    def reorder(self, request):
        workspace = active_workspace_for(request)
        self.require_admin(workspace)
        ids = request.data.get("ids")
        if not isinstance(ids, list) or not ids or len(ids) != len(set(map(str, ids))):
            raise ValidationError({"ids": "Provide distinct status IDs in the desired order."})
        with transaction.atomic():
            statuses = list(HomeTaskStatus.objects.select_for_update().filter(workspace=workspace, id__in=ids))
            if len(statuses) != len(ids):
                raise ValidationError({"ids": "Every status must belong to the active workspace."})
            by_id = {str(item.id): item for item in statuses}
            if len({item.category for item in statuses}) != 1:
                raise ValidationError({"ids": "Only statuses in the same lifecycle group can be reordered."})
            for position, item_id in enumerate(ids):
                by_id[str(item_id)].position = position
            HomeTaskStatus.objects.bulk_update(statuses, ("position",))
            record_audit(request, workspace, "task_status.reordered", "task_status", statuses[0].id, {"ids": list(map(str, ids))})
        return Response(TaskStatusSerializer(self.get_queryset(), many=True).data)

    def perform_update(self, serializer):
        self.require_admin(serializer.instance.workspace)
        previous_name = serializer.instance.name
        if "category" in serializer.validated_data and serializer.validated_data["category"] != serializer.instance.category:
            if HomeTask.objects.filter(workspace=serializer.instance.workspace, work_list__isnull=True, status=previous_name, archived_at__isnull=True).exists():
                raise ValidationError("Move tasks out of this status before changing its lifecycle category.")
        with transaction.atomic():
            status_item = serializer.save()
            if previous_name != status_item.name:
                HomeTask.objects.filter(workspace=status_item.workspace, work_list__isnull=True, status=previous_name).update(status=status_item.name)
            record_audit(self.request, status_item.workspace, "task_status.updated", "task_status", status_item.id, {"previous_name": previous_name})

    def perform_destroy(self, instance):
        self.require_admin(instance.workspace)
        if HomeTask.objects.filter(workspace=instance.workspace, work_list__isnull=True, status=instance.name, archived_at__isnull=True).exists():
            raise ValidationError("This status is used by active tasks. Move those tasks before removing the status.")
        record_audit(self.request, instance.workspace, "task_status.deleted", "task_status", instance.id)
        instance.delete()


class InboxViewSet(OwnedViewSet):
    serializer_class = InboxSerializer
    http_method_names = ("get", "patch", "post", "head", "options")

    def get_queryset(self):
        queryset = HomeInboxItem.objects.filter(user=self.request.user)
        state = self.request.query_params.get("state")
        if state in HomeInboxItem.State.values:
            queryset = queryset.filter(state=state)
        return queryset

    @action(detail=True, methods=("post",))
    def state(self, request, pk=None):
        item = self.get_object()
        serializer = InboxStateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        item.state = serializer.validated_data["state"]
        item.is_read = True
        item.save(update_fields=("state", "is_read"))
        record_audit(request, active_workspace_for(request), "inbox.moved", "inbox_item", item.id, {"state": item.state})
        return Response(InboxSerializer(item).data)

    @action(detail=False, methods=("post",))
    def clear_all(self, request):
        count = self.get_queryset().exclude(state=HomeInboxItem.State.CLEARED).update(state=HomeInboxItem.State.CLEARED, is_read=True)
        if count:
            record_audit(request, active_workspace_for(request), "inbox.cleared_all", "inbox", "*", {"count": count})
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=("post",))
    def read(self, request, pk=None):
        item = self.get_object()
        serializer = CommentReadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        item.is_read = serializer.validated_data["is_read"]
        item.save(update_fields=("is_read",))
        record_audit(request, active_workspace_for(request), "inbox.read_state_changed", "inbox_item", item.id, {"is_read": item.is_read})
        return Response(InboxSerializer(item).data)


class PostViewSet(OwnedViewSet):
    serializer_class = PostSerializer

    def get_queryset(self):
        return HomePost.objects.filter(workspace=active_workspace_for(self.request))

    def require_publisher(self, workspace=None):
        membership = active_membership_for(self.request, workspace)
        if membership.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
            raise PermissionDenied("Only a workspace owner or admin can publish workspace posts.")

    def perform_create(self, serializer):
        self.require_publisher()
        post = serializer.save(author=self.request.user, workspace=active_workspace_for(self.request))
        record_audit(self.request, post.workspace, "post.created", "post", post.id)

    def perform_update(self, serializer):
        self.require_publisher(serializer.instance.workspace)
        post = serializer.save()
        record_audit(self.request, post.workspace, "post.updated", "post", post.id)

    def perform_destroy(self, instance):
        self.require_publisher(instance.workspace)
        record_audit(self.request, instance.workspace, "post.deleted", "post", instance.id)
        instance.delete()


class MeetingViewSet(OwnedViewSet):
    serializer_class = MeetingSerializer

    def get_queryset(self):
        return HomeMeeting.objects.filter(workspace=active_workspace_for(self.request))

    def require_scheduler(self, workspace=None):
        membership = active_membership_for(self.request, workspace)
        if membership.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
            raise PermissionDenied("Only a workspace owner or admin can manage workspace meetings.")

    def perform_create(self, serializer):
        self.require_scheduler()
        meeting = serializer.save(owner=self.request.user, workspace=active_workspace_for(self.request))
        record_audit(self.request, meeting.workspace, "meeting.created", "meeting", meeting.id)

    def perform_update(self, serializer):
        self.require_scheduler(serializer.instance.workspace)
        meeting = serializer.save()
        record_audit(self.request, meeting.workspace, "meeting.updated", "meeting", meeting.id)

    def perform_destroy(self, instance):
        self.require_scheduler(instance.workspace)
        record_audit(self.request, instance.workspace, "meeting.deleted", "meeting", instance.id)
        instance.delete()


class CommentViewSet(OwnedViewSet):
    serializer_class = CommentSerializer

    def get_queryset(self):
        visible_ids = HomeTask.objects.filter(visible_task_filter(self.request), workspace=active_workspace_for(self.request), archived_at__isnull=True).values("id")
        queryset = HomeComment.objects.filter(task_id__in=visible_ids).distinct().select_related("author", "assignee", "task")
        team_id = self.request.query_params.get("team_id")
        if team_id:
            team_id = serializers.UUIDField().run_validation(team_id)
            workspace = active_workspace_for(self.request)
            team = Team.objects.filter(pk=team_id, workspace=workspace).first()
            if not team:
                raise ValidationError({"team_id": "Choose a team in the active workspace."})
            actor = active_membership_for(self.request)
            if actor.role == WorkspaceMembership.Role.MEMBER and not TeamMembership.objects.filter(
                team=team,
                membership=actor,
                membership__state=WorkspaceMembership.State.ACTIVE,
            ).exists():
                raise PermissionDenied("Only members of this team can view its comments.")
            queryset = queryset.filter(task__team=team)
        section = self.request.query_params.get("section")
        if section == "replies":
            queryset = queryset.filter(parent__isnull=False)
        elif section == "assigned":
            queryset = queryset.filter(assignee=self.request.user)
        task_id = self.request.query_params.get("task")
        if task_id:
            queryset = queryset.filter(task_id=serializers.UUIDField().run_validation(task_id))
        author_id = self.request.query_params.get("author")
        if author_id:
            queryset = queryset.filter(author_id=serializers.UUIDField().run_validation(author_id))
        read_state = self.request.query_params.get("read")
        if read_state in ("true", "false"):
            queryset = queryset.filter(is_read=read_state == "true")
        return queryset

    def perform_create(self, serializer):
        require_task_edit(self.request, serializer.validated_data["task"])
        comment = serializer.save(author=self.request.user)
        record_audit(self.request, comment.task.workspace, "comment.created", "comment", comment.id, {"task_id": str(comment.task_id)})

    def perform_update(self, serializer):
        require_task_edit(self.request, serializer.instance.task)
        destination = serializer.validated_data.get("task")
        if destination:
            require_task_edit(self.request, destination)
        comment = serializer.save()
        record_audit(self.request, comment.task.workspace, "comment.updated", "comment", comment.id)

    def perform_destroy(self, instance):
        require_task_edit(self.request, instance.task)
        record_audit(self.request, instance.task.workspace, "comment.deleted", "comment", instance.id)
        instance.delete()

    @action(detail=True, methods=("post",))
    def resolve(self, request, pk=None):
        comment = self.get_object()
        require_task_edit(request, comment.task)
        comment.resolved_at = None if comment.resolved_at else timezone.now()
        comment.save(update_fields=("resolved_at",))
        record_audit(request, comment.task.workspace, "comment.resolution_changed", "comment", comment.id, {"resolved": bool(comment.resolved_at)})
        return Response(self.get_serializer(comment).data)

    @action(detail=True, methods=("post",))
    def read(self, request, pk=None):
        comment = self.get_object()
        serializer = CommentReadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        comment.is_read = serializer.validated_data["is_read"]
        comment.save(update_fields=("is_read",))
        record_audit(request, comment.task.workspace, "comment.read_state_changed", "comment", comment.id, {"is_read": comment.is_read})
        return Response(self.get_serializer(comment).data)


@api_view(("GET",))
@permission_classes((IsAuthenticated,))
def overview(request):
    workspace = active_workspace_for(request)
    tasks = HomeTask.objects.filter(visible_task_filter(request), workspace=workspace, archived_at__isnull=True).distinct().select_related("work_list__space").prefetch_related("list_memberships")
    today = timezone.localdate()
    completed = Q(status=HomeTask.Status.DONE) | Q(completed_at__isnull=False)
    task_counts = tasks.aggregate(
        open_tasks=Count("id", filter=~completed, distinct=True),
        completed_tasks=Count("id", filter=completed, distinct=True),
        overdue_tasks=Count("id", filter=Q(due_at__date__lt=today) & ~completed, distinct=True),
    )
    return Response({
        "counts": {
            **task_counts,
            "unread_inbox": HomeInboxItem.objects.filter(user=request.user, is_read=False).count(),
        },
        "recent_tasks": TaskSerializer(tasks.order_by("-updated_at")[:6], many=True, context={"request": request}).data,
        "upcoming_meetings": MeetingSerializer(HomeMeeting.objects.filter(workspace=workspace, starts_at__gte=timezone.now())[:5], many=True).data,
        "task_statuses": TaskStatusSerializer(HomeTaskStatus.objects.filter(workspace=workspace), many=True).data,
    })

