from rest_framework import serializers
from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from datetime import date
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from apps.home.access import visible_task_filter
from apps.home.models import HomeTask
from .models import AuditEvent, Team, TeamAgentMembership, TeamBookmark, TeamMembership, TeamStandup, Workspace, WorkspaceAgent, WorkspaceInvitation, WorkspaceMembership, WorkspaceRole, WorkspaceSavedTaskView, WorkspaceTimeOff, WORKSPACE_PERMISSION_KEYS


class WorkspaceRoleSerializer(serializers.ModelSerializer):
    parent_name = serializers.CharField(source="parent.name", read_only=True, allow_null=True)
    assignable = serializers.SerializerMethodField()

    def get_assignable(self, obj):
        return obj.preset != WorkspaceRole.Preset.DEVELOPER or settings.ENABLE_DEVELOPER_WORKSPACE_ROLE

    def to_representation(self, obj):
        data = super().to_representation(obj)
        if obj.preset == WorkspaceRole.Preset.DEVELOPER:
            data["description"] = "Read-only access to assigned teams, directly related work, and tasks shared with those teams."
        return data

    class Meta:
        model = WorkspaceRole
        fields = ("id", "workspace", "name", "description", "parent", "parent_name", "permissions", "preset", "assignable", "created_at", "updated_at")
        read_only_fields = ("id", "workspace", "parent_name", "preset", "assignable", "created_at", "updated_at")

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Role name cannot be blank.")
        return value

    def validate_parent(self, value):
        workspace = self.context.get("workspace")
        if value and value.workspace_id != workspace.id:
            raise serializers.ValidationError("Choose a parent role from this workspace.")
        if value and value.preset:
            raise serializers.ValidationError("Built-in presets cannot be inherited by custom roles.")
        if self.instance and value:
            cursor, seen = value, set()
            while cursor and cursor.pk not in seen:
                if cursor.pk == self.instance.pk:
                    raise serializers.ValidationError("Role hierarchy cannot contain a cycle.")
                seen.add(cursor.pk)
                cursor = cursor.parent
        return value

    def validate_permissions(self, value):
        if not isinstance(value, dict) or any(key not in WORKSPACE_PERMISSION_KEYS or type(enabled) is not bool for key, enabled in value.items()):
            raise serializers.ValidationError("Set each permission using a supported permission key and true or false value.")
        return value


class WorkspaceMemberDetailsSerializer(serializers.Serializer):
    directory_name = serializers.CharField(max_length=180, required=False, allow_blank=True)
    contact_email = serializers.EmailField(max_length=254, required=False, allow_blank=True)
    location = serializers.CharField(max_length=120, required=False, allow_blank=True)
    employment_type = serializers.ChoiceField(choices=WorkspaceMembership._meta.get_field("employment_type").choices, required=False, allow_blank=True)
    start_date = serializers.DateField(required=False, allow_null=True)
    employee_id = serializers.CharField(max_length=32, required=False, allow_blank=True)
    phone_number = serializers.RegexField(r"^\+?[0-9 ()-]+$", max_length=25, required=False, allow_blank=True)
    department = serializers.CharField(max_length=120, required=False, allow_blank=True)

    def validate_employee_id(self, value):
        return value.upper()

    def validate_phone_number(self, value):
        if value and not 7 <= sum(char in "0123456789" for char in value) <= 15:
            raise serializers.ValidationError("Enter a valid mobile number with 7 to 15 digits.")
        return value


class ManualWorkspaceMemberSerializer(serializers.Serializer):
    full_name = serializers.CharField(max_length=180)
    email = serializers.EmailField()
    temporary_password = serializers.CharField(max_length=128, required=False, allow_blank=True, trim_whitespace=False, write_only=True)
    access_scope = serializers.ChoiceField(choices=("WORKSPACE", "SUBSPACE", "PORTFOLIO"), required=False, default="WORKSPACE")
    access_scope_id = serializers.UUIDField(required=False, allow_null=True)
    employee_id = serializers.CharField(max_length=32)
    phone_number = serializers.RegexField(r"^\+?[0-9 ()-]+$", max_length=25)
    designation_id = serializers.UUIDField(required=False, allow_null=True)
    job_title = serializers.CharField(max_length=120, required=False, allow_blank=True)
    department = serializers.CharField(max_length=120, required=False, allow_blank=True)
    location = serializers.CharField(max_length=120, required=False, allow_blank=True)
    employment_type = serializers.ChoiceField(choices=("FULL_TIME", "PART_TIME", "CONTRACT", "INTERN", "TEMPORARY"), required=False, allow_blank=True)
    start_date = serializers.DateField(required=False, allow_null=True)
    role = serializers.ChoiceField(choices=WorkspaceMembership.Role.choices, default=WorkspaceMembership.Role.MEMBER)
    custom_role_id = serializers.UUIDField(required=False, allow_null=True)
    manager_user_id = serializers.UUIDField(required=False, allow_null=True)
    team_id = serializers.UUIDField(required=False, allow_null=True)

    def validate_email(self, value):
        return value.strip().lower()

    def validate_full_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Enter the member's name.")
        return value

    def validate_employee_id(self, value):
        return value.strip().upper()

    def validate_phone_number(self, value):
        if not 7 <= sum(char in "0123456789" for char in value) <= 15:
            raise serializers.ValidationError("Enter a valid mobile number with 7 to 15 digits.")
        return value

    def validate(self, attrs):
        temporary_password = attrs.get("temporary_password", "")
        if temporary_password:
            User = get_user_model()
            candidate = User(email=attrs.get("email", ""), full_name=attrs.get("full_name", ""))
            try:
                validate_password(temporary_password, user=candidate)
            except DjangoValidationError as exc:
                raise serializers.ValidationError({"temporary_password": list(exc.messages)}) from exc
        return attrs


class WorkspaceMembershipSerializer(serializers.ModelSerializer):
    user_id = serializers.UUIDField(source="user.id", read_only=True)
    workspace_id = serializers.UUIDField(source="workspace.id", read_only=True)
    email = serializers.EmailField(source="user.email", read_only=True)
    full_name = serializers.CharField(source="user.full_name", read_only=True)
    manager_id = serializers.UUIDField(source="manager.user_id", read_only=True, allow_null=True)
    manager_name = serializers.CharField(source="manager.user.full_name", read_only=True, allow_null=True)
    manager_agent_id = serializers.UUIDField(source="manager_agent.id", read_only=True, allow_null=True)
    manager_agent_name = serializers.CharField(source="manager_agent.name", read_only=True, allow_null=True)
    custom_role_id = serializers.UUIDField(read_only=True, allow_null=True)
    custom_role_name = serializers.CharField(source="custom_role.name", read_only=True, allow_null=True)
    last_seen_at = serializers.DateTimeField(read_only=True, allow_null=True)

    class Meta:
        model = WorkspaceMembership
        fields = ("id", "workspace_id", "user_id", "email", "full_name", "directory_name", "contact_email", "role", "custom_role_id", "custom_role_name", "permission_overrides", "access_scope", "access_scope_id", "state", "manager_id", "manager_name", "manager_agent_id", "manager_agent_name", "employee_id", "phone_number", "job_title", "department", "location", "employment_type", "start_date", "last_seen_at", "joined_at")
        read_only_fields = fields


class WorkspaceAgentSerializer(serializers.ModelSerializer):
    workspace_id = serializers.UUIDField(source="workspace.id", read_only=True)
    created_by_id = serializers.UUIDField(source="created_by.id", read_only=True, allow_null=True)
    manager_agent_id = serializers.UUIDField(read_only=True, allow_null=True)
    manager_agent_name = serializers.CharField(source="manager_agent.name", read_only=True, allow_null=True)
    manager_member_id = serializers.UUIDField(source="manager_member.user_id", read_only=True, allow_null=True)
    manager_member_name = serializers.CharField(source="manager_member.user.full_name", read_only=True, allow_null=True)

    class Meta:
        model = WorkspaceAgent
        fields = ("id", "workspace_id", "name", "description", "kind", "state", "capabilities", "manager_agent_id", "manager_agent_name", "manager_member_id", "manager_member_name", "created_by_id", "created_at", "updated_at")
        read_only_fields = ("id", "workspace_id", "created_by_id", "created_at", "updated_at")

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Agent name cannot be blank.")
        workspace = self.context.get("workspace")
        duplicates = WorkspaceAgent.objects.filter(workspace=workspace, name__iexact=value)
        if self.instance:
            duplicates = duplicates.exclude(pk=self.instance.pk)
        if duplicates.exists():
            raise serializers.ValidationError("An agent with this name already exists in the workspace.")
        return value

    def validate_capabilities(self, value):
        if not isinstance(value, list) or any(not isinstance(item, str) or not item.strip() for item in value):
            raise serializers.ValidationError("Capabilities must be a list of non-blank strings.")
        normalized = list(dict.fromkeys(item.strip()[:80] for item in value))
        if len(normalized) > 30:
            raise serializers.ValidationError("An agent can have at most 30 capabilities.")
        return normalized


class TeamMembershipSerializer(serializers.ModelSerializer):
    user_id = serializers.UUIDField(source="membership.user_id", read_only=True)
    email = serializers.EmailField(source="membership.user.email", read_only=True)
    full_name = serializers.CharField(source="membership.user.full_name", read_only=True)
    role = serializers.CharField(source="membership.role", read_only=True)
    state = serializers.CharField(source="membership.state", read_only=True)
    manager_id = serializers.UUIDField(source="manager.membership.user_id", read_only=True, allow_null=True)
    manager_name = serializers.CharField(source="manager.membership.user.full_name", read_only=True, allow_null=True)
    manager_agent_id = serializers.UUIDField(source="manager_agent.agent_id", read_only=True, allow_null=True)
    manager_agent_name = serializers.CharField(source="manager_agent.agent.name", read_only=True, allow_null=True)
    employee_id = serializers.CharField(source="membership.employee_id", read_only=True)
    phone_number = serializers.CharField(source="membership.phone_number", read_only=True)
    job_title = serializers.CharField(source="membership.job_title", read_only=True)
    department = serializers.CharField(source="membership.department", read_only=True)
    location = serializers.CharField(source="membership.location", read_only=True)
    employment_type = serializers.CharField(source="membership.employment_type", read_only=True)
    start_date = serializers.DateField(source="membership.start_date", read_only=True, allow_null=True)

    class Meta:
        model = TeamMembership
        fields = ("id", "user_id", "email", "full_name", "role", "state", "manager_id", "manager_name", "manager_agent_id", "manager_agent_name", "employee_id", "phone_number", "job_title", "department", "location", "employment_type", "start_date", "added_at")
        read_only_fields = fields


class TeamAgentMembershipSerializer(serializers.ModelSerializer):
    agent_id = serializers.UUIDField(source="agent.id", read_only=True)
    agent_name = serializers.CharField(source="agent.name", read_only=True)
    agent_kind = serializers.CharField(source="agent.kind", read_only=True)
    agent_state = serializers.CharField(source="agent.state", read_only=True)
    manager_agent_id = serializers.UUIDField(source="manager.agent_id", read_only=True, allow_null=True)
    manager_name = serializers.CharField(source="manager.agent.name", read_only=True, allow_null=True)
    manager_member_id = serializers.UUIDField(source="manager_member.membership.user_id", read_only=True, allow_null=True)
    manager_member_name = serializers.CharField(source="manager_member.membership.user.full_name", read_only=True, allow_null=True)

    class Meta:
        model = TeamAgentMembership
        fields = ("id", "agent_id", "agent_name", "agent_kind", "agent_state", "manager_agent_id", "manager_name", "manager_member_id", "manager_member_name", "added_at")
        read_only_fields = fields


class TeamSerializer(serializers.ModelSerializer):
    member_count = serializers.SerializerMethodField()
    is_member = serializers.SerializerMethodField()
    parent_id = serializers.PrimaryKeyRelatedField(source="parent_team", queryset=Team.objects.all(), required=False, allow_null=True)
    parent_name = serializers.CharField(source="parent_team.name", read_only=True, allow_null=True)
    child_team_count = serializers.SerializerMethodField()

    class Meta:
        model = Team
        fields = ("id", "workspace", "parent_id", "parent_name", "child_team_count", "name", "description", "is_active", "member_count", "is_member", "created_by", "created_at", "updated_at")
        read_only_fields = ("id", "workspace", "member_count", "created_by", "created_at", "updated_at")

    def to_representation(self, obj):
        data = super().to_representation(obj)
        visible = self.context.get("visible_team_ids")
        if visible is not None and obj.parent_team_id not in visible:
            data["parent_id"] = None
            data["parent_name"] = None
        return data

    def get_child_team_count(self, obj):
        visible = self.context.get("visible_team_ids")
        if visible is not None:
            return obj.child_teams.filter(pk__in=visible).count()
        prefetched = getattr(obj, "_prefetched_objects_cache", {}).get("child_teams")
        return len(prefetched) if prefetched is not None else obj.child_teams.count()

    def get_member_count(self, obj):
        prefetched = getattr(obj, "_prefetched_objects_cache", {}).get("team_memberships")
        if prefetched is not None:
            return sum(member.membership.state == WorkspaceMembership.State.ACTIVE for member in prefetched)
        return obj.team_memberships.filter(membership__state=WorkspaceMembership.State.ACTIVE).count()

    def get_is_member(self, obj):
        request = self.context.get("request")
        if request is None or not request.user.is_authenticated:
            return False
        prefetched = getattr(obj, "_prefetched_objects_cache", {}).get("team_memberships")
        if prefetched is not None:
            return any(
                member.membership.user_id == request.user.pk
                and member.membership.state == WorkspaceMembership.State.ACTIVE
                for member in prefetched
            )
        return obj.team_memberships.filter(
            membership__user=request.user,
            membership__state=WorkspaceMembership.State.ACTIVE,
        ).exists()

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Team name cannot be blank.")
        workspace = self.context.get("workspace")
        duplicates = Team.objects.filter(workspace=workspace, name__iexact=value)
        if self.instance:
            duplicates = duplicates.exclude(pk=self.instance.pk)
        if duplicates.exists():
            raise serializers.ValidationError("A team with this name already exists in the workspace.")
        return value

    def validate(self, attrs):
        attrs = super().validate(attrs)
        parent = attrs.get("parent_team", self.instance.parent_team if self.instance else None)
        workspace = self.context.get("workspace")
        if parent and parent.workspace_id != getattr(workspace, "id", None):
            raise serializers.ValidationError({"parent_id": "Choose a parent team from this workspace."})
        if self.instance and parent:
            if parent.pk == self.instance.pk:
                raise serializers.ValidationError({"parent_id": "A team cannot be its own parent."})
            ancestor = parent
            visited = set()
            while ancestor and ancestor.pk not in visited:
                if ancestor.pk == self.instance.pk:
                    raise serializers.ValidationError({"parent_id": "This change would create a team hierarchy cycle."})
                visited.add(ancestor.pk)
                ancestor = ancestor.parent_team
        return attrs


class TeamStandupSerializer(serializers.ModelSerializer):
    user_id = serializers.UUIDField(source="membership.user_id", read_only=True)
    user_name = serializers.CharField(source="membership.user.full_name", read_only=True)

    class Meta:
        model = TeamStandup
        fields = ("id", "team", "user_id", "user_name", "date", "yesterday", "today", "blockers", "created_at", "updated_at")
        read_only_fields = ("id", "team", "user_id", "user_name", "created_at", "updated_at")


class TeamBookmarkSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True, allow_null=True)
    task_id = serializers.PrimaryKeyRelatedField(source="task", queryset=HomeTask.objects.none(), required=False, allow_null=True)
    task_title = serializers.SerializerMethodField()
    url = serializers.URLField(max_length=2000, required=False, allow_blank=True)

    class Meta:
        model = TeamBookmark
        fields = ("id", "team", "created_by", "created_by_name", "task_id", "task_title", "label", "url", "created_at")
        read_only_fields = ("id", "team", "created_by", "created_by_name", "created_at")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        request = self.context.get("request")
        team = self.context.get("team")
        workspace = self.context.get("workspace")
        if request and team and workspace:
            self.fields["task_id"].queryset = HomeTask.objects.filter(
                visible_task_filter(request, workspace=workspace), workspace=workspace, team=team, archived_at__isnull=True,
            )

    def validate_label(self, value):
        value = value.strip()
        return value

    def validate(self, attrs):
        task = attrs.get("task", getattr(self.instance, "task", None))
        url = attrs.get("url", getattr(self.instance, "url", ""))
        label = attrs.get("label", getattr(self.instance, "label", "")).strip()
        if bool(task) == bool(url):
            raise serializers.ValidationError({"target": "Choose one team task or one external URL."})
        if task and not label:
            label = task.title[:150]
        if not label:
            raise serializers.ValidationError({"label": "Bookmark name cannot be blank."})
        attrs["label"] = label
        return attrs

    def get_task_title(self, obj):
        if hasattr(obj, "visible_task"):
            return obj.visible_task.title if obj.visible_task else None
        return obj.task.title if obj.task_id else None

    def to_representation(self, instance):
        data = super().to_representation(instance)
        task = instance.visible_task if hasattr(instance, "visible_task") else (instance.task if instance.task_id else None)
        data["task_id"] = str(task.pk) if task else None
        return data


class WorkspaceTimeOffSerializer(serializers.ModelSerializer):
    membership_id = serializers.PrimaryKeyRelatedField(source="membership", queryset=WorkspaceMembership.objects.none(), required=False)
    user_id = serializers.UUIDField(source="membership.user_id", read_only=True)
    user_name = serializers.CharField(source="membership.user.full_name", read_only=True)

    class Meta:
        model = WorkspaceTimeOff
        fields = ("id", "workspace", "membership_id", "user_id", "user_name", "start_date", "end_date", "kind", "note", "created_by", "created_at", "updated_at")
        read_only_fields = ("id", "workspace", "user_id", "user_name", "created_by", "created_at", "updated_at")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        request = self.context.get("request")
        if request:
            workspace = self.context.get("workspace")
            self.fields["membership_id"].queryset = WorkspaceMembership.objects.filter(workspace=workspace, state=WorkspaceMembership.State.ACTIVE)

    def validate(self, attrs):
        start = attrs.get("start_date", getattr(self.instance, "start_date", None))
        end = attrs.get("end_date", getattr(self.instance, "end_date", None))
        if start and end and end < start:
            raise serializers.ValidationError({"end_date": "End date must be on or after the start date."})
        workspace = self.context.get("workspace")
        membership = attrs.get("membership", getattr(self.instance, "membership", None))
        if membership and workspace and membership.workspace_id != workspace.id:
            raise serializers.ValidationError({"membership_id": "Choose an active member in this workspace."})
        return attrs


class WorkspaceSavedTaskViewSerializer(serializers.ModelSerializer):
    class Meta:
        model = WorkspaceSavedTaskView
        fields = ("id", "workspace", "owner", "name", "configuration", "created_at", "updated_at")
        read_only_fields = ("id", "workspace", "owner", "created_at", "updated_at")

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Saved view name cannot be blank.")
        return value

    def validate_configuration(self, value):
        allowed = {"view", "search", "status", "priority", "sort", "show_closed", "filter"}
        if not isinstance(value, dict) or set(value) - allowed:
            raise serializers.ValidationError("Saved view configuration contains unsupported fields.")
        choices = {
            "view": {"LIST", "BOARD", "CALENDAR", "TABLE", "GANTT"},
            "sort": {"UPDATED", "DUE", "PRIORITY", "TITLE"},
            "filter": {"all", "assigned", "accountable", "today", "personal"},
        }
        for field, accepted in choices.items():
            if field in value and value[field] not in accepted:
                raise serializers.ValidationError({field: "Choose a supported view option."})
        for field in ("search", "status", "priority"):
            if field in value and (not isinstance(value[field], str) or len(value[field]) > 160):
                raise serializers.ValidationError({field: "Use text up to 160 characters."})
        if "show_closed" in value and type(value["show_closed"]) is not bool:
            raise serializers.ValidationError({"show_closed": "Choose true or false."})
        return value


class WorkspaceSerializer(serializers.ModelSerializer):
    role = serializers.SerializerMethodField()
    portal_admin = serializers.SerializerMethodField()
    primary_owner_id = serializers.UUIDField(source="owner_id", read_only=True)
    work_role = serializers.SerializerMethodField()
    access_scope = serializers.SerializerMethodField()
    effective_permissions = serializers.SerializerMethodField()

    class Meta:
        model = Workspace
        fields = ("id", "name", "slug", "role", "portal_admin", "primary_owner_id", "work_role", "access_scope", "effective_permissions", "time_zone", "work_days", "workday_start", "workday_end", "holidays", "priority_colors", "created_at", "updated_at")
        read_only_fields = ("id", "slug", "role", "priority_colors", "created_at", "updated_at")

    def _active_member(self, obj):
        memberships = getattr(obj, "request_memberships", None)
        if memberships is None:
            request = self.context.get("request")
            if not request or not request.user.is_authenticated:
                return None
            memberships = list(obj.memberships.select_related("custom_role__parent").filter(
                user=request.user, state=WorkspaceMembership.State.ACTIVE))
            obj.request_memberships = memberships
        return memberships[0] if memberships else None

    def get_portal_admin(self, obj):
        from .portal_access import has_portal_workspace_access
        request = self.context.get("request")
        return bool(request and has_portal_workspace_access(request))

    def get_role(self, obj):
        member = self._active_member(obj)
        if self.get_portal_admin(obj) and (not member or member.role != WorkspaceMembership.Role.OWNER):
            return WorkspaceMembership.Role.ADMIN
        return member.role if member else None

    def get_work_role(self, obj):
        if self.get_portal_admin(obj):
            return None
        member = self._active_member(obj)
        return member.work_role if member else None

    def get_access_scope(self, obj):
        if self.get_portal_admin(obj):
            return None
        member = self._active_member(obj)
        return member.access_scope or None if member else None

    def get_effective_permissions(self, obj):
        if self.get_portal_admin(obj):
            return dict.fromkeys(WORKSPACE_PERMISSION_KEYS, True)
        member = self._active_member(obj)
        return {key: member.has_permission(key) for key in WORKSPACE_PERMISSION_KEYS} if member else {}

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Workspace name cannot be blank.")
        return value

    def validate_time_zone(self, value):
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise serializers.ValidationError("Choose a valid IANA time zone.")
        return value

    def validate_work_days(self, value):
        if not isinstance(value, list) or not value or any(type(day) is not int or day < 0 or day > 6 for day in value):
            raise serializers.ValidationError("Choose at least one weekday from 0 (Monday) to 6 (Sunday).")
        if len(set(value)) != len(value):
            raise serializers.ValidationError("Working weekdays cannot be duplicated.")
        return sorted(value)


class WorkspacePriorityColorsSerializer(serializers.Serializer):
    priority_colors = serializers.DictField(child=serializers.CharField(max_length=7), allow_empty=False)

    def validate_priority_colors(self, value):
        supported = {"URGENT", "HIGH", "NORMAL", "LOW"}
        if set(value) != supported:
            raise serializers.ValidationError("Choose a color for Urgent, High, Normal, and Low priority.")
        for color in value.values():
            if len(color) != 7 or not color.startswith("#") or any(character not in "0123456789abcdefABCDEF" for character in color[1:]):
                raise serializers.ValidationError("Use six-digit hexadecimal colors such as #5B5CE2.")
        return {key: color.lower() for key, color in value.items()}

    def validate_holidays(self, value):
        if not isinstance(value, list):
            raise serializers.ValidationError("Holidays must be a list of YYYY-MM-DD dates.")
        try:
            return sorted({date.fromisoformat(item).isoformat() for item in value})
        except (TypeError, ValueError):
            raise serializers.ValidationError("Holidays must be valid YYYY-MM-DD dates.")

    def validate(self, attrs):
        start = attrs.get("workday_start", getattr(self.instance, "workday_start", None))
        end = attrs.get("workday_end", getattr(self.instance, "workday_end", None))
        if start and end and end <= start:
            raise serializers.ValidationError({"workday_end": "Workday end must be later than its start."})
        return attrs


class AuditEventSerializer(serializers.ModelSerializer):
    actor_name = serializers.CharField(source="actor.full_name", read_only=True, default="Former member")

    class Meta:
        model = AuditEvent
        fields = ("id", "actor", "actor_name", "action", "entity_type", "entity_id", "metadata", "created_at")
        read_only_fields = fields


class WorkspaceInvitationSerializer(serializers.ModelSerializer):
    class Meta:
        model = WorkspaceInvitation
        fields = ("id", "email", "role", "created_at", "expires_at", "accepted_at", "revoked_at", "onboarding", "team_name", "delivery_state", "last_delivery_attempt_at")
        read_only_fields = fields
