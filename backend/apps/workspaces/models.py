import uuid
from datetime import time

from django.conf import settings
from django.db import models
from django.db.models.functions import Lower
from django.utils import timezone

from .feature_policy import FEATURE_KEYS, SIDEBAR_KEYS, surface_default

DELIVERY_INSIGHTS_PERMISSION_KEYS = ("view_delivery_insights", "manage_delivery_insights")

WORKSPACE_PERMISSION_KEYS = ("manage_teams", "manage_members", "manage_roles", "manage_tasks", "manage_projects", "manage_project_access", "approve_reviews", "view_analytics", "manage_workspace", "manage_chat", "comment_tasks", *DELIVERY_INSIGHTS_PERMISSION_KEYS, *FEATURE_KEYS, *SIDEBAR_KEYS)


def default_work_days():
    return [0, 1, 2, 3, 4]


def default_priority_colors():
    return {"URGENT": "#df4357", "HIGH": "#ed9b36", "NORMAL": "#5f79df", "LOW": "#8992a3"}


class Workspace(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=120)
    slug = models.SlugField(max_length=150, unique=True)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="owned_workspaces")
    time_zone = models.CharField(max_length=64, default="UTC")
    work_days = models.JSONField(default=default_work_days)
    workday_start = models.TimeField(default=time(9, 0))
    workday_end = models.TimeField(default=time(17, 0))
    holidays = models.JSONField(default=list, blank=True)
    priority_colors = models.JSONField(default=default_priority_colors, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("created_at", "name")

    def __str__(self):
        return self.name


class WorkspaceSavedTaskView(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="saved_task_views")
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="saved_workspace_task_views")
    name = models.CharField(max_length=80)
    configuration = models.JSONField(default=dict)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("name", "created_at")
        constraints = [models.UniqueConstraint(fields=("workspace", "owner", "name"), name="workspace_saved_view_owner_name_uniq")]
        indexes = [models.Index(fields=("workspace", "owner"), name="workspace_saved_view_owner_idx")]


class WorkspaceAgent(models.Model):
    """Workspace-owned AI actor profile; it is never an authentication account."""

    class Kind(models.TextChoices):
        GENERAL = "GENERAL", "General assistant"
        PROJECT_MANAGER = "PROJECT_MANAGER", "Project manager"
        RESEARCHER = "RESEARCHER", "Researcher"
        AUTOMATION = "AUTOMATION", "Automation"
        OTHER = "OTHER", "Other"

    class State(models.TextChoices):
        ACTIVE = "ACTIVE", "Active"
        PAUSED = "PAUSED", "Paused"
        RETIRED = "RETIRED", "Retired"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="agents")
    name = models.CharField(max_length=100)
    description = models.CharField(max_length=500, blank=True)
    kind = models.CharField(max_length=20, choices=Kind.choices, default=Kind.GENERAL)
    state = models.CharField(max_length=10, choices=State.choices, default=State.ACTIVE)
    capabilities = models.JSONField(default=list, blank=True)
    manager_agent = models.ForeignKey("self", null=True, blank=True, on_delete=models.SET_NULL, related_name="agent_direct_reports")
    manager_member = models.ForeignKey("WorkspaceMembership", null=True, blank=True, on_delete=models.SET_NULL, related_name="agent_direct_reports")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="created_workspace_agents")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("name", "created_at")
        constraints = [
            models.UniqueConstraint("workspace", Lower("name"), name="workspace_agent_name_ci_uniq"),
            models.CheckConstraint(condition=~(models.Q(manager_agent__isnull=False) & models.Q(manager_member__isnull=False)), name="workspace_agent_one_manager_type"),
        ]
        indexes = [models.Index(fields=("workspace", "state"), name="workspace_agent_state_idx")]

    def __str__(self):
        return self.name


class WorkspaceDesignation(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="designations")
    name = models.CharField(max_length=120)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("name", "id")
        constraints = [models.UniqueConstraint("workspace", Lower("name"), name="workspace_designation_name_ci_uniq")]


class WorkspaceMembership(models.Model):
    class Role(models.TextChoices):
        OWNER = "OWNER", "Owner"
        ADMIN = "ADMIN", "Admin"
        MEMBER = "MEMBER", "Member"

    class State(models.TextChoices):
        ACTIVE = "ACTIVE", "Active"
        SUSPENDED = "SUSPENDED", "Suspended"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="memberships")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="workspace_memberships")
    role = models.CharField(max_length=8, choices=Role.choices, default=Role.MEMBER)
    custom_role = models.ForeignKey("WorkspaceRole", null=True, blank=True, on_delete=models.SET_NULL, related_name="memberships")
    permission_overrides = models.JSONField(default=dict, blank=True)
    # Keep the scalar target on deletion so absence never expands workspace access.
    access_scope = models.CharField(max_length=9, blank=True, default="")
    access_scope_id = models.UUIDField(null=True, blank=True)
    state = models.CharField(max_length=10, choices=State.choices, default=State.ACTIVE)
    portal_admin_anchor = models.BooleanField(default=False, editable=False)
    manager = models.ForeignKey("self", null=True, blank=True, on_delete=models.SET_NULL, related_name="direct_reports")
    manager_agent = models.ForeignKey(WorkspaceAgent, null=True, blank=True, on_delete=models.SET_NULL, related_name="human_direct_reports")
    directory_name = models.CharField(max_length=180, blank=True, default="")
    contact_email = models.EmailField(blank=True, default="")
    employee_id = models.CharField(max_length=32, blank=True)
    phone_number = models.CharField(max_length=32, blank=True)
    job_title = models.CharField(max_length=120, blank=True)
    department = models.CharField(max_length=120, blank=True)
    location = models.CharField(max_length=120, blank=True)
    employment_type = models.CharField(max_length=16, blank=True, choices=(
        ("FULL_TIME", "Full time"),
        ("PART_TIME", "Part time"),
        ("CONTRACT", "Contract"),
        ("INTERN", "Intern"),
        ("TEMPORARY", "Temporary"),
    ))
    start_date = models.DateField(null=True, blank=True)
    last_seen_at = models.DateTimeField(null=True, blank=True)
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("joined_at", "user__email")
        constraints = [
            models.UniqueConstraint(fields=("workspace", "user"), name="workspace_membership_user_uniq"),
            models.CheckConstraint(condition=models.Q(portal_admin_anchor=False) | models.Q(state="SUSPENDED", role="MEMBER"),
                                   name="portal_admin_anchor_is_inactive"),
            models.UniqueConstraint(fields=("workspace", "employee_id"), condition=~models.Q(employee_id=""), name="workspace_member_employee_id_uniq"),
            models.CheckConstraint(condition=~(models.Q(manager__isnull=False) & models.Q(manager_agent__isnull=False)), name="workspace_human_one_manager_type"),
        ]
        indexes = [models.Index(fields=("user", "state"), name="workspace_member_state_idx")]

    @property
    def work_role(self):
        """Operational presets apply only to ordinary workspace members."""
        if self.role == self.Role.MEMBER and self.custom_role_id:
            return self.custom_role.preset
        return None

    def has_permission(self, permission):
        """Return an effective workspace permission, including role inheritance and user overrides."""
        if self.access_scope or permission not in WORKSPACE_PERMISSION_KEYS:
            return False
        if permission in DELIVERY_INSIGHTS_PERMISSION_KEYS and self.state != self.State.ACTIVE:
            return False
        if permission == "manage_delivery_insights" and not self.has_permission("view_delivery_insights"):
            return False
        if self.role == self.Role.OWNER:
            return True
        if self.work_role:
            # A built-in operational role is a complete contract. Preserve any
            # previous custom overrides for when it is unassigned, not now.
            return self.custom_role.permissions.get(permission, surface_default(permission, self.work_role)) is True
        value = (self.permission_overrides or {}).get(permission)
        if type(value) is bool:
            return value
        if self.role == self.Role.ADMIN and permission != "manage_workspace" and permission not in (*DELIVERY_INSIGHTS_PERMISSION_KEYS, *FEATURE_KEYS, *SIDEBAR_KEYS):
            return True
        role = self.custom_role
        chain, seen = [], set()
        while role and role.pk not in seen:
            seen.add(role.pk)
            chain.append(role)
            role = role.parent
        # Task discussion is separate from task editing. Existing member access
        # remains enabled unless a role or per-member override explicitly denies it.
        allowed = permission == "comment_tasks" or surface_default(permission)
        for item in reversed(chain):
            if permission in item.permissions:
                allowed = item.permissions[permission] is True
        return allowed


class WorkspaceRole(models.Model):
    """Workspace-specific role with an optional parent for permission inheritance."""

    class Preset(models.TextChoices):
        MANAGEMENT = "MANAGEMENT", "Management"
        BUSINESS_ANALYST = "BUSINESS_ANALYST", "Business Analyst"
        DEVELOPER = "DEVELOPER", "Developer"

    preset = models.CharField(max_length=16, choices=Preset.choices, null=True, blank=True)
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="roles")
    name = models.CharField(max_length=80)
    description = models.CharField(max_length=240, blank=True)
    parent = models.ForeignKey("self", null=True, blank=True, on_delete=models.SET_NULL, related_name="child_roles")
    permissions = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("name",)
        constraints = [
            models.UniqueConstraint(fields=("workspace", "name"), name="workspace_role_name_uniq"),
            models.UniqueConstraint(fields=("workspace", "preset"), name="workspace_role_preset_uniq"),
        ]

    def __str__(self):
        return self.name


class WorkspaceReportingManagerHistory(models.Model):
    """Auditable, effective-dated history of a workspace member's reporting line."""
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="reporting_history")
    employee_membership = models.ForeignKey(WorkspaceMembership, null=True, on_delete=models.SET_NULL, related_name="reporting_history")
    manager_membership = models.ForeignKey(WorkspaceMembership, null=True, blank=True, on_delete=models.SET_NULL, related_name="managed_reporting_history")
    manager_agent = models.ForeignKey(WorkspaceAgent, null=True, blank=True, on_delete=models.SET_NULL, related_name="managed_reporting_history")
    employee_name_snapshot = models.CharField(max_length=180)
    manager_name_snapshot = models.CharField(max_length=180, blank=True)
    effective_from = models.DateTimeField(default=timezone.now)
    effective_until = models.DateTimeField(null=True, blank=True)
    changed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="reporting_history_changes")

    class Meta:
        ordering = ("-effective_from",)
        constraints = [
            models.UniqueConstraint(fields=("employee_membership",), condition=models.Q(effective_until__isnull=True, employee_membership__isnull=False), name="workspace_reporting_active_uniq"),
            models.CheckConstraint(condition=~(models.Q(manager_membership__isnull=False) & models.Q(manager_agent__isnull=False)), name="workspace_reporting_one_manager_type"),
        ]
        indexes = [models.Index(fields=("workspace", "employee_membership", "effective_from"), name="ws_reporting_history_idx")]


class WorkspacePresenceHour(models.Model):
    """One privacy-minimized presence sample per member and workspace-local hour."""

    membership = models.ForeignKey(WorkspaceMembership, on_delete=models.CASCADE, related_name="presence_hours")
    hour_started_at = models.DateTimeField()

    class Meta:
        constraints = [models.UniqueConstraint(fields=("membership", "hour_started_at"), name="workspace_presence_hour_uniq")]
        indexes = [models.Index(fields=("hour_started_at", "membership"), name="workspace_presence_hour_idx")]


class Team(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="teams")
    parent_team = models.ForeignKey("self", null=True, blank=True, on_delete=models.SET_NULL, related_name="child_teams")
    name = models.CharField(max_length=100)
    description = models.CharField(max_length=500, blank=True)
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="created_teams")
    members = models.ManyToManyField(WorkspaceMembership, through="TeamMembership", related_name="teams")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("name",)
        constraints = [models.UniqueConstraint(fields=("workspace", "name"), name="workspace_team_name_uniq")]

    def __str__(self):
        return self.name


class TeamMembership(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    team = models.ForeignKey(Team, on_delete=models.CASCADE, related_name="team_memberships")
    membership = models.ForeignKey(WorkspaceMembership, on_delete=models.CASCADE, related_name="team_memberships")
    manager = models.ForeignKey("self", null=True, blank=True, on_delete=models.SET_NULL, related_name="direct_reports")
    manager_agent = models.ForeignKey("TeamAgentMembership", null=True, blank=True, on_delete=models.SET_NULL, related_name="human_direct_reports")
    added_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("team", "membership"), name="team_membership_uniq"),
            models.CheckConstraint(condition=~(models.Q(manager__isnull=False) & models.Q(manager_agent__isnull=False)), name="team_human_one_manager_type"),
        ]


class TeamAgentMembership(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    team = models.ForeignKey(Team, on_delete=models.CASCADE, related_name="agent_memberships")
    agent = models.ForeignKey(WorkspaceAgent, on_delete=models.CASCADE, related_name="team_memberships")
    manager = models.ForeignKey("self", null=True, blank=True, on_delete=models.SET_NULL, related_name="direct_reports")
    manager_member = models.ForeignKey(TeamMembership, null=True, blank=True, on_delete=models.SET_NULL, related_name="agent_direct_reports")
    added_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("added_at", "agent__name")
        constraints = [
            models.UniqueConstraint(fields=("team", "agent"), name="team_agent_membership_uniq"),
            models.CheckConstraint(condition=~(models.Q(manager__isnull=False) & models.Q(manager_member__isnull=False)), name="team_agent_one_manager_type"),
        ]

    def __str__(self):
        return f"{self.agent} · {self.team}"


class TeamStandup(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    team = models.ForeignKey(Team, on_delete=models.CASCADE, related_name="standups")
    membership = models.ForeignKey(WorkspaceMembership, on_delete=models.CASCADE, related_name="team_standups")
    date = models.DateField()
    yesterday = models.CharField(max_length=1200, blank=True)
    today = models.CharField(max_length=1200, blank=True)
    blockers = models.CharField(max_length=1200, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("-date", "membership__user__email")
        constraints = [models.UniqueConstraint(fields=("team", "membership", "date"), name="team_standup_day_user_uniq")]


class TeamBookmark(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    team = models.ForeignKey(Team, on_delete=models.CASCADE, related_name="bookmarks")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="team_bookmarks")
    task = models.ForeignKey("home.HomeTask", null=True, blank=True, on_delete=models.SET_NULL, related_name="team_bookmarks")
    label = models.CharField(max_length=150, blank=True)
    url = models.URLField(max_length=2000, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at", "label")
        indexes = [models.Index(fields=("team", "created_at"), name="team_bookmark_recent_idx")]


class WorkspaceTimeOff(models.Model):
    class Kind(models.TextChoices):
        VACATION = "VACATION", "Vacation"
        SICK = "SICK", "Sick leave"
        PERSONAL = "PERSONAL", "Personal"
        OTHER = "OTHER", "Other"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="time_off")
    membership = models.ForeignKey(WorkspaceMembership, on_delete=models.CASCADE, related_name="time_off")
    start_date = models.DateField()
    end_date = models.DateField()
    kind = models.CharField(max_length=12, choices=Kind.choices, default=Kind.VACATION)
    note = models.CharField(max_length=500, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="created_time_off")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("start_date", "membership__user__email")
        indexes = [models.Index(fields=("workspace", "start_date", "end_date"), name="timeoff_workspace_dates_idx")]


class WorkspaceInvitation(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="invitations")
    email = models.EmailField()
    role = models.CharField(max_length=8, choices=(("ADMIN", "Admin"), ("MEMBER", "Member")), default="MEMBER")
    token_hash = models.CharField(max_length=64, unique=True)
    invited_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="sent_workspace_invitations")
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    accepted_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)

    profile = models.JSONField(default=dict, blank=True)
    onboarding = models.BooleanField(default=False)
    team = models.ForeignKey("Team", null=True, blank=True, on_delete=models.SET_NULL, related_name="invitations")
    team_name = models.CharField(max_length=100, blank=True)
    delivery_state = models.CharField(max_length=12, blank=True)
    last_delivery_attempt_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ("-created_at",)
        indexes = [models.Index(fields=("workspace", "email", "expires_at"), name="workspace_invite_lookup_idx")]


class AuditEvent(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey(Workspace, on_delete=models.CASCADE, related_name="audit_events")
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="workspace_audit_events")
    action = models.CharField(max_length=64)
    entity_type = models.CharField(max_length=40)
    entity_id = models.CharField(max_length=64)
    metadata = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at",)
        indexes = [models.Index(fields=("workspace", "-created_at"), name="workspace_audit_recent_idx")]


class WorkspaceApiKey(models.Model):
    membership = models.ForeignKey(WorkspaceMembership, on_delete=models.CASCADE, related_name="integration_keys")
    label = models.CharField(max_length=100)
    prefix = models.CharField(max_length=20)
    digest = models.CharField(max_length=64, unique=True, editable=False)
    scopes = models.JSONField(default=list)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    last_used_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ("-created_at", "-pk")
