from django.utils import timezone
from django.contrib.auth import get_user_model
from django.db import transaction
from rest_framework import serializers

from apps.workspaces.context import active_workspace_for
from apps.workspaces.models import Team, TeamMembership, TeamAgentMembership, WorkspaceAgent, WorkspaceMembership
from apps.hierarchy.access import accessible_lists, can_access_scope
from apps.hierarchy.statuses import DEFAULT_STATUSES, map_status
from .access import visible_task_filter
from .exceptions import TaskDependencyConflict
from .scheduling import add_dependency_buffer, add_working_minutes, workday_start_on_or_after
from .models import HomeComment, HomeInboxItem, HomeMeeting, HomePost, HomeTask, HomeTaskStatus, HomeTaskCheckpoint, HomeTaskWorkItem, HomeTaskTimeEntry, HomeTaskTimer, HomeTaskFieldDefinition, HomeTaskFieldValue, HomeTaskProgressUpdate, HomeTaskReviewCycle, HomeTaskReviewDecision, HomeTaskDependency, HomeTaskDeploymentAttempt, HomeTaskScheduleRevision, MemberTaskPriority, HomeTaskAssigneeAllocation, HomeTaskAgentAssignment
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
    owner_id = serializers.UUIDField(source="owner.id", read_only=True)
    team_id = serializers.PrimaryKeyRelatedField(source="team", queryset=Team.objects.none(), allow_null=True, required=False)
    team_name = serializers.CharField(source="team.name", read_only=True, allow_null=True)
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

    def _visible_list_ids(self):
        request = self.context.get("request")
        if not request:
            return None
        if "accessible_list_ids" not in self.context:
            self.context["accessible_list_ids"] = set(accessible_lists(request).values_list("id", flat=True))
        return self.context["accessible_list_ids"]
    available_statuses = serializers.SerializerMethodField()

    class Meta:
        model = HomeTask
        fields = ("id", "owner_id", "team_id", "team_name", "title", "description", "status", "available_statuses", "completed_at", "priority", "task_type", "due_at", "planned_start_date", "planned_start_at", "planned_duration_minutes", "dependency_buffer_minutes", "progress_percent", "time_estimate_minutes", "tags", "checklist", "dependency_ids", "dependency_edges", "is_blocked", "is_waiting_buffer", "readiness_state", "ready_at", "forecast_start_at", "forecast_end_at", "assignee_ids", "assignee_allocations", "agent_assignee_ids", "agent_assignee_allocations", "assigned_agents", "reviewer_ids", "review_policy", "review_quorum", "work_list", "work_group", "list_ids", "parent", "subtasks", "created_at", "updated_at")
        read_only_fields = ("id", "owner_id", "completed_at", "progress_percent", "created_at", "updated_at")

    def get_subtasks(self, obj):
        request = self.context.get("request")
        queryset = obj.subtasks.filter(archived_at__isnull=True)
        if request:
            queryset = queryset.filter(visible_task_filter(request)).distinct()
        return TaskSerializer(queryset, many=True, context=self.context).data

    def get_list_ids(self, obj):
        visible_ids = self._visible_list_ids()
        ids = [str(obj.work_list_id)] if obj.work_list_id and (visible_ids is None or obj.work_list_id in visible_ids) else []
        ids.extend(str(membership.list_id) for membership in obj.list_memberships.all() if visible_ids is None or membership.list_id in visible_ids)
        return ids

    def get_assigned_agents(self, obj):
        return [{"id": str(row.agent_id), "name": row.agent.name, "kind": row.agent.kind,
                 "allocation_percent": row.allocation_percent, "state": row.agent.state}
                for row in obj.agent_assignments.select_related("agent").all()]

    def get_is_blocked(self, obj):
        edges = list(obj.predecessor_edges.select_related("predecessor").all())
        if edges:
            return any(self._edge_release_at(edge) is None for edge in edges)
        return any(not self._is_task_complete(item) for item in obj.blocked_by.all())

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
        edges = list(obj.predecessor_edges.select_related("predecessor__workspace").all())
        if edges:
            eligible = []
            for edge in edges:
                released_at = self._edge_release_at(edge)
                if released_at is None:
                    return None
                buffer_minutes = edge.buffer_override_minutes if edge.buffer_override_minutes is not None else obj.dependency_buffer_minutes
                eligible.append(add_dependency_buffer(released_at, buffer_minutes, obj.workspace))
            return max(eligible).isoformat()
        predecessors = list(obj.blocked_by.all())
        if not predecessors or any(not self._is_task_complete(item) for item in predecessors):
            return None
        anchors = [item.completed_at or item.updated_at for item in predecessors]
        return max(add_dependency_buffer(anchor, obj.dependency_buffer_minutes, obj.workspace) for anchor in anchors).isoformat()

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
        start = workday_start_on_or_after(obj.planned_start_date, obj.workspace) if obj.planned_start_date else obj.planned_start_at
        dependency_times = []
        edges = list(obj.predecessor_edges.select_related("predecessor__workspace").all())
        if edges:
            for edge in edges:
                release = self._edge_release_at(edge)
                if release is None:
                    release = self._forecast_finish(edge.predecessor, visiting)
                if release is None:
                    visiting.remove(obj.pk)
                    cache[cache_key] = None
                    return None
                buffer_minutes = edge.buffer_override_minutes if edge.buffer_override_minutes is not None else obj.dependency_buffer_minutes
                dependency_times.append(add_dependency_buffer(release, buffer_minutes, obj.workspace))
        else:
            for predecessor in obj.blocked_by.select_related("workspace").all():
                release = (predecessor.completed_at or predecessor.updated_at) if self._is_task_complete(predecessor) else self._forecast_finish(predecessor, visiting)
                if release is None:
                    visiting.remove(obj.pk)
                    cache[cache_key] = None
                    return None
                dependency_times.append(add_dependency_buffer(release, obj.dependency_buffer_minutes, obj.workspace))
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
        cache[cache_key] = finish
        return finish

    def get_forecast_end_at(self, obj):
        finish = self._forecast_finish(obj, set())
        return finish.isoformat() if finish else None

    @staticmethod
    def _is_task_complete(task):
        return bool(task.completed_at) or any(option["code"] == task.status and option["category"] in ("DONE", "CLOSED") for option in task_status_options(task.work_list, task.workspace))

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
        request = self.context.get("request")
        related_ids = list(data.get("dependency_ids", []))
        if data.get("parent"):
            related_ids.append(data["parent"])
        if request and related_ids:
            visible = {str(pk) for pk in HomeTask.objects.filter(visible_task_filter(request), workspace=active_workspace_for(request), archived_at__isnull=True, pk__in=related_ids).values_list("pk", flat=True)}
            data["dependency_ids"] = [pk for pk in data["dependency_ids"] if str(pk) in visible]
            data["dependency_edges"] = [edge for edge in data["dependency_edges"] if edge["predecessor_id"] in visible]
            if data.get("parent") and str(data["parent"]) not in visible:
                data["parent"] = None
        visible_ids = self._visible_list_ids()
        if visible_ids is not None and instance.work_list_id and instance.work_list_id not in visible_ids:
            data["work_list"] = None
            data["work_group"] = None
        return data

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        request = self.context.get("request")
        if request:
            workspace = active_workspace_for(request)
            self.fields["team_id"].queryset = Team.objects.filter(workspace=workspace)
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
        allocations = validated_data.pop("assignee_allocations", None)
        agent_ids = validated_data.pop("agent_assignee_ids", [])
        agent_allocations = validated_data.pop("agent_assignee_allocations", None)
        task = super().create(validated_data)
        self._save_assignee_allocations(task, allocations)
        self._save_agent_assignments(task, agent_ids, agent_allocations)
        for predecessor in task.blocked_by.all():
            HomeTaskDependency.objects.get_or_create(predecessor=predecessor, successor=task)
        return task

    @transaction.atomic
    def update(self, instance, validated_data):
        dependencies_changed = "blocked_by" in validated_data
        assignees_changed = "assignees" in validated_data
        allocations = validated_data.pop("assignee_allocations", None)
        agents_changed = "agent_assignee_ids" in validated_data
        agent_ids = validated_data.pop("agent_assignee_ids", None)
        agent_allocations = validated_data.pop("agent_assignee_allocations", None)
        task = super().update(instance, validated_data)
        if allocations is not None or assignees_changed:
            self._save_assignee_allocations(task, allocations)
        if agents_changed or agent_allocations is not None:
            self._save_agent_assignments(task, agent_ids if agents_changed else None, agent_allocations)
        if dependencies_changed:
            predecessor_ids = list(task.blocked_by.values_list("id", flat=True))
            task.predecessor_edges.exclude(predecessor_id__in=predecessor_ids).delete()
            for predecessor in task.blocked_by.all():
                HomeTaskDependency.objects.get_or_create(predecessor=predecessor, successor=task)
        return task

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
        workspace = active_workspace_for(self.context["request"])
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
        work_group = attrs.get("work_group", getattr(self.instance, "work_group", None))
        if work_list and (work_list.space.workspace_id != workspace.id or work_list.archived_at or work_list.space.archived_at):
            raise serializers.ValidationError({"work_list": "Choose an active list in this workspace."})
        if work_list and (not self.instance or "work_list" in attrs) and not can_access_scope(self.context["request"], work_list, write=True):
            raise serializers.ValidationError({"work_list": "You cannot edit this List."})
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
        if status_code not in {item["code"] for item in options}:
            if work_list or not HomeTaskStatus.objects.filter(workspace=workspace, name=status_code).exists():
                raise serializers.ValidationError({"status": "Choose a status available in the selected List."})
        target_status = next((item for item in options if item["code"] == status_code), None)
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
                for predecessor in proposed_dependencies:
                    edge = edges.get(predecessor.pk)
                    released_at = self._release_at(predecessor, edge)
                    if released_at is None:
                        raise TaskDependencyConflict("This task is blocked until every dependency release condition is satisfied.", code="TASK_BLOCKED_BY_DEPENDENCY")
                    buffer_minutes = (edge.buffer_override_minutes if edge and edge.buffer_override_minutes is not None else attrs.get("dependency_buffer_minutes", getattr(self.instance, "dependency_buffer_minutes", 0)))
                    eligible_at = add_dependency_buffer(released_at, buffer_minutes, workspace)
                    latest_eligible = max(latest_eligible, eligible_at) if latest_eligible else eligible_at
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
    class Meta:
        model = HomeInboxItem
        fields = ("id", "title", "summary", "state", "is_read", "created_at", "snoozed_until")
        read_only_fields = fields


class InboxStateSerializer(serializers.Serializer):
    state = serializers.ChoiceField(choices=HomeInboxItem.State.choices)


class CommentReadSerializer(serializers.Serializer):
    is_read = serializers.BooleanField()


class PostSerializer(serializers.ModelSerializer):
    class Meta:
        model = HomePost
        fields = ("id", "title", "body", "channel", "post_type", "scheduled_for", "created_at", "updated_at")
        read_only_fields = ("id", "created_at", "updated_at")


class MeetingSerializer(serializers.ModelSerializer):
    class Meta:
        model = HomeMeeting
        fields = ("id", "title", "starts_at", "ends_at", "notes", "created_at", "updated_at")
        read_only_fields = ("id", "created_at", "updated_at")

    def validate(self, attrs):
        start = attrs.get("starts_at", getattr(self.instance, "starts_at", None))
        end = attrs.get("ends_at", getattr(self.instance, "ends_at", None))
        if start and end and end <= start:
            raise serializers.ValidationError({"ends_at": "Meeting end must be after its start."})
        return attrs


class CommentSerializer(serializers.ModelSerializer):
    class Meta:
        model = HomeComment
        fields = ("id", "task", "author", "assignee", "parent", "body", "resolved_at", "is_read", "created_at")
        read_only_fields = ("id", "author", "is_read", "created_at")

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
        return attrs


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
