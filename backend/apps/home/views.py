from django.db.models import Prefetch, Count, Max, OuterRef, Q, Subquery
from django.db.models.functions import TruncDate
from django.db import transaction
from django.contrib.auth import get_user_model
from datetime import date, datetime, time, timedelta
import math
from types import SimpleNamespace
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import filters, serializers, status, viewsets
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle

from apps.workspaces.context import active_membership_for, active_workspace_for
from apps.workspaces.audit import record_audit
from apps.workspaces.models import Team, TeamMembership, TeamAgentMembership, Workspace, WorkspaceAgent, WorkspaceMembership
from apps.hierarchy.models import TaskListMembership, WorkList
from apps.hierarchy.access import can_access_scope
from apps.hierarchy.statuses import is_completed
from .access import can_edit_meeting, may_update_assigned_status, require_task_edit, visible_meetings, visible_task_filter
from .models import HomeComment, HomeInboxItem, HomeMeeting, HomeMeetingAttendee, HomeMeetingAgendaItem, HomeMeetingDecision, HomeMeetingActionItem, HomePost, HomeTask, HomeTaskAccountabilityHistory, HomeTaskStatus, HomeTaskCheckpoint, HomeTaskWorkItem, HomeTaskTimeEntry, HomeTaskTimer, HomeTaskFieldDefinition, HomeTaskFieldValue, HomeTaskProgressUpdate, HomeTaskReviewCycle, HomeTaskReviewDecision, HomeTaskDependency, HomeTaskDeploymentAttempt, HomeTaskScheduleRevision, HomeOverviewPreference, HomeTaskViewPreference
from .serializers import CommentReadSerializer, CommentSerializer, InboxSerializer, InboxStateSerializer, MeetingSerializer, MeetingAgendaItemSerializer, MeetingDecisionSerializer, MeetingActionItemSerializer, PostSerializer, TaskSerializer, TaskStatusSerializer, TaskCheckpointSerializer, TaskWorkItemSerializer, TaskWorkItemCommentSerializer, TaskWorkPlanGenerateSerializer, TaskTimeEntrySerializer, TaskTimerSerializer, TaskTimerStartSerializer, TaskFieldDefinitionSerializer, TaskProgressUpdateSerializer, TaskReviewCycleSerializer, TaskReviewDecisionInputSerializer, TaskDeploymentAttemptInputSerializer, TaskDeploymentAttemptSerializer, TaskScheduleRevisionSerializer, HomeOverviewPreferenceSerializer, HomeTaskViewPreferenceSerializer, require_task_progress_ready
from .models import HomeTaskTeamShare
from .delivery_tracking import track_planned_assignment
from apps.workspaces.models import WorkspaceRole
from .task_notifications import notify_task_created, keep_visible_task_notifications
from .scheduling import add_working_minutes
from .schedule_history import record_downstream_schedule_revisions, record_schedule_revision
from .statuses import task_status_options
from .scheduling import add_schedule_buffer_days, workday_start_on_or_after
from .task_brd import TaskBrdMixin
from .task_attachments import TaskAttachmentsMixin, prepare_task_attachments, task_create_payload

class OwnedViewSet(viewsets.ModelViewSet):
    permission_classes = (IsAuthenticated,)


from .task_blockers import TaskBlockersMixin


class TaskViewSet(TaskBlockersMixin, TaskAttachmentsMixin, TaskBrdMixin, OwnedViewSet):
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
    def _accountability_snapshot(task):
        membership = task.accountable_membership
        return {
            "user_id": str(membership.user_id) if membership else None,
            "name": (membership.user.full_name or membership.user.email) if membership else None,
            "source": task.accountability_source,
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
        if not locked_team.is_active and (task is None or task.team_id != locked_team.pk):
            raise serializers.ValidationError({"team_id": "Choose an active team for new work."})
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
        return HomeTask.objects.filter(visible_task_filter(self.request), workspace=active_workspace_for(self.request), archived_at__isnull=True).distinct().select_related("workspace", "team", "work_list__space", "accountable_membership__user").prefetch_related("assignees", "assignee_allocations", "agent_assignments__agent", "reviewers", "subtasks", "blocked_by", "list_memberships")

    @action(detail=True, methods=("get", "put"), url_path="collaborating-teams")
    @transaction.atomic
    def collaborating_teams(self, request, pk=None):
        from apps.project_planning.policy import canonical_project

        task = self.get_object()
        actor = active_membership_for(request, task.workspace)
        if not actor.has_permission("manage_tasks") or (
                canonical_project(task) and not actor.has_permission("manage_project_access")):
            raise PermissionDenied("You do not have permission to manage teams collaborating on this task.")
        if request.method == "PUT":
            field = serializers.ListField(child=serializers.UUIDField(), max_length=100)
            ids = set(field.run_validation(request.data.get("team_ids")))
            # Serialize replacement writes and revalidate the owning team and
            # workspace under the task lock.
            task = get_object_or_404(HomeTask.objects.select_for_update(), pk=task.pk,
                                     workspace_id=task.workspace_id, archived_at__isnull=True)
            if task.team_id in ids:
                raise ValidationError({"team_ids": "The owning team already has access."})
            teams = set(Team.objects.select_for_update().filter(workspace_id=task.workspace_id, pk__in=ids)
                        .order_by("pk").values_list("pk", flat=True))
            if teams != ids:
                raise ValidationError({"team_ids": "Choose teams in this workspace."})
            old = set(task.team_shares.values_list("team_id", flat=True))
            task.team_shares.exclude(team_id__in=ids).delete()
            HomeTaskTeamShare.objects.bulk_create(
                [HomeTaskTeamShare(task=task, team_id=team_id) for team_id in ids - old]
            )
            if old != ids:
                record_audit(request, task.workspace, "task.collaborating_teams_updated", "task", task.pk, {
                    "added": sorted(str(team_id) for team_id in ids - old),
                    "removed": sorted(str(team_id) for team_id in old - ids),
                })
        return Response(list(Team.objects.filter(workspace=task.workspace, shared_tasks__task=task)
                             .order_by("name").values("id", "name")))

    @staticmethod
    def _notify_task_members(task, actor_id, user_ids, title, summary):
        recipients = WorkspaceMembership.objects.filter(
            workspace=task.workspace, user_id__in=set(user_ids), state=WorkspaceMembership.State.ACTIVE,
        ).exclude(user_id=actor_id).select_related("user")
        messages = []
        for recipient in recipients:
            allowed = visible_task_filter(SimpleNamespace(user=recipient.user), workspace=task.workspace)
            if HomeTask.objects.filter(allowed, pk=task.pk, archived_at__isnull=True).exists():
                messages.append(HomeInboxItem(user=recipient.user, workspace=task.workspace, title=title[:240], summary=summary[:1000]))
        HomeInboxItem.objects.bulk_create(messages)

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=task_create_payload(request))
        serializer.is_valid(raise_exception=True)
        self.perform_create(serializer)
        return Response(serializer.data, status=status.HTTP_201_CREATED, headers=self.get_success_headers(serializer.data))

    @transaction.atomic
    def perform_create(self, serializer):
        attachments = prepare_task_attachments(self.request)
        self._lock_and_validate_team_roster(serializer)
        task = serializer.save(owner=self.request.user, workspace=active_workspace_for(self.request))
        if attachments:
            for attachment in attachments:
                attachment.task = task
            task.attachments.bulk_create(attachments)
            record_audit(self.request, task.workspace, "task.attachments_added", "task", task.pk,
                         {"count": len(attachments)})
        if is_completed(task.status, task_status_options(task.work_list, task.workspace)):
            task.completed_at = timezone.now()
            task.save(update_fields=("completed_at", "updated_at"))
        record_audit(self.request, task.workspace, "task.created", "task", task.id, {"task_type": task.task_type})
        accountability = self._accountability_snapshot(task)
        if accountability["user_id"]:
            record_audit(self.request, task.workspace, "task.accountability_changed", "task", task.id,
                         {"before": {"user_id": None, "name": None, "source": "NONE"}, "after": accountability})
        after = self._assignment_snapshot(task)
        if after["assignees"] or after["reviewer_ids"] or after["agents"]:
            record_audit(self.request, task.workspace, "task.assignments_changed", "task", task.id,
                         {"before": {"team_id": None, "team_name": None, "assignees": [], "reviewer_ids": [], "agents": []}, "after": after})
        notify_task_created(task, self.request.user)
        record_schedule_revision(task.id, self.request.user, "TASK_CREATED")
        track_planned_assignment(task, self.request.user)
        self._record_task_start(task)

    def _record_task_start(self, task):
        option = next((item for item in task_status_options(task.work_list, task.workspace)
                       if item["code"] == task.status), None)
        if task.actual_start_at or not option or option["category"] != "ACTIVE" or task.status in (HomeTask.Status.DEPLOYED, HomeTask.Status.TESTING):
            return
        if not task.assignees.exists() or any(word in f"{option['code']} {option['name']}".casefold() for word in ("block", "wait", "hold")):
            return
        task.actual_start_at = timezone.now()
        fields = ["actual_start_at", "updated_at"]
        if task.scheduled_work_days:
            task.due_at = add_schedule_buffer_days(
                add_working_minutes(task.actual_start_at, task.planned_duration_minutes, task.workspace),
                task.schedule_buffer_days, task.workspace,
            )
            fields.append("due_at")
        task.save(update_fields=fields)
        record_audit(self.request, task.workspace, "task.work_started", "task", task.pk, {
            "actual_start_at": task.actual_start_at.isoformat(),
            "planned_due_at": task.planned_due_at.isoformat() if task.planned_due_at else None,
            "due_at": task.due_at.isoformat() if task.due_at else None,
        })
        if task.scheduled_work_days:
            record_schedule_revision(task.id, self.request.user, "ACTUAL_START",
                                     "Recalculated due date from the first recorded start and business calendar.")

    @transaction.atomic
    def perform_update(self, serializer):
        # Recheck access against the current assignment after taking the task lock.
        locked = HomeTask.objects.select_for_update(of=("self",)).get(pk=serializer.instance.pk)
        current = HomeTask.objects.filter(
            visible_task_filter(self.request, workspace=locked.workspace), pk=locked.pk, archived_at__isnull=True,
        ).exists()
        if not current:
            raise PermissionDenied("This task is no longer visible to you.")
        require_task_edit(self.request, locked)
        return self._perform_authorized_update(serializer)

    def _perform_authorized_update(self, serializer):
        self._lock_and_validate_team_roster(serializer, serializer.instance)
        changed_fields = sorted(serializer.validated_data.keys())
        locked = HomeTask.objects.select_for_update(of=("self",)).get(pk=serializer.instance.pk)
        # A second request that validated before first start may not replace it.
        if locked.updated_at != serializer.instance.updated_at:
            # Revalidate stale writes against the locked date and schedule. A concurrent
            # buffer must not be lost when another request edits an unrelated field.
            serializer.instance = locked
            fresh = self.get_serializer(locked, data=serializer.initial_data, partial=serializer.partial)
            fresh.is_valid(raise_exception=True)
            serializer.validated_data.clear()
            serializer.validated_data.update(fresh.validated_data)
            changed_fields = sorted(serializer.validated_data.keys())
        activity_fields = ("title", "description", "checklist", "tags", "priority", "planned_start_date", "planned_duration_minutes")
        before_activity = {field: getattr(locked, field) for field in activity_fields if field in changed_fields}
        before_dependencies = set(locked.blocked_by.values_list("pk", flat=True)) if "blocked_by" in changed_fields else None
        before_status = locked.status
        before_assignments = self._assignment_snapshot(serializer.instance)
        before_accountability = self._accountability_snapshot(serializer.instance)
        obj = serializer.save()
        if obj.work_list_id:
            TaskListMembership.objects.filter(task=obj, list_id=obj.work_list_id).delete()
        getattr(obj, "_prefetched_objects_cache", {}).pop("list_memberships", None)
        obj.completed_at = (obj.completed_at or timezone.now()) if is_completed(obj.status, task_status_options(obj.work_list, obj.workspace)) else None
        obj.save(update_fields=("completed_at", "updated_at"))
        actual_fields = [field for field, previous in before_activity.items() if previous != getattr(obj, field)]
        if before_dependencies is not None and before_dependencies != set(obj.blocked_by.values_list("pk", flat=True)):
            actual_fields.append("blocked_by")
        record_audit(self.request, obj.workspace, "task.updated", "task", obj.id,
                     {"fields": changed_fields, "activity_fields": actual_fields})
        if locked.due_at != obj.due_at:
            record_audit(self.request, obj.workspace, "task.due_changed", "task", obj.id,
                         {"due_at": obj.due_at.isoformat() if obj.due_at else None})
        after_assignments = self._assignment_snapshot(obj)
        if before_assignments != after_assignments:
            record_audit(self.request, obj.workspace, "task.assignments_changed", "task", obj.id,
                         {"before": before_assignments, "after": after_assignments})
        before_ids = {row["user_id"] for row in before_assignments["assignees"]}
        after_ids = {row["user_id"] for row in after_assignments["assignees"]}
        self._notify_task_members(obj, self.request.user.pk, after_ids - before_ids, "A task was assigned to you", obj.title)
        if before_status != obj.status:
            self._record_task_start(obj)
            status_labels = {item["code"]: item["name"] for item in task_status_options(obj.work_list, obj.workspace)}
            before_label = status_labels.get(before_status, before_status)
            after_label = status_labels.get(obj.status, obj.status)
            record_audit(self.request, obj.workspace, "task.status_changed", "task", obj.id,
                         {"before_label": before_label, "after_label": after_label})
            status_recipients = after_ids & before_ids
            if obj.accountable_membership_id:
                accountable_id = str(obj.accountable_membership.user_id)
                if accountable_id not in after_ids - before_ids:
                    status_recipients.add(accountable_id)
            self._notify_task_members(obj, self.request.user.pk, status_recipients, "Task status changed",
                                      f"{obj.title}: {before_label} → {after_label}")
        after_accountability = self._accountability_snapshot(obj)
        if before_accountability != after_accountability:
            record_audit(self.request, obj.workspace, "task.accountability_changed", "task", obj.id,
                         {"before": before_accountability, "after": after_accountability})
        schedule_fields = {"planned_start_date", "planned_start_at", "due_at", "planned_duration_minutes", "dependency_buffer_minutes", "scheduled_work_days"}
        if schedule_fields.intersection(changed_fields) or "blocked_by" in changed_fields:
            cause = "DEPENDENCY_GRAPH_CHANGED" if "blocked_by" in changed_fields else "TASK_PLAN_EDIT"
            record_schedule_revision(obj.id, self.request.user, cause, "Task schedule or dependency settings were updated.")
        if schedule_fields.intersection(changed_fields) or before_assignments != after_assignments:
            track_planned_assignment(obj, self.request.user)
        if schedule_fields.intersection(changed_fields) or "blocked_by" in changed_fields or "status" in changed_fields:
            cause = "status or release condition" if "status" in changed_fields else "schedule or dependency settings"
            record_downstream_schedule_revisions(obj, self.request.user, f"Recalculated after {obj.title} changed {cause}.")

    @action(detail=True, methods=("patch",), url_path="assigned-status")
    @transaction.atomic
    def assigned_status(self, request, pk=None):
        """An assignee can update status, but no other fields or permissions."""
        workspace = active_workspace_for(request)
        member = active_membership_for(request, workspace, lock=True)
        if not isinstance(request.data, dict) or set(request.data) != {"status"}:
            raise ValidationError({"status": "Send only the new task status."})
        task = get_object_or_404(
            HomeTask.objects.select_for_update().filter(
                pk__in=self.get_queryset().values("id"), workspace=workspace, archived_at__isnull=True),
            pk=pk,
        )
        if not may_update_assigned_status(request, member, task):
            raise PermissionDenied("Only an active assignee can update this task here.")
        require_task_edit(request, task)
        serializer = self.get_serializer(task, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        self._perform_authorized_update(serializer)
        return Response({"id": str(task.pk), "status": task.status})

    @action(detail=True, methods=("get",), url_path="schedule-revisions")
    def schedule_revisions(self, request, pk=None):
        task = self.get_object()
        revisions = task.schedule_revisions.all()
        data = TaskScheduleRevisionSerializer(revisions, many=True).data
        related_ids = {row["cause_task_id"] for row in data if row["cause_task_id"]}
        if related_ids:
            allowed = {str(pk) for pk in HomeTask.objects.filter(
                visible_task_filter(request, task.workspace), pk__in=related_ids, archived_at__isnull=True,
            ).values_list("pk", flat=True)}
            for row in data:
                if row["cause_task_id"] and str(row["cause_task_id"]) not in allowed:
                    row["cause_task_id"] = None
                    row["reason"] = "Schedule recalculated after a dependency changed."
        return Response(data)

    @action(detail=True, methods=("get",), url_path="activity")
    def activity(self, request, pk=None):
        task = self.get_object()
        labels = {
            "task.created": "Task created", "task.subtask_created": "Subtask created",
            "task.assignments_changed": "Assignment updated", "task.accountability_changed": "Accountability updated",
            "task.status_changed": "Status changed", "task.progress_updated": "Progress recorded",
            "task.brd_attached": "BRD attached", "task.brd_replaced": "BRD replaced",
            "task.brd_version_added": "BRD version added", "task.attachments_added": "Files attached",
            "task.due_changed": "Due date changed", "task.timer_started": "Timer started",
            "task.updated": "Task updated",
            "task.blocker_reported": "Blocker reported", "task.blocker_resolved": "Blocker resolved",
            "task.blocker_buffer_added": "Buffer days added",
        }
        events = task.workspace.audit_events.select_related("actor").filter(
            Q(entity_id=str(task.id))
            | Q(action="task.subtask_created", metadata__parent_id=str(task.id)),
            entity_type="task", action__in=labels,
        ).order_by("-created_at", "-pk")[:40]
        entries = []
        for event in events:
            data = event.metadata or {}
            details = ""
            if event.action == "task.status_changed":
                details = f"{data.get('before_label', '')} → {data.get('after_label', '')}".strip(" →")
            elif event.action == "task.progress_updated" and isinstance(data.get("progress_percent"), (int, float)):
                details = f"{data['progress_percent']}% complete"
            elif event.action == "task.attachments_added" and isinstance(data.get("count"), int):
                count = data["count"]
                details = f"{count} file" if count == 1 else f"{count} files"
            elif event.action == "task.blocker_buffer_added":
                count = data.get("days")
                details = f"Due date extended by {count} business day{'s' if count != 1 else ''}"
            elif event.action == "task.due_changed":
                details = data.get("due_at") or "Due date cleared"
            elif event.action == "task.updated":
                field_labels = {"description": "Description", "title": "Task name", "checklist": "Checklist",
                                "tags": "Tags", "priority": "Priority", "blocked_by": "Dependencies",
                                "planned_start_date": "Planned start", "planned_duration_minutes": "Planned duration"}
                details = ", ".join(field_labels[field] for field in data.get("activity_fields", ()) if field in field_labels)
                if not details:
                    continue
            entries.append({"id": str(event.id), "label": labels[event.action], "details": details,
                            "actor_name": (event.actor.full_name or "Workspace member") if event.actor else "Former member",
                            "created_at": event.created_at})
        return Response(entries)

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

    @action(detail=True, methods=("get",), url_path="accountability-history")
    def accountability_history(self, request, pk=None):
        task = self.get_object()
        rows = task.accountability_history.select_related("actor").all()[:100]
        return Response([{
            "id": str(row.id),
            "previous_name": row.previous_name_snapshot or None,
            "accountable_name": row.accountable_name_snapshot or None,
            "source": row.source,
            "reason": row.reason,
            "actor_name": (row.actor.full_name or row.actor.email) if row.actor_id else "System",
            "created_at": row.created_at,
        } for row in rows])

    @action(detail=True, methods=("get", "post", "delete"), url_path="dependency-edges")
    def dependency_edges(self, request, pk=None):
        task = self.get_object()
        if request.method == "GET":
            edges = task.predecessor_edges.select_related("predecessor").all()
            return Response([{"id": str(edge.id), "predecessor_id": str(edge.predecessor_id), "predecessor_title": edge.predecessor.title, "relation_type": edge.relation_type, "release_condition": edge.release_condition, "buffer_override_minutes": edge.buffer_override_minutes, "position": edge.position} for edge in edges])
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
                existing_edge = HomeTaskDependency.objects.filter(predecessor=predecessor, successor=task).first()
                next_position = (task.predecessor_edges.aggregate(max_position=Max("position"))["max_position"])
                position = serializers.IntegerField(min_value=0, required=False).run_validation(request.data["position"]) if "position" in request.data else (next_position + 1 if next_position is not None else 0)
                if existing_edge and "position" not in request.data:
                    position = existing_edge.position
                edge, _ = HomeTaskDependency.objects.update_or_create(
                    predecessor=predecessor, successor=task,
                    defaults={"relation_type": relation_type, "release_condition": release_condition, "buffer_override_minutes": buffer_override, "position": position},
                )
                task.blocked_by.add(predecessor)
            record_schedule_revision(task.id, request.user, "DEPENDENCY_GRAPH_CHANGED", f"Dependency on {predecessor.title} was configured.", cause_task=predecessor)
            record_downstream_schedule_revisions(task, request.user, f"Recalculated after dependency on {predecessor.title} changed.")
            record_audit(request, task.workspace, "task.dependency_configured", "task_dependency", edge.id, {"predecessor_id": str(predecessor.id), "release_condition": release_condition, "buffer_override_minutes": buffer_override})
            return Response({"id": str(edge.id), "predecessor_id": str(predecessor.id), "predecessor_title": predecessor.title, "relation_type": edge.relation_type, "release_condition": edge.release_condition, "buffer_override_minutes": edge.buffer_override_minutes, "position": edge.position}, status=status.HTTP_201_CREATED)
        with transaction.atomic():
            edge = HomeTaskDependency.objects.select_for_update().filter(predecessor=predecessor, successor=task).first()
            if edge:
                edge.delete()
            task.blocked_by.remove(predecessor)
        record_schedule_revision(task.id, request.user, "DEPENDENCY_GRAPH_CHANGED", f"Dependency on {predecessor.title} was removed.", cause_task=predecessor)
        record_downstream_schedule_revisions(task, request.user, f"Recalculated after dependency on {predecessor.title} was removed.")
        record_audit(request, task.workspace, "task.dependency_removed", "task", task.id, {"predecessor_id": str(predecessor.id)})
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=("post",), url_path="dependency-edges/reorder")
    def reorder_dependency_edges(self, request, pk=None):
        task = self.get_object()
        require_task_edit(request, task)
        predecessor_ids = request.data.get("predecessor_ids")
        if not isinstance(predecessor_ids, list) or any(not isinstance(value, str) for value in predecessor_ids):
            raise serializers.ValidationError({"predecessor_ids": "Provide the dependency task IDs in the desired order."})
        with transaction.atomic():
            edges = list(task.predecessor_edges.select_for_update().all())
            current_ids = {str(edge.predecessor_id) for edge in edges}
            if len(predecessor_ids) != len(set(predecessor_ids)) or set(predecessor_ids) != current_ids:
                raise serializers.ValidationError({"predecessor_ids": "The order must include every current dependency exactly once."})
            edges_by_id = {str(edge.predecessor_id): edge for edge in edges}
            for position, predecessor_id in enumerate(predecessor_ids):
                edges_by_id[predecessor_id].position = position
            HomeTaskDependency.objects.bulk_update(edges, ("position",))
        record_audit(request, task.workspace, "task.dependencies_reordered", "task", task.id, {"predecessor_ids": predecessor_ids})
        return Response([{"id": str(edge.id), "predecessor_id": str(edge.predecessor_id), "predecessor_title": edge.predecessor.title, "relation_type": edge.relation_type, "release_condition": edge.release_condition, "buffer_override_minutes": edge.buffer_override_minutes, "position": edge.position} for edge in task.predecessor_edges.select_related("predecessor").all()])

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

    @action(detail=True, methods=("get", "post"), url_path=r"work-items/(?P<work_item_id>[^/.]+)/comments")
    def work_item_comments(self, request, pk=None, work_item_id=None):
        from apps.chat.access import require_task_comment

        task = self.get_object()
        item_id = serializers.UUIDField().run_validation(work_item_id)
        item = get_object_or_404(task.work_items, pk=item_id)
        if request.method == "POST":
            require_task_comment(request.user, task)
            serializer = TaskWorkItemCommentSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            comment = serializer.save(work_item=item, author=request.user)
            record_audit(request, task.workspace, "task.work_item_comment_added", "task_work_item", item.id, {"comment_id": str(comment.id)})
            return Response(serializer.data, status=status.HTTP_201_CREATED)

        can_comment = True
        try:
            require_task_comment(request.user, task)
        except PermissionDenied:
            can_comment = False
        rows = item.comments.select_related("author")
        return Response({"results": TaskWorkItemCommentSerializer(rows, many=True).data, "can_comment": can_comment})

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
            assigned_reviewer = cycle.reviewers.filter(pk=request.user.pk).exists()
            reviewer_permission = active_membership_for(request, task.workspace)
            if not assigned_reviewer and not reviewer_permission.has_permission("approve_reviews"):
                raise PermissionDenied("You are not assigned to review this task cycle.")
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

    @action(detail=True, methods=("get", "delete"), url_path="delete-todo")
    @transaction.atomic
    def delete_todo(self, request, pk=None):
        """Archive only a task still in To do, without cascading to subtasks."""
        from apps.project_planning.policy import canonical_project, MANAGE, role_for
        from apps.project_planning.models import Project
        from apps.project_planning.services import bump

        task = self.get_object()
        deleting = request.method == "DELETE"
        actor = active_membership_for(request, task.workspace, lock=deleting)
        if actor.access_scope or not all(actor.has_permission(key) for key in ("use_tasks", "delete_tasks")):
            raise PermissionDenied("You do not have permission to delete tasks.")
        project = canonical_project(task)
        if project:
            if deleting:
                project = Project.objects.select_for_update().get(pk=project.pk)
            if (not actor.has_permission("use_projects") or role_for(project, actor) not in MANAGE
                    or project.archived_at or project.space.archived_at or project.root_folder.archived_at):
                raise PermissionDenied("You cannot delete tasks in this project.")
            request._project_planning_write = project.pk
        if deleting:
            task = get_object_or_404(HomeTask.objects.select_for_update(), pk=task.pk,
                                     workspace_id=task.workspace_id, archived_at__isnull=True)
        if project:
            if not task.work_list_id or not can_access_scope(request, task.work_list, write=True):
                raise PermissionDenied("You cannot delete tasks in this project list.")
        elif (not actor.has_permission("manage_tasks") and task.owner_id != request.user.pk
              and not task.assignees.filter(pk=request.user.pk).exists()):
            raise PermissionDenied("You cannot delete this task.")
        require_task_edit(request, task)
        can_delete = (task.status == HomeTask.Status.TODO and not task.completed_at
                      and not task.subtasks.filter(archived_at__isnull=True).exists())
        if not deleting:
            return Response({"can_delete": can_delete})
        if not can_delete:
            raise ValidationError({"detail": "Only To do tasks without active subtasks can be deleted here."})
        self.perform_destroy(task)
        if project:
            bump(project)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=("post",))
    def subtasks(self, request, pk=None):
        parent = self.get_object()
        require_task_edit(request, parent)
        serializer = self.get_serializer(data={
            **task_create_payload(request),
            "parent": str(parent.id),
            "work_list": str(parent.work_list_id) if parent.work_list_id else None,
            "work_group": str(parent.work_group_id) if parent.work_group_id else None,
        })
        serializer.is_valid(raise_exception=True)
        self.perform_create(serializer)
        child = serializer.instance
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
        workspace = active_workspace_for(self.request)
        actor = active_membership_for(self.request, workspace)
        owned = HomeInboxItem.objects.filter(user=self.request.user)
        state = self.request.query_params.get("state")
        if state in HomeInboxItem.State.values:
            owned = owned.filter(state=state)
        local = keep_visible_task_notifications(
            owned.filter(workspace=workspace), self.request, workspace,
            task_only=actor.work_role == WorkspaceRole.Preset.DEVELOPER,
        )
        allowed = Q(pk__in=local.order_by().values("pk"))
        foreign = owned.filter(kind=HomeInboxItem.Kind.TASK_BLOCKER).exclude(workspace=workspace)
        source_ids = foreign.order_by().values_list("workspace_id", flat=True).distinct()
        sources = WorkspaceMembership.objects.filter(
            workspace_id__in=source_ids, user=self.request.user, user__is_active=True,
            state=WorkspaceMembership.State.ACTIVE, access_scope="",
        ).select_related("workspace", "custom_role__parent")
        for source in sources:
            if source.has_permission("use_inbox"):
                visible = keep_visible_task_notifications(foreign.filter(workspace_id=source.workspace_id),
                                                          self.request, source.workspace, task_only=True)
                allowed |= Q(pk__in=visible.order_by().values("pk"))
        return owned.filter(allowed).select_related("workspace")

    @action(detail=True, methods=("post",))
    def state(self, request, pk=None):
        item = self.get_object()
        serializer = InboxStateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        item.state = serializer.validated_data["state"]
        item.is_read = True
        item.save(update_fields=("state", "is_read"))
        record_audit(request, item.workspace, "inbox.moved", "inbox_item", item.id, {"state": item.state})
        return Response(InboxSerializer(item).data)

    @action(detail=False, methods=("post",))
    def clear_all(self, request):
        rows = self.get_queryset().exclude(state=HomeInboxItem.State.CLEARED)
        workspace_ids = list(rows.order_by().values_list("workspace_id", flat=True).distinct())
        for workspace in Workspace.objects.filter(pk__in=workspace_ids):
            count = rows.filter(workspace=workspace).update(state=HomeInboxItem.State.CLEARED, is_read=True)
            if count:
                record_audit(request, workspace, "inbox.cleared_all", "inbox", "*", {"count": count})
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=("post",))
    def read(self, request, pk=None):
        item = self.get_object()
        serializer = CommentReadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        item.is_read = serializer.validated_data["is_read"]
        item.save(update_fields=("is_read",))
        record_audit(request, item.workspace, "inbox.read_state_changed", "inbox_item", item.id, {"is_read": item.is_read})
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
        self.notify_post_recipients(post, post.mentioned_users.values_list("id", flat=True), post.mention_all)
        record_audit(self.request, post.workspace, "post.created", "post", post.id)

    def perform_update(self, serializer):
        self.require_publisher(serializer.instance.workspace)
        previous_users = set(serializer.instance.mentioned_users.values_list("id", flat=True))
        was_mention_all = serializer.instance.mention_all
        post = serializer.save()
        added_users = set(post.mentioned_users.values_list("id", flat=True)) - previous_users
        self.notify_post_recipients(post, added_users, post.mention_all and not was_mention_all)
        record_audit(self.request, post.workspace, "post.updated", "post", post.id)

    def notify_post_recipients(self, post, user_ids, mention_all=False):
        recipients = set(user_ids)
        if mention_all:
            recipients.update(WorkspaceMembership.objects.filter(
                workspace=post.workspace, state=WorkspaceMembership.State.ACTIVE,
            ).values_list("user_id", flat=True))
        recipients.discard(self.request.user.id)
        summary = f'{getattr(self.request.user, "full_name", "") or self.request.user.email} mentioned you in “{post.title or "a post"}”.'
        HomeInboxItem.objects.bulk_create([
            HomeInboxItem(user_id=user_id, workspace=post.workspace, title="You were mentioned", summary=summary)
            for user_id in recipients
        ])

    def perform_destroy(self, instance):
        self.require_publisher(instance.workspace)
        record_audit(self.request, instance.workspace, "post.deleted", "post", instance.id)
        instance.delete()


class MeetingViewSet(OwnedViewSet):
    serializer_class = MeetingSerializer
    throttle_scope = None

    filter_backends = (filters.SearchFilter, filters.OrderingFilter)
    search_fields = ("title", "location_or_link")
    ordering_fields = ("starts_at", "ends_at", "title", "mom_status")
    ordering = ("starts_at",)

    def get_queryset(self):
        membership = active_membership_for(self.request)
        queryset = visible_meetings(self.request, membership)
        if self.action == "list":
            parameters = self.request.query_params
            if parameters.get("mom_status"):
                queryset = queryset.filter(mom_status=parameters["mom_status"])
            if parameters.get("attendee"):
                queryset = queryset.filter(attendees__email__iexact=parameters["attendee"]).distinct()
        return queryset.prefetch_related(
            Prefetch("attendees", queryset=HomeMeetingAttendee.objects.select_related("user")),
            Prefetch("agenda_items", queryset=HomeMeetingAgendaItem.objects.select_related("owner")),
            Prefetch("decisions", queryset=HomeMeetingDecision.objects.select_related("recorded_by", "owner", "agenda_item")),
            Prefetch("action_items", queryset=HomeMeetingActionItem.objects.select_related("team", "task").prefetch_related("assignees", "reviewers", "dependency_tasks")),
        )

    def require_scheduler(self, workspace=None):
        membership = active_membership_for(self.request, workspace)
        meeting = getattr(self, "_meeting_for_permission", None)
        if membership.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN) and (meeting is None or meeting.owner_id != self.request.user.id):
            raise PermissionDenied("Only the meeting owner or a workspace admin can manage this meeting.")

    def perform_create(self, serializer):
        workspace = active_workspace_for(self.request)
        self.require_scheduler(workspace)
        meeting = serializer.save(owner=self.request.user, workspace=workspace)
        record_audit(self.request, meeting.workspace, "meeting.created", "meeting", meeting.id)

    def perform_update(self, serializer):
        self._meeting_for_permission = serializer.instance
        membership = active_membership_for(self.request, serializer.instance.workspace)
        if set(serializer.validated_data) <= {"notes", "notes_rich", "summary"}:
            if not can_edit_meeting(self.request, serializer.instance, membership):
                raise PermissionDenied("Only the organizer and attendees can edit the minutes.")
        else:
            self.require_scheduler(serializer.instance.workspace)
        if serializer.instance.mom_status in (HomeMeeting.MomStatus.PUBLISHED, HomeMeeting.MomStatus.ARCHIVED):
            raise PermissionDenied("Published meeting minutes are read-only.")
        meeting = serializer.save()
        record_audit(self.request, meeting.workspace, "meeting.updated", "meeting", meeting.id)

    def perform_destroy(self, instance):
        self._meeting_for_permission = instance
        self.require_scheduler(instance.workspace)
        record_audit(self.request, instance.workspace, "meeting.deleted", "meeting", instance.id)
        instance.delete()

    @action(detail=True, methods=("post",), url_path="import-teams-agenda", throttle_classes=[ScopedRateThrottle], throttle_scope="teams_agenda_import")
    def import_teams_agenda(self, request, pk=None):
        from .teams_agenda import import_meeting_notes
        meeting = self.get_object()
        if meeting.owner_id != request.user.id:
            raise PermissionDenied("Only the Teams organizer can import this meeting's transcript.")
        return Response(import_meeting_notes(meeting, request=request))

    @action(detail=True, methods=("post",), url_path="reorder-agenda")
    def reorder_agenda(self, request, pk=None):
        meeting = self.get_object()
        MeetingChildViewSet._require_meeting_access(self, meeting)
        ids = serializers.ListField(child=serializers.UUIDField(), max_length=1000).run_validation(request.data.get("agenda_ids"))
        with transaction.atomic():
            HomeMeeting.objects.select_for_update().get(pk=meeting.pk)
            rows = {row.id: row for row in HomeMeetingAgendaItem.objects.select_for_update().filter(meeting=meeting)}
            if len(ids) != len(rows) or set(ids) != rows.keys():
                raise ValidationError({"agenda_ids": "Send every agenda item exactly once."})
            for index, identifier in enumerate(ids):
                rows[identifier].position = index
            HomeMeetingAgendaItem.objects.bulk_update(rows.values(), ["position"])
        return Response(self.get_serializer(self.get_object()).data)

    @action(detail=True, methods=("post",), url_path="create-all-tasks")
    def create_all_tasks(self, request, pk=None):
        meeting = self.get_object()
        worker = MeetingActionItemViewSet()
        worker.request = request
        worker._require_meeting_access(meeting, allow_published=True)
        with transaction.atomic():
            ids = list(meeting.action_items.filter(state=HomeMeetingActionItem.State.OPEN, task__isnull=True).order_by("pk").values_list("pk", flat=True))
            created = sum(worker.convert_to_task(request, pk=item_id)[2] for item_id in ids)
        return Response({"created": created})

    @action(detail=True, methods=("post",))
    def publish(self, request, pk=None):
        meeting = self.get_object()
        self._meeting_for_permission = meeting
        self.require_scheduler(meeting.workspace)
        if meeting.mom_status == HomeMeeting.MomStatus.ARCHIVED:
            raise ValidationError("An archived meeting cannot be published.")
        if meeting.mom_status != HomeMeeting.MomStatus.IN_REVIEW:
            raise ValidationError({"mom_status": "Move the MOM to In review before publishing it."})
        meeting.mom_status = HomeMeeting.MomStatus.PUBLISHED
        meeting.published_at = timezone.now()
        meeting.save(update_fields=("mom_status", "published_at", "updated_at"))
        record_audit(request, meeting.workspace, "meeting.mom_published", "meeting", meeting.id)
        return Response(self.get_serializer(meeting).data)


class MeetingChildViewSet(OwnedViewSet):
    """Workspace-scoped meeting records, editable by active workspace members."""
    meeting_field = "meeting"

    def get_queryset(self):
        return self.queryset.filter(meeting__in=visible_meetings(self.request, active_membership_for(self.request)))

    def _require_meeting_access(self, meeting, allow_published=False):
        membership = active_membership_for(self.request, meeting.workspace)
        if not can_edit_meeting(self.request, meeting, membership):
            raise PermissionDenied("Only the organizer and attendees can edit the minutes.")
        if meeting.mom_status == HomeMeeting.MomStatus.ARCHIVED or (meeting.mom_status == HomeMeeting.MomStatus.PUBLISHED and not allow_published):
            raise PermissionDenied("Published or archived meeting minutes are read-only.")

    def perform_create(self, serializer):
        meeting = serializer.validated_data["meeting"]
        self._require_meeting_access(meeting)
        serializer.save()
        record_audit(self.request, meeting.workspace, f"meeting.{self.audit_name}_created", "meeting", meeting.id)

    def perform_update(self, serializer):
        meeting = serializer.instance.meeting
        if serializer.validated_data.get("meeting", meeting).id != meeting.id:
            raise ValidationError({"meeting": "A meeting record cannot be moved."})
        self._require_meeting_access(meeting)
        serializer.save()
        record_audit(self.request, meeting.workspace, f"meeting.{self.audit_name}_updated", "meeting", meeting.id)

    def perform_destroy(self, instance):
        self._require_meeting_access(instance.meeting)
        record_audit(self.request, instance.meeting.workspace, f"meeting.{self.audit_name}_deleted", "meeting", instance.meeting_id)
        instance.delete()


class MeetingAgendaItemViewSet(MeetingChildViewSet):
    serializer_class = MeetingAgendaItemSerializer
    queryset = HomeMeetingAgendaItem.objects.select_related("meeting", "owner")
    audit_name = "agenda_item"


class MeetingDecisionViewSet(MeetingChildViewSet):
    serializer_class = MeetingDecisionSerializer
    queryset = HomeMeetingDecision.objects.select_related("meeting", "agenda_item")
    audit_name = "decision"

    def perform_create(self, serializer):
        meeting = serializer.validated_data["meeting"]
        self._require_meeting_access(meeting)
        decision = serializer.save(recorded_by=self.request.user)
        record_audit(self.request, meeting.workspace, "meeting.decision_created", "meeting", decision.meeting_id)


class MeetingActionItemViewSet(MeetingChildViewSet):
    serializer_class = MeetingActionItemSerializer
    queryset = HomeMeetingActionItem.objects.select_related("meeting", "team", "task").prefetch_related("assignees", "reviewers", "dependency_tasks")
    audit_name = "action_item"

    @action(detail=True, methods=("post",))
    def cancel(self, request, pk=None):
        item = self.get_object()
        self._require_meeting_access(item.meeting)
        if item.task_id:
            raise ValidationError("This action item already has a task. Update or close the linked task instead.")
        item.state = HomeMeetingActionItem.State.CANCELLED
        item.save(update_fields=("state", "updated_at"))
        record_audit(request, item.meeting.workspace, "meeting.action_item_cancelled", "meeting", item.meeting_id)
        return Response(self.get_serializer(item).data)

    @action(detail=True, methods=("post",), url_path="create-task")
    def create_task(self, request, pk=None):
        parent_task_id = serializers.UUIDField(allow_null=True).run_validation(request.data.get("parent_task_id"))
        item, task, created = self.convert_to_task(request, pk, parent_task_id=parent_task_id)
        return Response({"action_item": self.get_serializer(item).data, "task": TaskSerializer(task, context={"request": request}).data}, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    def convert_to_task(self, request, pk, *, parent_task_id=None):
        with transaction.atomic():
            item = get_object_or_404(
                HomeMeetingActionItem.objects.select_for_update(of=("self",)).select_related("meeting", "team").prefetch_related("assignees", "reviewers", "dependency_tasks"),
                pk=pk,
                meeting__in=visible_meetings(request, active_membership_for(request)),
            )
            self._require_meeting_access(item.meeting, allow_published=True)
            if item.task_id:
                task = item.task
                if parent_task_id and task.parent_id != parent_task_id:
                    raise ValidationError({"parent_task_id": "This action item is already linked to a task."})
                created = False
            else:
                if item.state == HomeMeetingActionItem.State.CANCELLED:
                    raise ValidationError("A cancelled action item cannot be converted to a task.")
                assignees = list(item.assignees.all())
                base, remainder = divmod(100, len(assignees)) if assignees else (0, 0)
                allocations = [{"user_id": str(user.id), "allocation_percent": base + (index < remainder)} for index, user in enumerate(sorted(assignees, key=lambda user: str(user.id)))]
                data = {
                    "title": item.title,
                    "description": item.description,
                    "priority": item.priority,
                    "task_type": HomeTask.TaskType.MEETING_NOTE,
                    "due_at": item.due_at,
                    "time_estimate_minutes": item.time_estimate_minutes,
                    "team_id": str(item.team_id) if item.team_id else None,
                    "assignee_ids": [str(user.id) for user in assignees],
                    "assignee_allocations": allocations,
                    "reviewer_ids": [str(user.id) for user in item.reviewers.all()],
                    "review_policy": HomeTask.ReviewPolicy.ANY if item.reviewers.exists() else HomeTask.ReviewPolicy.NONE,
                    "dependency_ids": [str(task.id) for task in item.dependency_tasks.all()],
                }
                parent = None
                if parent_task_id:
                    parent = get_object_or_404(HomeTask.objects.filter(
                        visible_task_filter(request, item.meeting.workspace), workspace=item.meeting.workspace,
                        archived_at__isnull=True, work_list__project_binding__isnull=True,
                    ), pk=parent_task_id)
                    require_task_edit(request, parent)
                    data["parent"] = str(parent.pk)
                    data["team_id"] = str(parent.team_id) if parent.team_id else None
                    if parent.work_list_id:
                        data["work_list"] = str(parent.work_list_id)
                task_serializer = TaskSerializer(data=data, context={"request": request})
                task_serializer.is_valid(raise_exception=True)
                task = task_serializer.save(owner=request.user, workspace=item.meeting.workspace)
                notify_task_created(task, request.user)
                item.task = task
                item.state = HomeMeetingActionItem.State.CONVERTED
                item.save(update_fields=("task", "state", "updated_at"))
                record_audit(request, item.meeting.workspace, "meeting.action_item_converted", "meeting", item.meeting_id)
                created = True
        return item, task, created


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
        from apps.chat.access import require_task_comment
        require_task_comment(self.request.user, serializer.validated_data["task"])
        comment = serializer.save(author=self.request.user)
        record_audit(self.request, comment.task.workspace, "comment.created", "comment", comment.id, {"task_id": str(comment.task_id)})
        from apps.chat.services import task_message_event
        task_message_event(comment)

    def perform_update(self, serializer):
        from apps.chat.access import require_message_edit_window, require_message_owner, require_task_comment
        from apps.chat.models import TaskChatMetadata
        require_task_comment(self.request.user, serializer.instance.task)
        require_message_owner(self.request.user, serializer.instance.author, serializer.instance.task.workspace)
        if TaskChatMetadata.objects.filter(comment=serializer.instance, deleted_at__isnull=False).exists():
            raise ValidationError("Deleted messages cannot be edited.")
        require_message_edit_window(serializer.instance.created_at)
        if serializer.validated_data.get("task") and serializer.validated_data["task"].id != serializer.instance.task_id:
            raise ValidationError("A task conversation message cannot be moved to another task.")
        comment = serializer.save()
        record_audit(self.request, comment.task.workspace, "comment.updated", "comment", comment.id)
        from apps.chat.services import task_message_event
        task_message_event(comment, "message.updated")

    def perform_destroy(self, instance):
        from apps.chat.access import require_message_delete_window, require_message_owner, require_task_access
        from apps.chat.models import TaskChatMetadata
        require_task_access(self.request.user, instance.task)
        require_message_owner(self.request.user, instance.author, instance.task.workspace)
        metadata = TaskChatMetadata.objects.filter(comment=instance).first()
        if not metadata or not metadata.deleted_at:
            require_message_delete_window(instance.created_at)
            metadata, _ = TaskChatMetadata.objects.get_or_create(comment=instance)
            record_audit(self.request, instance.task.workspace, "comment.deleted", "comment", instance.id)
            metadata.deleted_at = timezone.now()
            metadata.save(update_fields=("deleted_at",))
            instance.body = ""
            instance.save(update_fields=("body",))
            from apps.chat.services import task_message_event
            task_message_event(instance, "message.deleted")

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
            "unread_inbox": HomeInboxItem.objects.filter(user=request.user, workspace=workspace, is_read=False).count(),
        },
        "recent_tasks": TaskSerializer(tasks.order_by("-updated_at")[:6], many=True, context={"request": request}).data,
        "upcoming_meetings": MeetingSerializer(visible_meetings(request, active_membership_for(request, workspace)).filter(starts_at__gte=timezone.now()).exclude(mom_status__in=(HomeMeeting.MomStatus.DRAFT, HomeMeeting.MomStatus.ARCHIVED))[:5], many=True, context={"request": request}).data,
        "task_statuses": TaskStatusSerializer(HomeTaskStatus.objects.filter(workspace=workspace), many=True).data,
    })


@api_view(("GET",))
@permission_classes((IsAuthenticated,))
def personal_assignments(request):
    """Show references only; the task and its permissions stay in its source."""
    from apps.hierarchy.access import accessible_lists
    from apps.project_planning.policy import canonical_project
    from apps.workspaces.models import Workspace

    target = active_workspace_for(request)
    target_member = active_membership_for(request, target)
    subject = target.owner
    viewing_own = subject.pk == request.user.pk
    if not (viewing_own or (request.user.is_superuser and target_member.role in ("OWNER", "ADMIN"))):
        return Response({"results": []})
    # Personal workspaces are provisioned before the user can create any others.
    first_owned_id = Workspace.objects.filter(owner_id=subject.pk).order_by("created_at", "id").values_list("pk", flat=True).first()
    if target.pk != first_owned_id or not subject.is_active:
        return Response({"results": []})

    person_request = request if viewing_own else SimpleNamespace(user=subject)
    subject_memberships = WorkspaceMembership.objects.filter(user=subject, state=WorkspaceMembership.State.ACTIVE).exclude(workspace=target)
    if not viewing_own:
        active_source_ids = WorkspaceMembership.objects.filter(
            user=request.user, state=WorkspaceMembership.State.ACTIVE, role__in=("OWNER", "ADMIN"), access_scope="",
        ).values("workspace_id")
        subject_memberships = subject_memberships.filter(workspace_id__in=active_source_ids)

    results = []
    for member in subject_memberships.select_related("workspace", "custom_role").order_by("workspace__name"):
        workspace = member.workspace
        available_lists = accessible_lists(person_request, workspace=workspace).filter(archived_at__isnull=True, space__archived_at__isnull=True)
        viewer_membership = member if viewing_own else active_membership_for(request, workspace)
        relationship = Q(assignees=subject) | Q(accountable_membership=member)
        # Creator links belong to the signed-in creator, not to everyone viewing their workspace.
        if viewing_own and not member.access_scope:
            relationship |= Q(owner=subject)
        candidates = HomeTask.objects.filter(
            visible_task_filter(person_request, workspace=workspace),
            relationship,
            Q(work_list_id__in=available_lists.values("id")) | Q(work_list__isnull=True, list_memberships__isnull=True),
            workspace=workspace, archived_at__isnull=True,
        )
        if not viewing_own:
            candidates = candidates.filter(visible_task_filter(request, workspace=workspace))
        for task in candidates.distinct().select_related("work_list", "work_list__space").prefetch_related("assignees").order_by("-updated_at", "pk")[:100]:
            assignees = {user.pk for user in task.assignees.all()}
            is_project_task = bool(canonical_project(task))
            can_manage_source = (not viewing_own and viewer_membership.has_permission("manage_tasks")
                                 and bool(assignees) and not is_project_task)
            can_update_assignment = viewing_own and subject.pk in assignees and not member.access_scope and not is_project_task
            results.append({
                "id": str(task.pk), "title": task.title, "status": task.status,
                "workspace_id": str(workspace.pk), "workspace_name": workspace.name,
                "updated_at": task.updated_at, "due_at": task.due_at, "priority": task.priority,
                "workspace_time_zone": workspace.time_zone, "completed_at": task.completed_at,
                "planned_start_date": task.planned_start_date,
                "assignee_details": [{"id": str(user.pk), "name": user.full_name or user.email} for user in task.assignees.all()],
                "accountable_person_id": str(subject.pk) if task.accountable_membership_id == member.pk else None,
                "owner_id": str(subject.pk) if viewing_own and task.owner_id == subject.pk else None,
                "relationship": ("ASSIGNED" if subject.pk in assignees else
                                 "ACCOUNTABLE" if task.accountable_membership_id == member.pk else "CREATED"),
                "can_update": can_manage_source or can_update_assignment,
                "update_as_source_manager": can_manage_source,
                "status_options": task_status_options(task.work_list, workspace),
            })
    results.sort(key=lambda task: task["updated_at"], reverse=True)
    return Response({"results": results[:100]})


@api_view(("GET",))
@permission_classes((IsAuthenticated,))
def overview_all_tasks(request):
    """Return the task hierarchy for the selected workspace only."""
    workspace = active_workspace_for(request)
    membership = active_membership_for(request, workspace)
    requested_workspace = request.query_params.get("workspace")
    if requested_workspace and requested_workspace != str(workspace.pk):
        raise PermissionDenied("Switch to that workspace before viewing its tasks.")
    memberships = [membership]

    search = request.query_params.get("search", "").strip()
    status_filter = request.query_params.get("status", "").strip()
    priority_filter = request.query_params.get("priority", "").strip()
    assignee_filter = request.query_params.get("assignee", "").strip()
    sort = request.query_params.get("sort", "UPDATED").upper()
    if sort not in {"UPDATED", "TARGET_DATE", "TITLE", "PRIORITY"}:
        raise ValidationError({"sort": "Choose UPDATED, TARGET_DATE, TITLE, or PRIORITY."})
    try:
        date_from = date.fromisoformat(request.query_params["date_from"]) if request.query_params.get("date_from") else None
        date_to = date.fromisoformat(request.query_params["date_to"]) if request.query_params.get("date_to") else None
    except ValueError as exc:
        raise ValidationError({"date": "Use YYYY-MM-DD for date range filters."}) from exc
    if date_from and date_to and date_from > date_to:
        raise ValidationError({"date_to": "End date must be on or after the start date."})
    try:
        limit = min(200, max(1, int(request.query_params.get("limit", 100))))
        offset = max(0, int(request.query_params.get("offset", 0)))
    except (TypeError, ValueError) as exc:
        raise ValidationError({"pagination": "Limit and offset must be whole numbers."}) from exc

    completed = Q(status=HomeTask.Status.DONE) | Q(completed_at__isnull=False)
    selected_roots = []
    aggregate_counts = {"open_tasks": 0, "completed_tasks": 0, "overdue_tasks": 0}
    matching_task_count = 0
    meetings = []
    workspace_rows = [{"id": str(workspace.pk), "name": workspace.name,
                       "time_zone": workspace.time_zone, "role": membership.role}]

    for membership in memberships:
        workspace = membership.workspace
        visible = HomeTask.objects.filter(
            visible_task_filter(request, workspace=workspace),
            workspace=workspace,
            archived_at__isnull=True,
        ).distinct()
        matches = visible
        if search:
            matches = matches.filter(Q(title__icontains=search) | Q(description__icontains=search))
        if status_filter:
            matches = matches.filter(status=status_filter)
        if priority_filter:
            matches = matches.filter(priority=priority_filter)
        if assignee_filter:
            matches = matches.filter(assignees__id=assignee_filter)
        if date_from or date_to:
            # Forecast values on TaskSerializer are computed, not HomeTask columns.
            # Use the latest recorded forecast plus the stored plan and dates.
            try:
                schedule_zone = ZoneInfo(workspace.time_zone)
            except (ZoneInfoNotFoundError, ValueError):
                schedule_zone = timezone.get_current_timezone()
            revision = HomeTaskScheduleRevision.objects.filter(task_id=OuterRef("pk")).order_by("-revision")
            matches = matches.alias(
                schedule_due=TruncDate("due_at", tzinfo=schedule_zone),
                schedule_completed=TruncDate("completed_at", tzinfo=schedule_zone),
                schedule_start=TruncDate("planned_start_at", tzinfo=schedule_zone),
                schedule_forecast_start=TruncDate(Subquery(revision.values("forecast_start_at")[:1]), tzinfo=schedule_zone),
                schedule_forecast_end=TruncDate(Subquery(revision.values("forecast_finish_at")[:1]), tzinfo=schedule_zone),
            )
            dates = ("schedule_due", "schedule_completed", "planned_start_date", "schedule_start", "schedule_forecast_start", "schedule_forecast_end")
            lookup, value = ("range", (date_from, date_to)) if date_from and date_to else ("gte", date_from) if date_from else ("lte", date_to)
            date_match = Q()
            for field in dates:
                date_match |= Q(**{f"{field}__{lookup}": value})
            if date_from and date_to:
                date_match |= (
                    Q(planned_start_date__lte=date_to, schedule_due__gte=date_from)
                    | Q(schedule_start__lte=date_to, schedule_due__gte=date_from)
                    | Q(schedule_forecast_start__lte=date_to, schedule_forecast_end__gte=date_from)
                )
            matches = matches.filter(date_match)
        matches = matches.distinct()
        matching_task_count += matches.count()
        today = timezone.localdate()
        try:
            today = timezone.localdate(timezone=ZoneInfo(workspace.time_zone))
        except (ZoneInfoNotFoundError, ValueError):
            pass
        counts = matches.aggregate(
            open_tasks=Count("id", filter=~completed, distinct=True),
            completed_tasks=Count("id", filter=completed, distinct=True),
            overdue_tasks=Count("id", filter=Q(due_at__date__lt=today) & ~completed, distinct=True),
        )
        for key in aggregate_counts:
            aggregate_counts[key] += counts[key] or 0

        parent_rows = list(visible.values_list("id", "parent_id"))
        parent_by_id = {str(task_id): str(parent_id) if parent_id else None for task_id, parent_id in parent_rows}
        roots = set()
        for task_id in matches.values_list("id", flat=True):
            cursor = str(task_id)
            seen = set()
            while parent_by_id.get(cursor) in parent_by_id and cursor not in seen:
                seen.add(cursor)
                cursor = parent_by_id[cursor]
            roots.add(cursor)
        if roots:
            # A visible subtask can outlive access to its parent. Promote it
            # locally rather than serializing the hidden parent.
            queryset = visible.filter(id__in=roots).select_related("workspace", "team", "work_list__space").prefetch_related(
                "assignees", "assignee_allocations", "reviewers", "subtasks", "predecessor_edges",
                "list_memberships", "agent_assignments__agent",
            )
            selected_roots.extend(queryset)

        upcoming = visible_meetings(request, active_membership_for(request, workspace)).filter(starts_at__gte=timezone.now()).exclude(mom_status__in=(HomeMeeting.MomStatus.DRAFT, HomeMeeting.MomStatus.ARCHIVED)).order_by("starts_at")[:5]
        meetings.extend((meeting, workspace) for meeting in upcoming)

    priority_order = {"URGENT": 0, "HIGH": 1, "NORMAL": 2, "LOW": 3}
    if sort == "TITLE":
        selected_roots.sort(key=lambda task: (task.title.casefold(), str(task.id)))
    elif sort == "TARGET_DATE":
        selected_roots.sort(key=lambda task: (task.due_at is None, task.due_at or datetime.max.replace(tzinfo=timezone.get_current_timezone()), task.title.casefold()))
    elif sort == "PRIORITY":
        selected_roots.sort(key=lambda task: (priority_order.get(task.priority, 4), -task.updated_at.timestamp()))
    else:
        selected_roots.sort(key=lambda task: task.updated_at, reverse=True)

    root_count = len(selected_roots)
    page = selected_roots[offset:offset + limit]
    serialized = list(TaskSerializer(page, many=True, context={"request": request}).data)
    user_ids = {str(user_id) for task in page for user_id in task.assignees.values_list("id", flat=True)}
    names = {str(user.id): user.full_name or user.email for user in get_user_model().objects.filter(id__in=user_ids)}

    def add_workspace_context(rows, workspace):
        for row in rows:
            row["workspace_id"] = str(workspace.id)
            row["workspace_name"] = workspace.name
            row["workspace_time_zone"] = workspace.time_zone
            row["assignee_details"] = [{"id": str(user_id), "name": names.get(str(user_id), "Workspace member")}
                                       for user_id in row.get("assignee_ids", [])]
            add_workspace_context(row.get("subtasks", []), workspace)

    workspace_by_id = {str(row.workspace_id): row.workspace for row in memberships}
    for row, task in zip(serialized, page):
        workspace = workspace_by_id[str(task.workspace_id)]
        add_workspace_context([row], workspace)

    recent_meetings = sorted(meetings, key=lambda pair: pair[0].starts_at)[:10]
    meeting_data = []
    for meeting, workspace in recent_meetings:
        item = MeetingSerializer(meeting, context={"request": request}).data
        item["workspace_id"] = str(workspace.id)
        item["workspace_name"] = workspace.name
        meeting_data.append(item)

    return Response({
        "counts": {**aggregate_counts, "unread_inbox": HomeInboxItem.objects.filter(user=request.user, workspace=workspace, is_read=False).count()},
        "workspaces": workspace_rows,
        "count": root_count,
        "task_count": matching_task_count,
        "limit": limit,
        "offset": offset,
        "next_offset": offset + limit if offset + limit < root_count else None,
        "results": serialized,
        "recent_tasks": serialized[:6],
        "upcoming_meetings": meeting_data,
        "task_statuses": TaskStatusSerializer(HomeTaskStatus.objects.filter(workspace=workspace), many=True).data,
    })


@api_view(("GET", "PUT"))
@permission_classes((IsAuthenticated,))
def overview_task_view_preferences(request):
    scope = request.query_params.get("scope", HomeTaskViewPreference.Scope.ALL_WORKSPACES)
    if scope not in HomeTaskViewPreference.Scope.values:
        raise ValidationError({"scope": "Choose ALL_WORKSPACES or WORKSPACE."})
    workspace = active_workspace_for(request) if scope == HomeTaskViewPreference.Scope.WORKSPACE else None
    lookup = {"user": request.user, "scope": scope, "workspace": workspace}
    if request.method == "GET":
        preference = HomeTaskViewPreference.objects.filter(**lookup).first()
        return Response({"scope": scope, "configuration": preference.configuration if preference else {}, "configured": preference is not None})
    serializer = HomeTaskViewPreferenceSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    preference, _ = HomeTaskViewPreference.objects.update_or_create(
        **lookup, defaults={"configuration": serializer.validated_data["configuration"]},
    )
    return Response({"scope": scope, "configuration": preference.configuration, "configured": True, "updated_at": preference.updated_at})


@api_view(("GET", "PUT"))
@permission_classes((IsAuthenticated,))
def overview_preferences(request):
    workspace = active_workspace_for(request)
    if request.method == "GET":
        preference = HomeOverviewPreference.objects.filter(workspace=workspace, user=request.user).first()
        return Response({"widgets": preference.widgets if preference else [], "configured": preference is not None})
    serializer = HomeOverviewPreferenceSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    preference, _ = HomeOverviewPreference.objects.update_or_create(
        workspace=workspace, user=request.user, defaults={"widgets": serializer.validated_data["widgets"]},
    )
    return Response({"widgets": preference.widgets, "configured": True, "updated_at": preference.updated_at}, status=status.HTTP_200_OK)

