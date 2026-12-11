import re
from fractions import Fraction
import nh3
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from urllib.parse import urlparse

from django.utils import timezone
from django.contrib.auth import get_user_model
from django.db import transaction
from rest_framework import serializers

from apps.workspaces.context import active_membership_for, active_workspace_for
from apps.workspaces.models import Team, TeamMembership, TeamAgentMembership, WorkspaceAgent, WorkspaceMembership, WorkspaceRole
from apps.hierarchy.access import accessible_lists, can_access_scope
from apps.hierarchy.statuses import DEFAULT_STATUSES, map_status
from .access import visible_meetings, visible_task_filter
from .exceptions import TaskDependencyConflict
from .scheduling import add_dependency_buffer, add_schedule_buffer_days, add_working_minutes, workday_start_on_or_after
from .models import HomeComment, HomeInboxItem, HomeMeeting, HomeMeetingAttendee, HomeMeetingAgendaItem, HomeMeetingDecision, HomeMeetingActionItem, HomePost, HomeTask, HomeTaskAccountabilityHistory, HomeTaskStatus, HomeTaskCheckpoint, HomeTaskWorkItem, HomeTaskWorkItemComment, HomeTaskTimeEntry, HomeTaskTimer, HomeTaskFieldDefinition, HomeTaskFieldValue, HomeTaskProgressUpdate, HomeTaskReviewCycle, HomeTaskReviewDecision, HomeTaskDependency, HomeTaskDeploymentAttempt, HomeTaskScheduleRevision, MemberTaskPriority, HomeTaskAssigneeAllocation, HomeTaskAgentAssignment
from .statuses import task_status_options


class AssigneeAllocationRowSerializer(serializers.Serializer):
    user_id = serializers.UUIDField()
    allocation_percent = serializers.IntegerField(min_value=1, max_value=100)


class AssigneeAllocationsField(serializers.Field):
    def get_attribute(self, instance):
        return instance

    def to_representation(self, task):
        return [
            {"user_id": str(row.user_id), "allocation_percent": row.allocation_percent}
            for row in task.assignee_allocations.all().order_by("user_id")
        ]

    def to_internal_value(self, data):
        rows = AssigneeAllocationRowSerializer(data=data, many=True)
        rows.is_valid(raise_exception=True)
        values = rows.validated_data
        ids = [row["user_id"] for row in values]
        if len(ids) != len(set(ids)):
            raise serializers.ValidationError("Each assignee can have only one allocation.")
        total = sum(row["allocation_percent"] for row in values)
        return values


class AgentAssigneeAllocationRowSerializer(serializers.Serializer):
    agent_id = serializers.UUIDField()
    allocation_percent = serializers.IntegerField(min_value=1, max_value=100)


class AgentAssigneeAllocationsField(serializers.Field):
    def get_attribute(self, instance):
        return instance

    def to_representation(self, task):
        return [{"agent_id": str(row.agent_id), "allocation_percent": row.allocation_percent}
                for row in task.agent_assignments.all().order_by("agent_id")]

    def to_internal_value(self, data):
        rows = AgentAssigneeAllocationRowSerializer(data=data, many=True)
        rows.is_valid(raise_exception=True)
        values = rows.validated_data
        ids = [row["agent_id"] for row in values]
        if len(ids) != len(set(ids)):
            raise serializers.ValidationError("Each agent can have only one allocation.")
        return values


class TaskSerializer(serializers.ModelSerializer):
    work_list_name = serializers.CharField(source="work_list.name", read_only=True, allow_null=True)
    owner_id = serializers.UUIDField(source="owner.id", read_only=True)
    team_id = serializers.PrimaryKeyRelatedField(source="team", queryset=Team.objects.none(), allow_null=True, required=False)
    team_name = serializers.CharField(source="team.name", read_only=True, allow_null=True)
    accountable_person_id = serializers.SlugRelatedField(source="accountable_membership", slug_field="user_id", queryset=WorkspaceMembership.objects.none(), allow_null=True, required=False)
    accountable_person_name = serializers.CharField(source="accountable_membership.user.full_name", read_only=True, allow_null=True)
    accountability_source = serializers.ChoiceField(choices=HomeTask.AccountabilitySource.choices, required=False)
    assignee_ids = serializers.PrimaryKeyRelatedField(source="assignees", many=True, queryset=get_user_model().objects.none(), required=False)
    assignee_allocations = AssigneeAllocationsField(required=False)
    agent_assignee_ids = serializers.PrimaryKeyRelatedField(many=True, queryset=WorkspaceAgent.objects.none(), required=False, write_only=True)
    agent_assignee_allocations = AgentAssigneeAllocationsField(required=False)
    assigned_agents = serializers.SerializerMethodField()
    reviewer_ids = serializers.PrimaryKeyRelatedField(source="reviewers", many=True, queryset=get_user_model().objects.none(), required=False)
    dependency_ids = serializers.PrimaryKeyRelatedField(source="blocked_by", many=True, queryset=HomeTask.objects.none(), required=False)
    dependency_edges = serializers.SerializerMethodField()
    is_blocked = serializers.SerializerMethodField()
    is_waiting_buffer = serializers.SerializerMethodField()
    readiness_state = serializers.SerializerMethodField()
    ready_at = serializers.SerializerMethodField()
    forecast_start_at = serializers.SerializerMethodField()
    forecast_end_at = serializers.SerializerMethodField()
    subtasks = serializers.SerializerMethodField()
    list_ids = serializers.SerializerMethodField()
    watcher_overrides = serializers.DictField(child=serializers.ChoiceField(choices=["VIEW", "MANAGE", "EXCLUDE"]), required=False, write_only=True)
    checkpoint_titles = serializers.ListField(
        child=serializers.CharField(max_length=180), max_length=100, required=False, write_only=True,
    )

    def _visible_list_ids(self, workspace=None):
        request = self.context.get("request")
        if not request:
            return None
        workspace_key = str(workspace.id) if workspace else "active"
        cache = self.context.setdefault("accessible_list_ids_by_workspace", {})
        if workspace_key not in cache:
            cache[workspace_key] = set(accessible_lists(request, workspace=workspace).values_list("id", flat=True))
        return cache[workspace_key]
    scheduled_work_days = serializers.IntegerField(required=False, allow_null=True, min_value=1, max_value=365)
    available_statuses = serializers.SerializerMethodField()
    can_update_assigned_status = serializers.SerializerMethodField()
    source = serializers.SerializerMethodField()

    def get_source(self, obj):
        if not obj.work_list_id or not obj.workspace_id or not self.context.get("request"):
            return None
        if obj.work_list_id not in self._visible_list_ids(obj.workspace):
            return None
        from apps.project_planning.models import ProjectList
        maps = self.context.setdefault("_home_task_source_projects", {})
        if obj.workspace_id not in maps:
            maps[obj.workspace_id] = {
                list_id: {"id": str(project_id), "name": name}
                for list_id, project_id, name in ProjectList.objects.filter(
                    project__workspace_id=obj.workspace_id, project__archived_at__isnull=True,
                ).values_list("work_list_id", "project_id", "project__name")
            }
        work_list = obj.work_list
        return {"space_id": str(work_list.space_id), "space_name": work_list.space.name,
                "list_id": str(work_list.pk), "list_name": work_list.name,
                "project": maps[obj.workspace_id].get(work_list.pk)}

    class Meta:
        model = HomeTask
        fields = ("id", "owner_id", "team_id", "team_name", "accountable_person_id", "accountable_person_name", "accountability_source", "title", "description", "status", "available_statuses", "can_update_assigned_status", "completed_at", "priority", "task_type", "due_at", "scheduled_work_days", "planned_due_at", "actual_start_at", "planned_start_date", "planned_start_at", "planned_duration_minutes", "dependency_buffer_minutes", "schedule_buffer_days", "progress_percent", "time_estimate_minutes", "tags", "checklist", "watcher_overrides", "checkpoint_titles", "dependency_ids", "dependency_edges", "is_blocked", "is_waiting_buffer", "readiness_state", "ready_at", "forecast_start_at", "forecast_end_at", "assignee_ids", "assignee_allocations", "agent_assignee_ids", "agent_assignee_allocations", "assigned_agents", "reviewer_ids", "review_policy", "review_quorum", "work_list", "work_list_name", "work_group", "list_ids", "source", "parent", "subtasks", "created_at", "updated_at")
        read_only_fields = ("id", "owner_id", "completed_at", "actual_start_at", "planned_due_at", "schedule_buffer_days", "progress_percent", "created_at", "updated_at")

    def get_subtasks(self, obj):
        request = self.context.get("request")
        queryset = obj.subtasks.filter(workspace_id=obj.workspace_id, archived_at__isnull=True)
        if request:
            queryset = queryset.filter(visible_task_filter(request, workspace=obj.workspace)).distinct()
        return TaskSerializer(queryset, many=True, context=self.context).data

    def get_list_ids(self, obj):
        visible_ids = self._visible_list_ids(obj.workspace)
        ids = [str(obj.work_list_id)] if obj.work_list_id and (visible_ids is None or obj.work_list_id in visible_ids) else []
        ids.extend(str(membership.list_id) for membership in obj.list_memberships.all() if visible_ids is None or membership.list_id in visible_ids)
        return ids

    def get_assigned_agents(self, obj):
        return [{"id": str(row.agent_id), "name": row.agent.name, "kind": row.agent.kind,
                 "allocation_percent": row.allocation_percent, "state": row.agent.state}
                for row in obj.agent_assignments.select_related("agent").all()]

    def _start_dependencies(self, obj):
        edges = {edge.predecessor_id: edge for edge in obj.predecessor_edges.all()}
        for predecessor in obj.blocked_by.all():
            edge = edges.get(predecessor.pk)
            if edge is None or edge.relation_type == HomeTaskDependency.RelationType.FINISH_TO_START:
                yield predecessor, edge

    def get_is_blocked(self, obj):
        return any(self._release_at(predecessor, edge) is None for predecessor, edge in self._start_dependencies(obj))

    def get_is_waiting_buffer(self, obj):
        ready_at = self.get_ready_at(obj)
        return bool(ready_at and timezone.now() < timezone.datetime.fromisoformat(ready_at))

    def get_readiness_state(self, obj):
        if self.get_is_blocked(obj):
            current = next((item for item in task_status_options(obj.work_list, obj.workspace) if item["code"] == obj.status), None)
            is_waiting_state = current and any(word in f"{current['code']} {current['name']}".casefold() for word in ("block", "wait", "hold"))
            if current and current["category"] == "ACTIVE" and not is_waiting_state:
                return "CONFLICT"
            return "WAITING_DEPENDENCY"
        if self.get_is_waiting_buffer(obj):
            current = next((item for item in task_status_options(obj.work_list, obj.workspace) if item["code"] == obj.status), None)
            is_waiting_state = current and any(word in f"{current['code']} {current['name']}".casefold() for word in ("block", "wait", "hold"))
            if current and current["category"] == "ACTIVE" and not is_waiting_state:
                return "CONFLICT"
            return "WAITING_BUFFER"
        return "READY"

    def get_dependency_edges(self, obj):
        return [{
            "id": str(edge.id),
            "predecessor_id": str(edge.predecessor_id),
            "relation_type": edge.relation_type,
            "release_condition": edge.release_condition,
            "buffer_override_minutes": edge.buffer_override_minutes,
            "position": edge.position,
        } for edge in obj.predecessor_edges.all()]

    @classmethod
    def _edge_release_at(cls, edge):
        predecessor = edge.predecessor
        if edge.release_condition == HomeTaskDependency.ReleaseCondition.COMPLETE:
            if not cls._is_task_complete(predecessor):
                return None
            return predecessor.completed_at or predecessor.updated_at
        if edge.release_condition == HomeTaskDependency.ReleaseCondition.APPROVED:
            cycle = predecessor.review_cycles.order_by("-created_at").first()
            return cycle.closed_at if cycle and cycle.state == HomeTaskReviewCycle.State.APPROVED else None
        attempt = predecessor.deployment_attempts.order_by("-attempted_at", "-id").first()
        return attempt.attempted_at if attempt and attempt.outcome == HomeTaskDeploymentAttempt.Outcome.SUCCEEDED else None

    def get_ready_at(self, obj):
        eligible = []
        for predecessor, edge in self._start_dependencies(obj):
            released_at = self._release_at(predecessor, edge)
            if released_at is None:
                return None
            lag = edge.buffer_override_minutes if edge and edge.buffer_override_minutes is not None else obj.dependency_buffer_minutes
            eligible.append(add_dependency_buffer(released_at, lag, obj.workspace))
        return max(eligible).isoformat() if eligible else None

    def get_forecast_start_at(self, obj):
        start = self._forecast_start(obj, set())
        return start.isoformat() if start else None

    def _forecast_start(self, obj, visiting):
        """Project a task from its plan and recursively forecastable predecessors."""
        if obj.pk in visiting:
            return None
        cache = self.context.setdefault("_task_forecast_cache", {})
        cache_key = (obj.pk, "start")
        if cache_key in cache:
            return cache[cache_key]
        visiting.add(obj.pk)
        start = obj.actual_start_at if obj.actual_start_at and obj.scheduled_work_days else (workday_start_on_or_after(obj.planned_start_date, obj.workspace) if obj.planned_start_date else obj.planned_start_at)
        dependency_times = []
        for predecessor, edge in self._start_dependencies(obj):
            released = self._release_at(predecessor, edge)
            if released is None:
                released = self._forecast_finish(predecessor, visiting)
            if released is None:
                visiting.remove(obj.pk)
                cache[cache_key] = None
                return None
            lag = edge.buffer_override_minutes if edge and edge.buffer_override_minutes is not None else obj.dependency_buffer_minutes
            dependency_times.append(add_dependency_buffer(released, lag, obj.workspace))
        if dependency_times:
            dependency_start = max(dependency_times)
            if start is None or dependency_start > start:
                start = dependency_start
        visiting.remove(obj.pk)
        cache[cache_key] = start
        return start

    def _forecast_finish(self, obj, visiting):
        cache = self.context.setdefault("_task_forecast_cache", {})
        cache_key = (obj.pk, "finish")
        if cache_key in cache:
            return cache[cache_key]
        if obj.planned_duration_minutes is None:
            start = self._forecast_start(obj, visiting)
            if obj.due_at and start:
                finish = max(obj.due_at, start)
            else:
                finish = obj.due_at
        else:
            start = self._forecast_start(obj, visiting)
            finish = add_working_minutes(start, obj.planned_duration_minutes, obj.workspace) if start else obj.due_at
            if start and obj.schedule_buffer_days:
                finish = add_schedule_buffer_days(finish, obj.schedule_buffer_days, obj.workspace)
                if obj.due_at:
                    finish = max(finish, obj.due_at)
        finish_edges = [edge for edge in obj.predecessor_edges.select_related("predecessor")
                        if edge.relation_type == HomeTaskDependency.RelationType.FINISH_TO_FINISH]
        if finish_edges and obj.pk not in visiting:
            visiting.add(obj.pk)
            for edge in finish_edges:
                ready = self._edge_release_at(edge) or self._forecast_finish(edge.predecessor, visiting)
                if ready is None:
                    finish = None
                    break
                lag = edge.buffer_override_minutes if edge.buffer_override_minutes is not None else obj.dependency_buffer_minutes
                ready = add_dependency_buffer(ready, lag, obj.workspace)
                finish = max(finish, ready) if finish else ready
            visiting.remove(obj.pk)
        cache[cache_key] = finish
        return finish

    def get_forecast_end_at(self, obj):
        finish = self._forecast_finish(obj, set())
        return finish.isoformat() if finish else None

    @staticmethod
    def _is_task_complete(task):
        return bool(task.completed_at) or any(option["code"] == task.status and option["category"] in ("DONE", "CLOSED") for option in task_status_options(task.work_list, task.workspace))

    def get_can_update_assigned_status(self, obj):
        from .access import may_update_assigned_status
        request = self.context.get("request")
        if not request or not request.user.is_authenticated:
            return False
        if not any(user.pk == request.user.pk for user in obj.assignees.all()):
            return False
        members = getattr(self, "_assigned_status_members", {})
        if obj.workspace_id not in members:
            members[obj.workspace_id] = WorkspaceMembership.objects.filter(
                user=request.user, workspace_id=obj.workspace_id, state=WorkspaceMembership.State.ACTIVE,
            ).first()
            self._assigned_status_members = members
        return may_update_assigned_status(request, members[obj.workspace_id], obj)

    def get_available_statuses(self, obj):
        cache = self.context.setdefault("status_options_by_list", {})
        visible_ids = self._visible_list_ids()
        if visible_ids is not None and obj.work_list_id and obj.work_list_id not in visible_ids:
            return DEFAULT_STATUSES
        key = obj.work_list_id or obj.workspace_id
        if key not in cache:
            cache[key] = task_status_options(obj.work_list, obj.workspace)
        return cache[key]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        children = data.get("subtasks", ())
        # Use the same visible children already returned by this serializer; private
        # or archived work must neither affect the denominator nor disclose progress.
        precise = self.context.setdefault("_task_rollup_progress", {})
        status = next((item for item in data["available_statuses"] if item["code"] == instance.status), None)
        complete = status["category"] in ("DONE", "CLOSED") if status else bool(instance.completed_at)
        score = Fraction(instance.progress_percent)
        if children:
            checkpoints = list(instance.work_items.values_list("is_completed", flat=True))
            done = sum(checkpoints)
            data["progress_breakdown"] = {"checkpoints": len(checkpoints), "completed_checkpoints": done, "subtasks": len(children)}
            score = (done * 100 + sum(precise[str(child["id"])] for child in children)) / (len(checkpoints) + len(children))
            # Round only for display; ancestors use the exact child contribution.
            data["progress_percent"] = int(score + Fraction(1, 2))
        precise[str(instance.pk)] = Fraction(100) if complete else score
        request = self.context.get("request")
        related_ids = list(data.get("dependency_ids", []))
        if data.get("parent"):
            related_ids.append(data["parent"])
        if request and related_ids:
            visible = {str(pk) for pk in HomeTask.objects.filter(
                visible_task_filter(request, workspace=instance.workspace), workspace=instance.workspace,
                archived_at__isnull=True, pk__in=related_ids,
            ).values_list("pk", flat=True)}
            data["dependency_ids"] = [pk for pk in data["dependency_ids"] if str(pk) in visible]
            data["dependency_edges"] = [edge for edge in data["dependency_edges"] if edge["predecessor_id"] in visible]
            if data.get("parent") and str(data["parent"]) not in visible:
                data["parent"] = None
        visible_ids = self._visible_list_ids(instance.workspace)
        if visible_ids is not None and instance.work_list_id and instance.work_list_id not in visible_ids:
            data["work_list"] = None
            data["work_list_name"] = None
            data["work_group"] = None
        if request:
            memberships = self.context.setdefault("_task_serializer_memberships", {})
            if instance.workspace_id not in memberships:
                memberships[instance.workspace_id] = (
                    active_membership_for(request, instance.workspace, required=False) if instance.workspace_id else None
                )
            membership = memberships[instance.workspace_id]
            if membership and membership.work_role == WorkspaceRole.Preset.DEVELOPER:
                own_teams = self.context.setdefault("_developer_own_teams", {})
                if instance.workspace_id not in own_teams:
                    own_teams[instance.workspace_id] = set(membership.teams.values_list("id", flat=True))
                data["visible_collaboration_team_ids"] = [
                    str(share.team_id) for share in instance.team_shares.all()
                    if share.team_id in own_teams[instance.workspace_id]
                ]
        return data

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        request = self.context.get("request")
        if request:
            workspace = active_workspace_for(request)
            self.fields["team_id"].queryset = Team.objects.filter(workspace=workspace)
            self.fields["accountable_person_id"].queryset = WorkspaceMembership.objects.filter(workspace=workspace, state=WorkspaceMembership.State.ACTIVE).select_related("user")
            self.fields["agent_assignee_ids"].child_relation.queryset = WorkspaceAgent.objects.filter(workspace=workspace, state=WorkspaceAgent.State.ACTIVE)
            if "assignee_ids" in self.fields:
                workspace_users = get_user_model().objects.filter(
                    workspace_memberships__workspace=workspace,
                    workspace_memberships__state=WorkspaceMembership.State.ACTIVE,
                ).distinct()
                self.fields["assignee_ids"].child_relation.queryset = workspace_users
                self.fields["reviewer_ids"].child_relation.queryset = workspace_users
                self.fields["dependency_ids"].child_relation.queryset = HomeTask.objects.filter(visible_task_filter(request), workspace=workspace, archived_at__isnull=True).distinct()

    @transaction.atomic
    def create(self, validated_data):
        watcher_overrides = validated_data.pop("watcher_overrides", {})
        checkpoint_titles = validated_data.pop("checkpoint_titles", [])
        accountability_explicit = "accountable_membership" in validated_data
        requested_accountable = validated_data.get("accountable_membership")
        requested_source = validated_data.get("accountability_source")
        validated_data.pop("accountable_membership", None)
        validated_data.pop("accountability_source", None)
        allocations = validated_data.pop("assignee_allocations", None)
        agent_ids = validated_data.pop("agent_assignee_ids", [])
        agent_allocations = validated_data.pop("agent_assignee_allocations", None)
        task = super().create(validated_data)
        if watcher_overrides:
            from .watching import save_task_watcher_overrides
            save_task_watcher_overrides(self.context["request"], task, watcher_overrides)
        self._save_assignee_allocations(task, allocations)
        self._save_agent_assignments(task, agent_ids, agent_allocations)
        self._apply_accountability(task, requested_accountable, requested_source, explicit=accountability_explicit or requested_source is not None, assignment_changed=True, reason="TASK_CREATED")
        checkpoint_count = len(checkpoint_titles)
        if checkpoint_count:
            weight, remainder = divmod(100, checkpoint_count)
            HomeTaskWorkItem.objects.bulk_create([
                HomeTaskWorkItem(task=task, title=title, sequence=index + 1,
                                 weight_percent=weight + int(index < remainder))
                for index, title in enumerate(checkpoint_titles)
            ])
        for predecessor in task.blocked_by.all():
            HomeTaskDependency.objects.get_or_create(predecessor=predecessor, successor=task)
        from .task_assignment_email import notify_new_assignees
        notify_new_assignees(task, set(task.assignees.values_list("pk", flat=True)))
        return task

    @transaction.atomic
    def update(self, instance, validated_data):
        accountability_explicit = "accountable_membership" in validated_data
        requested_accountable = validated_data.get("accountable_membership")
        requested_source = validated_data.get("accountability_source")
        validated_data.pop("accountable_membership", None)
        validated_data.pop("accountability_source", None)
        dependencies_changed = "blocked_by" in validated_data
        assignees_changed = "assignees" in validated_data
        if assignees_changed:
            HomeTask.objects.select_for_update(of=("self",)).only("pk").get(pk=instance.pk)
        previous_assignee_ids = set(instance.assignees.values_list("id", flat=True)) if assignees_changed else set()
        allocations = validated_data.pop("assignee_allocations", None)
        agents_changed = "agent_assignee_ids" in validated_data
        agent_ids = validated_data.pop("agent_assignee_ids", None)
        agent_allocations = validated_data.pop("agent_assignee_allocations", None)
        task = super().update(instance, validated_data)
        if allocations is not None or assignees_changed:
            self._save_assignee_allocations(task, allocations)
        if agents_changed or agent_allocations is not None:
            self._save_agent_assignments(task, agent_ids if agents_changed else None, agent_allocations)
        current_assignee_ids = set(task.assignees.values_list("id", flat=True)) if assignees_changed else set()
        assignment_changed = assignees_changed and previous_assignee_ids != current_assignee_ids
        self._apply_accountability(
            task, requested_accountable, requested_source,
            explicit=accountability_explicit or requested_source is not None,
            assignment_changed=assignment_changed,
            reason="MANUAL_OVERRIDE" if accountability_explicit or requested_source is not None else "ASSIGNEE_CHANGED",
        )
        if dependencies_changed:
            predecessor_ids = list(task.blocked_by.values_list("id", flat=True))
            task.predecessor_edges.exclude(predecessor_id__in=predecessor_ids).delete()
            for predecessor in task.blocked_by.all():
                HomeTaskDependency.objects.get_or_create(predecessor=predecessor, successor=task)
        if assignment_changed:
            from .task_assignment_email import notify_new_assignees
            notify_new_assignees(task, current_assignee_ids - previous_assignee_ids)
        return task

    def _apply_accountability(self, task, requested_membership, requested_source, *, explicit, assignment_changed, reason):
        previous = task.accountable_membership
        previous_source = task.accountability_source

        if requested_source == HomeTask.AccountabilitySource.MANUAL:
            if requested_membership is None:
                raise serializers.ValidationError({"accountable_person_id": "Choose an accountable person for a manual override."})
            current, source = requested_membership, HomeTask.AccountabilitySource.MANUAL
        elif requested_source == HomeTask.AccountabilitySource.NONE:
            if task.assignees.exists():
                raise serializers.ValidationError({"accountable_person_id": "Assigned tasks need an accountable person. Choose a reporting manager or a manual override."})
            current, source = None, HomeTask.AccountabilitySource.NONE
        elif explicit and requested_membership is not None:
            current, source = requested_membership, HomeTask.AccountabilitySource.MANUAL
        elif requested_source == HomeTask.AccountabilitySource.MANAGER or explicit or (assignment_changed and previous_source != HomeTask.AccountabilitySource.MANUAL):
            assignee_ids = list(task.assignees.values_list("id", flat=True))
            if not assignee_ids:
                current, source = None, HomeTask.AccountabilitySource.NONE
            else:
                memberships = list(WorkspaceMembership.objects.filter(
                    workspace=task.workspace, user_id__in=assignee_ids,
                    state=WorkspaceMembership.State.ACTIVE,
                ).select_related("manager__user", "manager_agent"))
                if len(memberships) != len(assignee_ids):
                    raise serializers.ValidationError({"assignee_ids": "Every assignee must be an active member of this workspace."})
                managers = [row.manager for row in memberships]
                if any(
                    row.manager_agent_id
                    or row.manager_id is None
                    or row.manager.state != WorkspaceMembership.State.ACTIVE
                    for row in memberships
                ):
                    raise serializers.ValidationError({
                        "accountable_person_id": "At least one assignee has no human reporting manager. Assign a reporting manager or choose an accountable person manually."
                    })
                manager_ids = {row.pk for row in managers}
                if len(manager_ids) != 1:
                    raise serializers.ValidationError({
                        "accountable_person_id": "Assignees have different reporting managers. Choose one accountable person manually."
                    })
                current, source = managers[0], HomeTask.AccountabilitySource.MANAGER
        else:
            return

        if current and (current.workspace_id != task.workspace_id or current.state != WorkspaceMembership.State.ACTIVE):
            raise serializers.ValidationError({"accountable_person_id": "Choose an active accountable person from this workspace."})
        if previous and current and previous.pk == current.pk and previous_source == source:
            return
        if previous is None and current is None and previous_source == source:
            return

        task.accountable_membership = current
        task.accountability_source = source
        task.save(update_fields=("accountable_membership", "accountability_source", "updated_at"))
        actor = self.context.get("request").user if self.context.get("request") else None
        HomeTaskAccountabilityHistory.objects.create(
            task=task,
            previous_membership=previous,
            accountable_membership=current,
            previous_name_snapshot=(previous.user.full_name or previous.user.email) if previous else "",
            accountable_name_snapshot=(current.user.full_name or current.user.email) if current else "",
            source=source,
            reason=reason,
            actor=actor,
        )

    @staticmethod
    def _validate_assignment_reporting_line(actor_id, workspace, added_ids):
        # The reporting chain belongs to the task's destination workspace, not
        # the project or team the composer happened to start from.
        members = WorkspaceMembership.objects.filter(
            workspace=workspace, state=WorkspaceMembership.State.ACTIVE, user__is_active=True,
        ).order_by()
        node = members.filter(user_id=actor_id).values_list("pk", "user_id", "manager_id").first()
        seen = set()
        # Do not block self-assignment if the directory already has a cycle.
        while node and node[0] not in seen:
            member_id, user_id, manager_id = node
            seen.add(member_id)
            if user_id != actor_id and user_id in added_ids:
                raise serializers.ValidationError({
                    "assignee_ids": "You cannot assign a task to someone above you in this workspace's reporting line.",
                })
            node = members.filter(pk=manager_id).values_list("pk", "user_id", "manager_id").first() if manager_id else None

    @staticmethod
    def _save_assignee_allocations(task, allocations):
        assigned_ids = set(task.assignees.values_list("id", flat=True))
        if allocations is None:
            count = len(assigned_ids)
            base, remainder = divmod(100, count) if count else (0, 0)
            allocations = [
                {"user_id": user_id, "allocation_percent": base + (index < remainder)}
                for index, user_id in enumerate(sorted(assigned_ids, key=str))
            ]
        allocation_ids = {row["user_id"] for row in allocations}
        if allocation_ids != assigned_ids:
            raise serializers.ValidationError({"assignee_allocations": "Add an allocation for every selected assignee."})
        HomeTaskAssigneeAllocation.objects.filter(task=task).exclude(user_id__in=assigned_ids).delete()
        for row in allocations:
            HomeTaskAssigneeAllocation.objects.update_or_create(
                task=task,
                user_id=row["user_id"],
                defaults={"allocation_percent": row["allocation_percent"]},
            )

    @staticmethod
    def _save_agent_assignments(task, agents, allocations):
        existing = {row.agent_id for row in task.agent_assignments.all()}
        selected = {agent.pk for agent in agents} if agents is not None else existing
        if allocations is None:
            allocations = [{"agent_id": agent_id, "allocation_percent": 100 if not task.assignees.exists() and len(selected) == 1 else 1}
                           for agent_id in sorted(selected, key=str)]
            if selected and not task.assignees.exists() and len(selected) > 1:
                base, rem = divmod(100, len(selected))
                allocations = [{"agent_id": agent_id, "allocation_percent": base + (index < rem)} for index, agent_id in enumerate(sorted(selected, key=str))]
        if {row["agent_id"] for row in allocations} != selected:
            raise serializers.ValidationError({"agent_assignee_allocations": "Provide one allocation for every selected agent."})
        users_total = sum(task.assignee_allocations.values_list("allocation_percent", flat=True))
        agents_total = sum(row["allocation_percent"] for row in allocations)
        if selected and task.assignees.exists() and users_total + agents_total != 100:
            raise serializers.ValidationError({"agent_assignee_allocations": "Human and agent allocations together must total 100%."})
        if selected and not task.assignees.exists() and agents_total != 100:
            raise serializers.ValidationError({"agent_assignee_allocations": "Agent allocations must total 100%."})
        task.agent_assignments.exclude(agent_id__in=selected).delete()
        for row in allocations:
            HomeTaskAgentAssignment.objects.update_or_create(task=task, agent_id=row["agent_id"], defaults={"allocation_percent": row["allocation_percent"]})

    def validate_tags(self, value):
        if not isinstance(value, list) or any(not isinstance(tag, str) or not tag.strip() or len(tag) > 40 for tag in value):
            raise serializers.ValidationError("Tags must be a list of non-empty labels up to 40 characters.")
        return list(dict.fromkeys(tag.strip() for tag in value))

    def validate_checklist(self, value):
        if not isinstance(value, list) or any(not isinstance(item, dict) or not isinstance(item.get("text"), str) or not item["text"].strip() or not isinstance(item.get("done", False), bool) for item in value):
            raise serializers.ValidationError("Checklist entries need a text label and optional boolean done state.")
        return [{"text": item["text"].strip(), "done": item.get("done", False)} for item in value]

    def validate_dependency_ids(self, value):
        if self.instance and self.instance in value:
            raise serializers.ValidationError("A task cannot depend on itself.")
        if self.instance:
            pending = list(value)
            seen = set()
            while pending:
                item = pending.pop()
                if item.pk == self.instance.pk:
                    raise serializers.ValidationError("Task dependencies cannot create a cycle.")
                if item.pk not in seen:
                    seen.add(item.pk)
                    pending.extend(item.blocked_by.all())
        return value

    def validate_parent(self, value):
        request = self.context["request"]
        if value and (value.workspace_id != active_workspace_for(request).id or not HomeTask.objects.filter(visible_task_filter(request), pk=value.pk, archived_at__isnull=True).exists()):
            raise serializers.ValidationError("Parent task is not accessible.")
        if value and self.instance:
            if value.pk == self.instance.pk:
                raise serializers.ValidationError("A task cannot be its own parent.")
            ancestor = value
            seen = set()
            while ancestor and ancestor.pk not in seen:
                if ancestor.pk == self.instance.pk:
                    raise serializers.ValidationError("A task cannot be moved beneath one of its subtasks.")
                seen.add(ancestor.pk)
                ancestor = ancestor.parent
        return value

    def validate(self, attrs):
        request = self.context["request"]
        workspace = active_workspace_for(request)
        if attrs.get("assignees"):
            added_ids = {user.pk for user in attrs["assignees"]}
            if self.instance:
                added_ids.difference_update(self.instance.assignees.values_list("pk", flat=True))
            if added_ids:
                self._validate_assignment_reporting_line(request.user.pk, workspace, added_ids)
        existing_days = getattr(self.instance, "scheduled_work_days", None)
        days = attrs.get("scheduled_work_days", existing_days)
        if existing_days and not days:
            raise serializers.ValidationError({"scheduled_work_days": "This task already uses a workday schedule."})
        if days:
            previous_start = getattr(self.instance, "planned_start_date", None)
            start_date = attrs.get("planned_start_date", previous_start)
            if not start_date:
                raise serializers.ValidationError({"planned_start_date": "Choose a planned start date."})
            changed = days != existing_days or start_date != previous_start
            if changed and getattr(self.instance, "actual_start_at", None):
                raise serializers.ValidationError({"scheduled_work_days": "The workday plan cannot be changed after work starts."})
            for field in ("due_at", "planned_start_at", "planned_duration_minutes", "time_estimate_minutes"):
                attrs.pop(field, None)
            if changed:
                date_time = timezone.datetime.combine
                shift = int((date_time(start_date, workspace.workday_end) - date_time(start_date, workspace.workday_start)).total_seconds() // 60)
                if shift <= 0 or not workspace.work_days:
                    raise serializers.ValidationError({"scheduled_work_days": "Configure valid business days and hours in Workspace Settings."})
                start_at = workday_start_on_or_after(start_date, workspace)
                minutes = days * shift
                due = add_working_minutes(start_at, minutes, workspace)
                attrs.update(planned_start_at=start_at, planned_duration_minutes=minutes,
                             time_estimate_minutes=minutes, planned_due_at=due,
                             due_at=add_schedule_buffer_days(due, getattr(self.instance, "schedule_buffer_days", 0), workspace))
        team = attrs.get("team", getattr(self.instance, "team", None))
        if team and team.workspace_id != workspace.id:
            raise serializers.ValidationError({"team_id": "Choose a team in the active workspace."})
        if "assignee_allocations" in attrs:
            assignees = attrs.get("assignees", self.instance.assignees.all() if self.instance else [])
            selected_ids = {user.id for user in assignees}
            allocation_ids = {row["user_id"] for row in attrs["assignee_allocations"]}
            if selected_ids != allocation_ids:
                raise serializers.ValidationError({"assignee_allocations": "Provide exactly one allocation for every selected assignee."})
        assignees = attrs.get("assignees", self.instance.assignees.all() if self.instance else [])
        agent_ids = attrs.get("agent_assignee_ids", [row.agent for row in self.instance.agent_assignments.select_related("agent").all()] if self.instance else [])
        allocations = attrs.get("assignee_allocations")
        agent_allocations = attrs.get("agent_assignee_allocations")
        if allocations is not None and not agent_ids and sum(row["allocation_percent"] for row in allocations) != (100 if assignees else 0):
            raise serializers.ValidationError({"assignee_allocations": "Assignee allocations must total 100%."})
        if agent_allocations is not None and {row["agent_id"] for row in agent_allocations} != {agent.pk for agent in agent_ids}:
            raise serializers.ValidationError({"agent_assignee_allocations": "Provide exactly one allocation for every selected agent."})
        if agent_ids:
            user_total = (sum(row["allocation_percent"] for row in allocations) if allocations is not None
                          else sum(self.instance.assignee_allocations.values_list("allocation_percent", flat=True)) if self.instance else (100 if assignees else 0))
            agent_total = (sum(row["allocation_percent"] for row in agent_allocations) if agent_allocations is not None
                           else sum(self.instance.agent_assignments.values_list("allocation_percent", flat=True)) if self.instance else (100 if not assignees and len(agent_ids) == 1 else 0))
            if agent_allocations is None and self.instance is None and not assignees and len(agent_ids) > 1:
                agent_total = 100
            if user_total + agent_total != 100:
                raise serializers.ValidationError({"agent_assignee_allocations": "Human and agent allocations together must total 100%."})
        if team and any(field in attrs for field in ("team", "assignees", "reviewers", "agent_assignee_ids")):
            team_user_ids = set(TeamMembership.objects.filter(
                team=team,
                membership__state=WorkspaceMembership.State.ACTIVE,
            ).values_list("membership__user_id", flat=True))
            assignees = attrs.get("assignees", self.instance.assignees.all() if self.instance else [])
            reviewers = attrs.get("reviewers", self.instance.reviewers.all() if self.instance else [])
            if any(user.id not in team_user_ids for user in assignees):
                raise serializers.ValidationError({"assignee_ids": "Every assignee on a team task must be an active member of that team."})
            if any(user.id not in team_user_ids for user in reviewers):
                raise serializers.ValidationError({"reviewer_ids": "Every reviewer on a team task must be an active member of that team."})
            team_agent_ids = set(TeamAgentMembership.objects.filter(team=team, agent__workspace=workspace, agent__state=WorkspaceAgent.State.ACTIVE).values_list("agent_id", flat=True))
            if any(agent.pk not in team_agent_ids for agent in agent_ids):
                raise serializers.ValidationError({"agent_assignee_ids": "Every agent assigned to a team task must be active and a member of that team."})
        elif agent_ids and any(agent.workspace_id != workspace.id or agent.state != WorkspaceAgent.State.ACTIVE for agent in agent_ids):
            raise serializers.ValidationError({"agent_assignee_ids": "Choose active agents in the current workspace."})
        work_list = attrs.get("work_list", getattr(self.instance, "work_list", None))
        # A project subtree must not be smuggled in via legacy parent/task forms.
        from apps.project_planning.models import ProjectList
        parent = attrs.get("parent", getattr(self.instance, "parent", None))
        if parent:
            bindings = dict(ProjectList.objects.filter(work_list_id__in=[parent.work_list_id, work_list.id if work_list else None]).values_list("work_list_id", "project_id"))
            parent_project = bindings.get(parent.work_list_id)
            child_project = bindings.get(work_list.id) if work_list else None
            if (parent_project or child_project) and parent_project != child_project:
                raise serializers.ValidationError({"parent": "Parent and subtask must be in the same project."})
        work_group = attrs.get("work_group", getattr(self.instance, "work_group", None))
        if work_list and (work_list.space.workspace_id != workspace.id or work_list.archived_at or work_list.space.archived_at):
            raise serializers.ValidationError({"work_list": "Choose an active list in this workspace."})
        if work_list and (not self.instance or "work_list" in attrs) and not can_access_scope(self.context["request"], work_list, write=True):
            raise serializers.ValidationError({"work_list": "You cannot edit this List."})
        if "blocked_by" in attrs:
            from apps.project_planning.models import ProjectList
            dependencies = attrs["blocked_by"]
            related_lists = [item.work_list_id for item in dependencies]
            if work_list:
                related_lists.append(work_list.id)
            bound = dict(ProjectList.objects.filter(work_list_id__in=related_lists).values_list("work_list_id", "project_id"))
            source_project = bound.get(work_list.id) if work_list else None
            if any((source_project or bound.get(item.work_list_id)) and bound.get(item.work_list_id) != source_project for item in dependencies):
                raise serializers.ValidationError({"dependency_ids": "Project dependencies cannot cross project boundaries."})
        if work_group and (not work_list or work_group.list_id != work_list.id or work_group.archived_at):
            raise serializers.ValidationError({"work_group": "Choose an active group in the selected list."})
        options = task_status_options(work_list, workspace)
        review_policy = attrs.get("review_policy", getattr(self.instance, "review_policy", HomeTask.ReviewPolicy.NONE))
        reviewers = attrs.get("reviewers", self.instance.reviewers.all() if self.instance else [])
        reviewer_count = len(reviewers)
        quorum = attrs.get("review_quorum", getattr(self.instance, "review_quorum", 1))
        if review_policy != HomeTask.ReviewPolicy.NONE and not reviewer_count:
            raise serializers.ValidationError({"reviewer_ids": "Choose at least one reviewer when review is required."})
        if review_policy == HomeTask.ReviewPolicy.QUORUM and (quorum < 1 or quorum > reviewer_count):
            raise serializers.ValidationError({"review_quorum": "Quorum must be between one and the number of selected reviewers."})
        explicit_status = "status" in attrs
        status_code = attrs.get("status", getattr(self.instance, "status", HomeTask.Status.TODO))
        if self.instance and work_list != self.instance.work_list and not explicit_status:
            status_code = map_status(status_code, task_status_options(self.instance.work_list, workspace), options)
            attrs["status"] = status_code
        if not self.instance and not explicit_status and status_code not in {item["code"] for item in options}:
            status_code = map_status(status_code, DEFAULT_STATUSES, options)
            attrs["status"] = status_code
        if self.instance and explicit_status and status_code != self.instance.status and not assignees:
            raise serializers.ValidationError({"status": "Assign a person before changing the task status."})
        # The built-in Assigned state follows actual people, not the task creator or team.
        if status_code in (HomeTask.Status.TODO, HomeTask.Status.ASSIGNED):
            effective_code = HomeTask.Status.ASSIGNED if assignees else HomeTask.Status.TODO
            if status_code != effective_code:
                status_code = effective_code
                attrs["status"] = status_code
        if status_code not in {item["code"] for item in options}:
            if work_list or not HomeTaskStatus.objects.filter(workspace=workspace, name=status_code).exists():
                raise serializers.ValidationError({"status": "Choose a status available in the selected List."})
        target_status = next((item for item in options if item["code"] == status_code), None)
        if "watcher_overrides" in attrs and self.instance:
            raise serializers.ValidationError({"watcher_overrides": "Use Teams → Watchers to edit grants for existing tasks."})
        if "checkpoint_titles" in attrs:
            if self.instance:
                raise serializers.ValidationError({"checkpoint_titles": "Add checkpoints at task creation or edit the existing work plan."})
            if attrs["checkpoint_titles"] and target_status and target_status["category"] in ("DONE", "CLOSED"):
                raise serializers.ValidationError({"status": "Create the task in an open status to start tracking checkpoints."})
        if self.instance and target_status and target_status["category"] in ("DONE", "CLOSED") and self.instance.work_items.exists():
            work_items = self.instance.work_items.all()
            planned_weight = sum(work_items.values_list("weight_percent", flat=True))
            completed_weight = sum(work_items.filter(is_completed=True).values_list("weight_percent", flat=True))
            if planned_weight != 100 or completed_weight != 100:
                raise serializers.ValidationError({"status": "Complete a weighted work plan totaling 100% before closing this task."})
        if "status" in attrs and target_status and target_status["category"] in ("DONE", "CLOSED") and review_policy != HomeTask.ReviewPolicy.NONE:
            latest_review = self.instance.review_cycles.first() if self.instance else None
            if not latest_review or latest_review.state != HomeTaskReviewCycle.State.APPROVED:
                raise serializers.ValidationError({"status": "Complete the configured review cycle before closing this task."})
        proposed_dependencies = attrs.get("blocked_by", self.instance.blocked_by.all() if self.instance else [])
        if "status" in attrs:
            target = next((item for item in options if item["code"] == status_code), None)
            is_waiting_state = target and any(word in f"{target['code']} {target['name']}".casefold() for word in ("block", "wait", "hold"))
            current = next((item for item in options if item["code"] == getattr(self.instance, "status", None)), None)
            entering_work = target and target["category"] in ("ACTIVE", "DONE", "CLOSED") and (
                not current or current["category"] not in ("ACTIVE", "DONE", "CLOSED")
                or status_code != getattr(self.instance, "status", None)
            )
            if entering_work and not (target["category"] == "ACTIVE" and is_waiting_state):
                edges = {edge.predecessor_id: edge for edge in self.instance.predecessor_edges.all()} if self.instance else {}
                if self.instance and "blocked_by" in attrs:
                    edges = {edge.predecessor_id: edge for edge in self.instance.predecessor_edges.all() if edge.predecessor_id in {task.pk for task in proposed_dependencies}}
                now = timezone.now()
                latest_eligible = None
                blocking_predecessors = []
                for predecessor in proposed_dependencies:
                    edge = edges.get(predecessor.pk)
                    if edge and (edge.relation_type == HomeTaskDependency.RelationType.INFORMATIONAL or (
                        edge.relation_type == HomeTaskDependency.RelationType.FINISH_TO_FINISH
                        and target["category"] == "ACTIVE"
                    )):
                        continue
                    released_at = self._release_at(predecessor, edge)
                    if released_at is None:
                        release_condition = edge.release_condition if edge else HomeTaskDependency.ReleaseCondition.COMPLETE
                        required_action = {
                            HomeTaskDependency.ReleaseCondition.COMPLETE: "Complete this task",
                            HomeTaskDependency.ReleaseCondition.APPROVED: "Approve this task",
                            HomeTaskDependency.ReleaseCondition.DEPLOYED: "Record a successful deployment",
                        }[release_condition]
                        blocking_predecessors.append({
                            "id": str(predecessor.id),
                            "title": predecessor.title,
                            "status": predecessor.status,
                            "release_condition": release_condition,
                            "required_action": required_action,
                        })
                        continue
                    buffer_minutes = (edge.buffer_override_minutes if edge and edge.buffer_override_minutes is not None else attrs.get("dependency_buffer_minutes", getattr(self.instance, "dependency_buffer_minutes", 0)))
                    eligible_at = add_dependency_buffer(released_at, buffer_minutes, workspace)
                    latest_eligible = max(latest_eligible, eligible_at) if latest_eligible else eligible_at
                if blocking_predecessors:
                    raise TaskDependencyConflict({
                        "detail": "Complete the required dependency steps before moving this task forward.",
                        "blocked_by": blocking_predecessors,
                    }, code="TASK_BLOCKED_BY_DEPENDENCY")
                if latest_eligible and latest_eligible > now:
                    raise TaskDependencyConflict(f"The dependency buffer ends at {latest_eligible.isoformat()}.", code="TASK_BUFFER_NOT_ELAPSED")
        return attrs

    @classmethod
    def _release_at(cls, predecessor, edge):
        if edge and edge.release_condition == HomeTaskDependency.ReleaseCondition.APPROVED:
            cycle = predecessor.review_cycles.order_by("-created_at").first()
            return cycle.closed_at if cycle and cycle.state == HomeTaskReviewCycle.State.APPROVED else None
        if edge and edge.release_condition == HomeTaskDependency.ReleaseCondition.DEPLOYED:
            attempt = predecessor.deployment_attempts.order_by("-attempted_at", "-id").first()
            return attempt.attempted_at if attempt and attempt.outcome == HomeTaskDeploymentAttempt.Outcome.SUCCEEDED else None
        if not cls._is_task_complete(predecessor):
            return None
        return predecessor.completed_at or predecessor.updated_at


def require_task_progress_ready(task):
    """Reject progress mutations until all dependency release conditions and buffers pass."""
    serializer = TaskSerializer()
    if serializer.get_is_blocked(task):
        raise TaskDependencyConflict(
            "This task cannot record progress until every predecessor release condition is satisfied.",
            code="TASK_BLOCKED_BY_DEPENDENCY",
        )
    ready_at = serializer.get_ready_at(task)
    if ready_at:
        eligible_at = timezone.datetime.fromisoformat(ready_at)
        if eligible_at > timezone.now():
            raise TaskDependencyConflict(
                f"This task cannot record progress until its dependency buffer ends at {eligible_at.isoformat()}.",
                code="TASK_BUFFER_NOT_ELAPSED",
            )


class MemberTaskPrioritySerializer(serializers.ModelSerializer):
    task_id = serializers.UUIDField(source="task.id", read_only=True)
    task_title = serializers.CharField(source="task.title", read_only=True)

    class Meta:
        model = MemberTaskPriority
        fields = ("id", "task_id", "task_title", "position", "created_at")
        read_only_fields = fields


class TaskStatusSerializer(serializers.ModelSerializer):
    class Meta:
        model = HomeTaskStatus
        fields = ("id", "name", "color", "category", "position")
        read_only_fields = ("id",)

    def validate_color(self, value):
        if not value.startswith("#") or len(value) != 7:
            raise serializers.ValidationError("Use a six-digit hex color.")
        try:
            int(value[1:], 16)
        except ValueError as error:
            raise serializers.ValidationError("Use a six-digit hex color.") from error
        return value.upper()

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Enter a status name.")
        if value.casefold() in {item["code"].casefold() for item in DEFAULT_STATUSES}:
            raise serializers.ValidationError("This name is reserved for a built-in status.")
        workspace = active_workspace_for(self.context["request"])
        duplicates = HomeTaskStatus.objects.filter(workspace=workspace, name__iexact=value)
        if self.instance:
            duplicates = duplicates.exclude(pk=self.instance.pk)
        if duplicates.exists():
            raise serializers.ValidationError("A status with this name already exists.")
        return value


class InboxSerializer(serializers.ModelSerializer):
    workspace_id = serializers.UUIDField(read_only=True)
    workspace_name = serializers.CharField(source="workspace.name", read_only=True)
    task_id = serializers.UUIDField(read_only=True, allow_null=True)
    blocker_id = serializers.UUIDField(read_only=True, allow_null=True)

    class Meta:
        model = HomeInboxItem
        fields = ("id", "title", "summary", "state", "is_read", "created_at", "snoozed_until", "kind", "task_id", "blocker_id", "workspace_id", "workspace_name")
        read_only_fields = fields


class InboxStateSerializer(serializers.Serializer):
    state = serializers.ChoiceField(choices=HomeInboxItem.State.choices)


class CommentReadSerializer(serializers.Serializer):
    is_read = serializers.BooleanField()


class PostSerializer(serializers.ModelSerializer):
    mentioned_user_ids = serializers.PrimaryKeyRelatedField(source="mentioned_users", many=True, queryset=get_user_model().objects.all(), required=False)
    mention_all = serializers.BooleanField(required=False, default=False)

    class Meta:
        model = HomePost
        fields = ("id", "title", "body", "channel", "post_type", "scheduled_for", "mentioned_user_ids", "mention_all", "created_at", "updated_at")
        read_only_fields = ("id", "created_at", "updated_at")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        workspace = active_workspace_for(self.context["request"])

    def validate(self, attrs):
        users = attrs.get("mentioned_users", [])
        workspace = active_workspace_for(self.context["request"])
        valid_ids = set(WorkspaceMembership.objects.filter(
            workspace=workspace, state=WorkspaceMembership.State.ACTIVE,
            user_id__in=[user.id for user in users],
        ).values_list("user_id", flat=True))
        if valid_ids != {user.id for user in users}:
            raise serializers.ValidationError({"mentioned_user_ids": "Mentions must target active members of this workspace."})
        return attrs

    def create(self, validated_data):
        mentioned_users = validated_data.pop("mentioned_users", [])
        post = super().create(validated_data)
        post.mentioned_users.set(mentioned_users)
        return post

    def update(self, instance, validated_data):
        mentioned_users = validated_data.pop("mentioned_users", None)
        post = super().update(instance, validated_data)
        if mentioned_users is not None:
            post.mentioned_users.set(mentioned_users)
        return post


class MeetingAttendeeSerializer(serializers.ModelSerializer):
    user_id = serializers.UUIDField(allow_null=True, required=False)
    email = serializers.EmailField(required=False)
    name = serializers.CharField(source="user.full_name", read_only=True, allow_null=True)

    class Meta:
        model = HomeMeetingAttendee
        fields = ("user_id", "email", "name", "role")


class MeetingSerializer(serializers.ModelSerializer):
    attendees = MeetingAttendeeSerializer(many=True, required=False)
    project_id = serializers.PrimaryKeyRelatedField(source="project", queryset=HomeMeeting._meta.get_field("project").related_model.objects.none(), required=False, allow_null=True)
    owner_id = serializers.UUIDField(read_only=True)
    duration_minutes = serializers.SerializerMethodField()

    def get_duration_minutes(self, obj):
        return round((obj.ends_at - obj.starts_at).total_seconds() / 60)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        if hasattr(self, "initial_data") and "project_id" in self.initial_data:
            from apps.project_planning.policy import visible_projects
            request = self.context["request"]
            self.fields["project_id"].queryset = visible_projects(request, active_membership_for(request))

    def validate_notes_rich(self, value):
        if len(value) > 120_000:
            raise serializers.ValidationError("Keep formatted notes below 120,000 characters.")
        return nh3.clean(value,
            tags={"p", "h1", "h2", "h3", "h4", "h5", "h6", "br", "strong", "em", "s", "u",
                  "ul", "ol", "li", "blockquote", "a", "code", "pre", "hr", "label", "input", "span", "div"},
            attributes={"ul": {"data-type"}, "li": {"data-type", "data-checked"}, "ol": {"start"}, "a": {"href"}},
            tag_attribute_values={"input": {"type": {"checkbox"}}},
            url_schemes={"http", "https", "mailto"})

    def validate_time_zone(self, value):
        if value:
            try:
                ZoneInfo(value)
            except (ValueError, ZoneInfoNotFoundError) as error:
                raise serializers.ValidationError("Choose a valid IANA timezone.") from error
        return value

    def validate_attendees(self, rows):
        if len(rows) > 100:
            raise serializers.ValidationError("Add at most 100 attendees.")
        workspace = active_workspace_for(self.context["request"])
        ids = {row["user_id"] for row in rows if row.get("user_id")}
        users = {u.id: u for u in get_user_model().objects.filter(pk__in=ids, workspace_memberships__workspace=workspace, workspace_memberships__state=WorkspaceMembership.State.ACTIVE)}
        if ids != users.keys():
            raise serializers.ValidationError("Select active members of this workspace.")
        emails = set()
        normalized = []
        for row in rows:
            uid = row.get("user_id")
            email = (users[uid].email if uid else row.get("email", "")).strip().lower()
            if not email:
                raise serializers.ValidationError("Enter an email address for each external attendee.")
            if email in emails:
                raise serializers.ValidationError("An attendee can only be added once.")
            emails.add(email)
            normalized.append({"user_id": uid, "email": email, "role": row.get("role", HomeMeetingAttendee.Role.REQUIRED)})
        return normalized

    def save_attendees(self, meeting, rows):
        if rows is not None:
            meeting.attendees.all().delete()
            HomeMeetingAttendee.objects.bulk_create([HomeMeetingAttendee(meeting=meeting, **row) for row in rows])
        return meeting

    @transaction.atomic
    def create(self, validated_data):
        rows = validated_data.pop("attendees", None)
        if rows is not None:
            validated_data["participants"] = [row["email"] for row in rows]
        return self.save_attendees(super().create(validated_data), rows)

    @transaction.atomic
    def update(self, instance, validated_data):
        rows = validated_data.pop("attendees", None)
        if rows is not None:
            validated_data["participants"] = [
                *((name for name in instance.participants if isinstance(name, str) and "@" not in name) if not instance.attendees.exists() else []),
                *(row["email"] for row in rows),
            ]
        return self.save_attendees(super().update(instance, validated_data), rows)

    agenda_items = serializers.SerializerMethodField()
    decisions = serializers.SerializerMethodField()
    action_items = serializers.SerializerMethodField()

    class Meta:
        model = HomeMeeting
        fields = ("id", "title", "starts_at", "ends_at", "time_zone", "duration_minutes", "location_or_link", "project_id", "template", "sharing", "owner_id", "attendees", "notes", "notes_rich", "summary", "capture_teams_notes", "teams_notes_checked_at", "mom_status", "published_at", "participants", "teams_event_id", "teams_join_url", "teams_web_url", "teams_last_synced_at", "zoom_meeting_id", "zoom_join_url", "zoom_last_synced_at", "google_event_id", "google_meet_url", "google_last_synced_at", "agenda_items", "decisions", "action_items", "created_at", "updated_at")
        read_only_fields = ("id", "teams_notes_checked_at", "teams_event_id", "teams_join_url", "teams_web_url", "teams_last_synced_at", "zoom_meeting_id", "zoom_join_url", "zoom_last_synced_at", "google_event_id", "google_meet_url", "google_last_synced_at", "created_at", "updated_at")

    def get_agenda_items(self, obj):
        return MeetingAgendaItemSerializer(obj.agenda_items.all(), many=True, context=self.context).data

    def get_decisions(self, obj):
        return MeetingDecisionSerializer(obj.decisions.all(), many=True, context=self.context).data

    def get_action_items(self, obj):
        return MeetingActionItemSerializer(obj.action_items.all(), many=True, context=self.context).data

    def validate(self, attrs):
        start = attrs.get("starts_at", getattr(self.instance, "starts_at", None))
        end = attrs.get("ends_at", getattr(self.instance, "ends_at", None))
        if start and end and end <= start:
            raise serializers.ValidationError({"ends_at": "Meeting end must be after its start."})
        sharing = attrs.get("sharing", getattr(self.instance, "sharing", HomeMeeting.Sharing.WORKSPACE))
        capture = attrs.get("capture_teams_notes", getattr(self.instance, "capture_teams_notes", False))
        if sharing != HomeMeeting.Sharing.ATTENDEES and (capture or (
            self.instance and "sharing" in attrs and self.instance.agenda_items.filter(capture_key__isnull=False).exists()
        )):
            raise serializers.ValidationError({"sharing": "Meetings with Teams transcript capture must be attendees-only."})
        return attrs


class MeetingAgendaItemSerializer(serializers.ModelSerializer):
    owner_id = serializers.PrimaryKeyRelatedField(source="owner", queryset=get_user_model().objects.none(), allow_null=True, required=False)
    owner_name = serializers.CharField(source="owner.full_name", read_only=True, allow_null=True)

    class Meta:
        model = HomeMeetingAgendaItem
        fields = ("id", "meeting", "title", "details", "owner_id", "owner_name", "planned_minutes", "state", "position", "capture_timestamp", "created_at", "updated_at")
        read_only_fields = ("id", "capture_timestamp", "created_at", "updated_at")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        workspace = active_workspace_for(self.context["request"])
        self.fields["meeting"].queryset = visible_meetings(self.context["request"], active_membership_for(self.context["request"], workspace))
        self.fields["owner_id"].queryset = get_user_model().objects.filter(workspace_memberships__workspace=workspace, workspace_memberships__state=WorkspaceMembership.State.ACTIVE).distinct()


class MeetingDecisionSerializer(serializers.ModelSerializer):
    owner_id = serializers.PrimaryKeyRelatedField(source="owner", queryset=get_user_model().objects.none(), allow_null=True, required=False)
    owner_name = serializers.CharField(source="owner.full_name", read_only=True, allow_null=True)
    recorded_by_name = serializers.CharField(source="recorded_by.full_name", read_only=True, allow_null=True)

    class Meta:
        model = HomeMeetingDecision
        fields = ("id", "meeting", "agenda_item", "text", "rationale", "owner_id", "owner_name", "decided_on", "recorded_by", "recorded_by_name", "created_at", "updated_at")
        read_only_fields = ("id", "recorded_by", "recorded_by_name", "created_at", "updated_at")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        request = self.context["request"]
        membership = active_membership_for(request)
        self.fields["meeting"].queryset = visible_meetings(request, membership)
        self.fields["owner_id"].queryset = get_user_model().objects.filter(workspace_memberships__workspace_id=membership.workspace_id, workspace_memberships__state=WorkspaceMembership.State.ACTIVE)

    def validate(self, attrs):
        meeting = attrs.get("meeting", self.instance.meeting if self.instance else None)
        agenda_item = attrs.get("agenda_item", self.instance.agenda_item if self.instance else None)
        if agenda_item and meeting and agenda_item.meeting_id != meeting.id:
            raise serializers.ValidationError({"agenda_item": "Choose an agenda item from this meeting."})
        return attrs


class MeetingActionItemSerializer(serializers.ModelSerializer):
    team_id = serializers.PrimaryKeyRelatedField(source="team", queryset=Team.objects.none(), allow_null=True, required=False)
    team_name = serializers.CharField(source="team.name", read_only=True, allow_null=True)
    assignee_ids = serializers.PrimaryKeyRelatedField(source="assignees", many=True, queryset=get_user_model().objects.none(), required=False)
    reviewer_ids = serializers.PrimaryKeyRelatedField(source="reviewers", many=True, queryset=get_user_model().objects.none(), required=False)
    dependency_ids = serializers.PrimaryKeyRelatedField(source="dependency_tasks", many=True, queryset=HomeTask.objects.none(), required=False)
    assignees_detail = serializers.SerializerMethodField()
    reviewers_detail = serializers.SerializerMethodField()
    linked_task = serializers.SerializerMethodField()

    class Meta:
        model = HomeMeetingActionItem
        fields = ("id", "meeting", "agenda_item", "title", "description", "team_id", "team_name", "assignee_ids", "reviewer_ids", "dependency_ids", "assignees_detail", "reviewers_detail", "due_at", "time_estimate_minutes", "priority", "state", "task", "linked_task", "created_at", "updated_at")
        read_only_fields = ("id", "state", "task", "linked_task", "created_at", "updated_at")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        workspace = active_workspace_for(self.context["request"])
        self.fields["meeting"].queryset = visible_meetings(self.context["request"], active_membership_for(self.context["request"], workspace))
        self.fields["agenda_item"].queryset = HomeMeetingAgendaItem.objects.filter(meeting__workspace=workspace)
        self.fields["team_id"].queryset = Team.objects.filter(workspace=workspace)
        users = get_user_model().objects.filter(workspace_memberships__workspace=workspace, workspace_memberships__state=WorkspaceMembership.State.ACTIVE).distinct()
        self.fields["assignee_ids"].child_relation.queryset = users
        self.fields["reviewer_ids"].child_relation.queryset = users
        self.fields["dependency_ids"].child_relation.queryset = HomeTask.objects.filter(visible_task_filter(self.context["request"], workspace), workspace=workspace, archived_at__isnull=True, work_list__project_binding__isnull=True).distinct()

    def validate(self, attrs):
        meeting = attrs.get("meeting", self.instance.meeting if self.instance else None)
        agenda_item = attrs.get("agenda_item", self.instance.agenda_item if self.instance else None)
        if agenda_item and meeting and agenda_item.meeting_id != meeting.id:
            raise serializers.ValidationError({"agenda_item": "Choose an agenda item from this meeting."})
        if self.instance and self.instance.task_id:
            raise serializers.ValidationError("A converted action item cannot be edited. Update the linked task instead.")
        team = attrs.get("team", self.instance.team if self.instance else None)
        if team:
            active_ids = set(TeamMembership.objects.filter(team=team, membership__state=WorkspaceMembership.State.ACTIVE).values_list("membership__user_id", flat=True))
            assignees = attrs.get("assignees", self.instance.assignees.all() if self.instance else [])
            reviewers = attrs.get("reviewers", self.instance.reviewers.all() if self.instance else [])
            if any(user.id not in active_ids for user in assignees):
                raise serializers.ValidationError({"assignee_ids": "Every assignee must be an active member of the selected team."})
            if any(user.id not in active_ids for user in reviewers):
                raise serializers.ValidationError({"reviewer_ids": "Every reviewer must be an active member of the selected team."})
        return attrs

    def get_assignees_detail(self, obj):
        return [{"id": str(member.id), "name": member.full_name or member.email, "email": member.email} for member in obj.assignees.all()]

    def get_reviewers_detail(self, obj):
        return [{"id": str(member.id), "name": member.full_name or member.email, "email": member.email} for member in obj.reviewers.all()]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if data["linked_task"] is None:
            data["task"] = None
        return data

    def get_linked_task(self, obj):
        if not obj.task_id:
            return None
        request = self.context.get("request")
        if request and not HomeTask.objects.filter(
            visible_task_filter(request, obj.meeting.workspace), pk=obj.task_id, archived_at__isnull=True,
        ).exists():
            return None
        return {"id": str(obj.task_id), "title": obj.task.title, "status": obj.task.status, "due_at": obj.task.due_at, "completed_at": obj.task.completed_at, "progress_percent": obj.task.progress_percent}


class CommentSerializer(serializers.ModelSerializer):
    is_deleted = serializers.SerializerMethodField()
    edited_at = serializers.SerializerMethodField()

    class Meta:
        model = HomeComment
        fields = ("id", "task", "author", "assignee", "parent", "body", "resolved_at", "is_read", "is_deleted", "edited_at", "created_at")
        read_only_fields = ("id", "author", "is_read", "created_at")

    def get_is_deleted(self, obj):
        metadata = getattr(obj, "chat_metadata", None)
        return bool(metadata and metadata.deleted_at)

    def get_edited_at(self, obj):
        metadata = getattr(obj, "chat_metadata", None)
        return metadata.edited_at if metadata else None

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if data["is_deleted"]:
            data["body"] = "Message deleted"
        return data

    def validate_task(self, value):
        request = self.context["request"]
        if value.workspace_id != active_workspace_for(request).id:
            raise serializers.ValidationError("Task is not accessible.")
        if value.archived_at or not HomeTask.objects.filter(visible_task_filter(request), pk=value.pk).exists():
            raise serializers.ValidationError("Task is not accessible.")
        return value

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Enter a status name.")
        if value.casefold() in {item["code"].casefold() for item in DEFAULT_STATUSES}:
            raise serializers.ValidationError("This name is reserved for a built-in status.")
        workspace = active_workspace_for(self.context["request"])
        duplicates = HomeTaskStatus.objects.filter(workspace=workspace, name__iexact=value)
        if self.instance:
            duplicates = duplicates.exclude(pk=self.instance.pk)
        if duplicates.exists():
            raise serializers.ValidationError("A status with this name already exists.")
        return value

    def validate_assignee(self, value):
        request = self.context["request"]
        if value and not value.workspace_memberships.filter(workspace=active_workspace_for(request), state=WorkspaceMembership.State.ACTIVE).exists():
            raise serializers.ValidationError("Assignee must be an active member of this workspace.")
        return value

    def validate_parent(self, value):
        task = self.initial_data.get("task")
        if value and str(value.task_id) != str(task):
            raise serializers.ValidationError("Replies must belong to the same task thread.")
        if value and value.task.workspace_id != active_workspace_for(self.context["request"]).id:
            raise serializers.ValidationError("Comment thread is not accessible.")
        return value


class TaskCheckpointSerializer(serializers.ModelSerializer):
    class Meta:
        model = HomeTaskCheckpoint
        fields = ("id", "sequence", "target_percent", "title", "target_at", "state", "created_at")
        read_only_fields = ("id", "created_at")

    def validate(self, attrs):
        task = self.context["task"]
        sequence = attrs.get("sequence", getattr(self.instance, "sequence", None))
        percent = attrs.get("target_percent", getattr(self.instance, "target_percent", None))
        if self.instance and self.instance.task_id != task.id:
            raise serializers.ValidationError("Checkpoint belongs to another task.")
        existing = task.progress_checkpoints.exclude(pk=getattr(self.instance, "pk", None))
        if existing.filter(sequence=sequence).exists():
            raise serializers.ValidationError({"sequence": "Checkpoint order must be unique per task."})
        if existing.filter(target_percent=percent).exists():
            raise serializers.ValidationError({"target_percent": "Checkpoint percentage must be unique per task."})
        return attrs


class TaskWorkItemCommentSerializer(serializers.ModelSerializer):
    author_name = serializers.SerializerMethodField()
    body = serializers.CharField(max_length=4000)

    class Meta:
        model = HomeTaskWorkItemComment
        fields = ("id", "body", "author_name", "created_at")
        read_only_fields = ("id", "author_name", "created_at")

    def get_author_name(self, obj):
        return (obj.author.full_name or obj.author.email) if obj.author else "Former member"


class TaskWorkItemSerializer(serializers.ModelSerializer):
    completed_by_id = serializers.UUIDField(read_only=True, allow_null=True)

    class Meta:
        model = HomeTaskWorkItem
        fields = ("id", "sequence", "title", "weight_percent", "target_at", "is_completed", "completed_at", "completed_by_id", "created_at", "updated_at")
        read_only_fields = ("id", "completed_at", "completed_by_id", "created_at", "updated_at")

    def validate_title(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Work item title cannot be blank.")
        return value

    def validate(self, attrs):
        task = self.context["task"]
        existing = task.work_items.exclude(pk=getattr(self.instance, "pk", None))
        if self.instance and self.instance.is_completed and "weight_percent" in attrs and attrs["weight_percent"] != self.instance.weight_percent:
            raise serializers.ValidationError({"weight_percent": "A completed work item's weight is locked to preserve progress history."})
        if not self.instance and not existing.exists() and task.progress_percent:
            raise serializers.ValidationError({"work_items": "Create the weighted work plan before recording manual task progress."})
        sequence = attrs.get("sequence", getattr(self.instance, "sequence", None))
        if sequence is not None and existing.filter(sequence=sequence).exists():
            raise serializers.ValidationError({"sequence": "Work item order must be unique per task."})
        total_weight = sum(existing.values_list("weight_percent", flat=True)) + attrs.get("weight_percent", getattr(self.instance, "weight_percent", 0))
        if total_weight > 100:
            raise serializers.ValidationError({"weight_percent": f"Work item weights total {total_weight}%. Keep the plan at or below 100%."})
        return attrs


class TaskWorkPlanGenerateSerializer(serializers.Serializer):
    slice_percent = serializers.IntegerField(min_value=1, max_value=100, default=25)
    start_date = serializers.DateField(required=False, allow_null=True)
    end_date = serializers.DateField(required=False, allow_null=True)

    def validate(self, attrs):
        start = attrs.get("start_date")
        end = attrs.get("end_date")
        if start and end and end < start:
            raise serializers.ValidationError({"end_date": "The work plan end date must be on or after its start date."})
        if bool(start) != bool(end):
            raise serializers.ValidationError({"end_date": "Provide both plan dates to distribute sprint targets across the schedule."})
        return attrs


class TaskTimeEntrySerializer(serializers.ModelSerializer):
    user_id = serializers.UUIDField(source="user.id", read_only=True)
    class Meta:
        model = HomeTaskTimeEntry
        fields = ("id", "user_id", "duration_minutes", "note", "is_billable", "tags", "started_at", "created_at")
        read_only_fields = ("id", "user_id", "created_at")
    def validate_duration_minutes(self, value):
        if value <= 0:
            raise serializers.ValidationError("Logged time must be greater than zero minutes.")
        return value
    def validate_tags(self, value):
        if not isinstance(value, list) or any(not isinstance(tag, str) or not tag.strip() or len(tag.strip()) > 40 for tag in value):
            raise serializers.ValidationError("Tags must be non-empty labels up to 40 characters.")
        return list(dict.fromkeys(tag.strip() for tag in value))


class TaskTimerStartSerializer(serializers.Serializer):
    note = serializers.CharField(required=False, default="", allow_blank=True, max_length=500)
    is_billable = serializers.BooleanField(required=False, default=False)
    tags = serializers.ListField(child=serializers.CharField(max_length=40), required=False, default=list)

    def validate_tags(self, value):
        if any(not tag.strip() for tag in value):
            raise serializers.ValidationError("Tags must be non-empty labels up to 40 characters.")
        return list(dict.fromkeys(tag.strip() for tag in value))


class TaskTimerSerializer(serializers.ModelSerializer):
    user_id = serializers.UUIDField(source="user.id", read_only=True)
    task_id = serializers.UUIDField(source="task.id", read_only=True)
    class Meta:
        model = HomeTaskTimer
        fields = ("id", "task_id", "user_id", "started_at", "note", "is_billable", "tags")
        read_only_fields = fields


class TaskFieldDefinitionSerializer(serializers.ModelSerializer):
    class Meta:
        model = HomeTaskFieldDefinition
        fields = ("id", "name", "field_type", "options", "created_at", "updated_at")
        read_only_fields = ("id", "created_at", "updated_at")

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Give this field a name.")
        return value

    def validate_options(self, value):
        if not isinstance(value, list) or any(not isinstance(option, str) or not option.strip() for option in value):
            raise serializers.ValidationError("Options must be a list of non-empty labels.")
        cleaned = list(dict.fromkeys(option.strip() for option in value))
        if len(cleaned) > 100:
            raise serializers.ValidationError("A field can have at most 100 options.")
        return cleaned

    def validate(self, attrs):
        field_type = attrs.get("field_type", getattr(self.instance, "field_type", None))
        options = attrs.get("options", getattr(self.instance, "options", []))
        if field_type == HomeTaskFieldDefinition.FieldType.DROPDOWN and not options:
            raise serializers.ValidationError({"options": "Dropdown fields need at least one option."})
        if field_type != HomeTaskFieldDefinition.FieldType.DROPDOWN and options:
            raise serializers.ValidationError({"options": "Only dropdown fields accept options."})
        if self.instance:
            values = self.instance.values.exclude(value__isnull=True).values_list("value", flat=True)
            invalid_values = []
            for value in values:
                valid = {
                    HomeTaskFieldDefinition.FieldType.TEXT: lambda v: isinstance(v, str) and len(v) <= 5000,
                    HomeTaskFieldDefinition.FieldType.NUMBER: lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
                    HomeTaskFieldDefinition.FieldType.DATE: lambda v: isinstance(v, str) and self._is_iso_date(v),
                    HomeTaskFieldDefinition.FieldType.DROPDOWN: lambda v: isinstance(v, str) and v in options,
                    HomeTaskFieldDefinition.FieldType.CHECKBOX: lambda v: isinstance(v, bool),
                }[field_type](value)
                if not valid:
                    invalid_values.append(value)
            if invalid_values:
                raise serializers.ValidationError({"field_type": "This change would make values saved on other tasks invalid. Update those values first, then try again."})
        return attrs

    @staticmethod
    def _is_iso_date(value):
        from datetime import date
        try:
            date.fromisoformat(value)
            return True
        except ValueError:
            return False


class TaskFieldValueSerializer(serializers.ModelSerializer):
    field_id = serializers.UUIDField(source="field.id", read_only=True)
    field_name = serializers.CharField(source="field.name", read_only=True)
    field_type = serializers.CharField(source="field.field_type", read_only=True)
    class Meta:
        model = HomeTaskFieldValue
        fields = ("field_id", "field_name", "field_type", "value", "updated_at")
        read_only_fields = fields


class TaskDeploymentAttemptSerializer(serializers.ModelSerializer):
    actor_id = serializers.UUIDField(source="actor.id", read_only=True)
    class Meta:
        model = HomeTaskDeploymentAttempt
        fields = ("id", "outcome", "environment", "version", "note", "actor_id", "attempted_at")
        read_only_fields = fields


class TaskDeploymentAttemptInputSerializer(serializers.Serializer):
    outcome = serializers.ChoiceField(choices=HomeTaskDeploymentAttempt.Outcome.choices)
    environment = serializers.CharField(max_length=80, allow_blank=True, required=False, default="")
    version = serializers.CharField(max_length=120, allow_blank=True, required=False, default="")
    note = serializers.CharField(max_length=1000, allow_blank=True, required=False, default="")


class TaskProgressUpdateSerializer(serializers.ModelSerializer):
    author_id = serializers.UUIDField(source="author.id", read_only=True)
    class Meta:
        model = HomeTaskProgressUpdate
        fields = ("id", "progress_percent", "note", "author_id", "created_at")
        read_only_fields = ("id", "author_id", "created_at")

    def validate_progress_percent(self, value):
        if value < 0 or value > 100:
            raise serializers.ValidationError("Progress must be between 0 and 100.")
        return value

    def validate_note(self, value):
        if not value.strip():
            raise serializers.ValidationError("Add a short note describing this progress update.")
        return value.strip()


class TaskReviewDecisionReadSerializer(serializers.ModelSerializer):
    reviewer_id = serializers.UUIDField(source="reviewer.id", read_only=True)
    reviewer_name = serializers.CharField(source="reviewer.full_name", read_only=True)
    class Meta:
        model = HomeTaskReviewDecision
        fields = ("id", "reviewer_id", "reviewer_name", "decision", "note", "created_at")
        read_only_fields = fields


class TaskReviewCycleSerializer(serializers.ModelSerializer):
    reviewer_ids = serializers.PrimaryKeyRelatedField(source="reviewers", many=True, read_only=True)
    decisions = TaskReviewDecisionReadSerializer(many=True, read_only=True)
    requested_by_name = serializers.CharField(source="requested_by.full_name", read_only=True)
    class Meta:
        model = HomeTaskReviewCycle
        fields = ("id", "task", "requested_by_name", "reviewer_ids", "policy", "quorum_required", "state", "decisions", "created_at", "closed_at")
        read_only_fields = fields


class TaskReviewDecisionInputSerializer(serializers.Serializer):
    decision = serializers.ChoiceField(choices=HomeTaskReviewDecision.Decision.choices)
    note = serializers.CharField(max_length=500, required=False, allow_blank=True, default="")

    def validate(self, attrs):
        if attrs["decision"] == HomeTaskReviewDecision.Decision.CHANGES_REQUESTED and not attrs["note"].strip():
            raise serializers.ValidationError({"note": "Add a note describing the requested changes."})
        attrs["note"] = attrs["note"].strip()
        return attrs


class TaskScheduleRevisionSerializer(serializers.ModelSerializer):
    cause_task_id = serializers.UUIDField(read_only=True, allow_null=True)
    actor_id = serializers.UUIDField(read_only=True, allow_null=True)

    class Meta:
        model = HomeTaskScheduleRevision
        fields = ("id", "revision", "kind", "planned_start_date", "planned_start_at", "due_at", "planned_duration_minutes", "dependency_buffer_minutes", "forecast_start_at", "forecast_finish_at", "cause", "cause_task_id", "actor_id", "reason", "created_at")
        read_only_fields = fields


class HomeOverviewPreferenceSerializer(serializers.Serializer):
    widgets = serializers.ListField(child=serializers.DictField(), max_length=24)
    allowed_types = {
        "overview_metrics", "completion_progress", "recent_tasks", "upcoming_meetings",
        "tasks_due_soon", "workload_by_status", "tasks_by_priority", "tasks_by_assignee",
        "tags_overview", "sprint_groups", "estimated_time", "task_table", "custom_chart", "external_links",
    }

    def validate_widgets(self, widgets):
        keys = set()
        for index, widget in enumerate(widgets):
            if set(widget) - {"key", "type", "settings"}:
                raise serializers.ValidationError({index: "Only key, type, and settings are allowed."})
            key, kind, settings = widget.get("key"), widget.get("type"), widget.get("settings", {})
            if not isinstance(key, str) or not key or len(key) > 80 or key in keys:
                raise serializers.ValidationError({index: "Each widget needs a unique, short key."})
            if not isinstance(kind, str) or kind not in self.allowed_types:
                raise serializers.ValidationError({index: "This card type is not available."})
            if not isinstance(settings, dict):
                raise serializers.ValidationError({index: "Card settings must be an object."})
            if kind == "custom_chart":
                if set(settings) != {"dimension"} or settings.get("dimension") not in {"status", "priority", "assignee", "team", "tag"}:
                    raise serializers.ValidationError({index: "Choose a supported chart dimension."})
            elif kind == "external_links":
                if set(settings) - {"items"}:
                    raise serializers.ValidationError({index: "Only saved links are allowed in this card."})
            elif settings:
                raise serializers.ValidationError({index: "This card does not accept settings."})
            if kind == "external_links":
                items = settings.get("items", [])
                if not isinstance(items, list) or len(items) > 12:
                    raise serializers.ValidationError({index: "External links must be a list of up to 12 links."})
                for item in items:
                    if not isinstance(item, dict) or not isinstance(item.get("title"), str) or not item["title"].strip() or len(item["title"]) > 80:
                        raise serializers.ValidationError({index: "Each link needs a title of at most 80 characters."})
                    url = item.get("url", "")
                    parsed_url = urlparse(url) if isinstance(url, str) else None
                    if not isinstance(url, str) or len(url) > 2048 or not parsed_url or parsed_url.scheme != "https" or not parsed_url.hostname:
                        raise serializers.ValidationError({index: "External links must use HTTPS."})
            keys.add(key)
        return widgets


class HomeTaskViewPreferenceSerializer(serializers.Serializer):
    configuration = serializers.DictField()
    allowed_views = {"TABLE", "GANTT", "CALENDAR", "KANBAN"}
    allowed_scales = {"DAY", "WEEK", "MONTH"}
    allowed_sort = {"UPDATED", "TARGET_DATE", "TITLE", "PRIORITY"}

    def validate_configuration(self, value):
        allowed = {"view", "workspace_filter", "search", "status", "priority", "assignee", "sort", "calendar_date", "gantt_scale", "priority_colors"}
        if set(value) - allowed:
            raise serializers.ValidationError("This view contains unsupported settings.")
        if "view" in value and value["view"] not in self.allowed_views:
            raise serializers.ValidationError("Choose Table, Gantt, Calendar, or Kanban.")
        if "gantt_scale" in value and value["gantt_scale"] not in self.allowed_scales:
            raise serializers.ValidationError("Choose a supported Gantt scale.")
        if "sort" in value and value["sort"] not in self.allowed_sort:
            raise serializers.ValidationError("Choose a supported sort order.")
        for key, max_length in (("search", 160), ("status", 64), ("priority", 16), ("assignee", 64), ("workspace_filter", 64), ("calendar_date", 10)):
            item = value.get(key)
            if item is not None and (not isinstance(item, str) or len(item) > max_length):
                raise serializers.ValidationError({key: f"Use a value of at most {max_length} characters."})
        colors = value.get("priority_colors")
        if colors is not None:
            supported_priorities = {"URGENT", "HIGH", "NORMAL", "LOW"}
            if not isinstance(colors, dict) or set(colors) - supported_priorities:
                raise serializers.ValidationError({"priority_colors": "Choose colors for supported task priorities."})
            if any(not isinstance(color, str) or not re.fullmatch(r"#[0-9A-Fa-f]{6}", color) for color in colors.values()):
                raise serializers.ValidationError({"priority_colors": "Use six-digit hexadecimal colors such as #5B5CE2."})
        return value
