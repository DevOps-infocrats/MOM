import uuid

from django.conf import settings
from django.db import models
from django.db.models import Q
from django.utils import timezone


class HomeTask(models.Model):
    class AccountabilitySource(models.TextChoices):
        NONE = "NONE", "Not assigned"
        MANAGER = "MANAGER", "Reporting manager"
        MANUAL = "MANUAL", "Manual override"

    class Status(models.TextChoices):
        TODO = "TODO", "To do"
        ASSIGNED = "ASSIGNED", "Assigned"
        IN_PROGRESS = "IN_PROGRESS", "In Progress"
        DEPLOYED = "DEPLOYED", "Deployed"
        TESTING = "TESTING", "Testing"
        DONE = "DONE", "Done"
        BLOCKED = "BLOCKED", "Blocked"

    class Priority(models.TextChoices):
        URGENT = "URGENT", "Urgent"
        HIGH = "HIGH", "High"
        NORMAL = "NORMAL", "Normal"
        LOW = "LOW", "Low"

    class TaskType(models.TextChoices):
        TASK = "TASK", "Task"
        MILESTONE = "MILESTONE", "Milestone"
        FORM_RESPONSE = "FORM_RESPONSE", "Form response"
        MEETING_NOTE = "MEETING_NOTE", "Meeting note"

    class ReviewPolicy(models.TextChoices):
        NONE = "NONE", "No review"
        ANY = "ANY", "Any reviewer"
        ALL = "ALL", "All reviewers"
        QUORUM = "QUORUM", "Quorum"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="tasks")
    team = models.ForeignKey("workspaces.Team", null=True, blank=True, on_delete=models.SET_NULL, related_name="tasks")
    work_list = models.ForeignKey("hierarchy.WorkList", null=True, blank=True, on_delete=models.SET_NULL, related_name="tasks")
    work_group = models.ForeignKey("hierarchy.ListGroup", null=True, blank=True, on_delete=models.SET_NULL, related_name="tasks")
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="home_tasks")
    accountable_membership = models.ForeignKey("workspaces.WorkspaceMembership", null=True, blank=True, on_delete=models.SET_NULL, related_name="accountable_tasks")
    accountability_source = models.CharField(max_length=8, choices=AccountabilitySource.choices, default=AccountabilitySource.NONE)
    title = models.CharField(max_length=240)
    description = models.TextField(blank=True)
    status = models.CharField(max_length=32, default=Status.TODO)
    priority = models.CharField(max_length=8, choices=Priority.choices, default=Priority.NORMAL)
    task_type = models.CharField(max_length=20, choices=TaskType.choices, default=TaskType.TASK)
    project_wbs_position = models.PositiveIntegerField(null=True, blank=True)
    due_at = models.DateTimeField(null=True, blank=True)
    scheduled_work_days = models.PositiveSmallIntegerField(null=True, blank=True)
    planned_due_at = models.DateTimeField(null=True, blank=True)
    actual_start_at = models.DateTimeField(null=True, blank=True)
    # Planned duration is wall-clock working time; estimated effort remains separate.
    planned_start_date = models.DateField(null=True, blank=True)
    planned_start_at = models.DateTimeField(null=True, blank=True)
    planned_duration_minutes = models.PositiveIntegerField(null=True, blank=True)
    dependency_buffer_minutes = models.PositiveIntegerField(default=0)
    schedule_buffer_days = models.PositiveSmallIntegerField(default=0)
    progress_percent = models.PositiveSmallIntegerField(default=0)
    time_estimate_minutes = models.PositiveIntegerField(null=True, blank=True)
    tags = models.JSONField(default=list, blank=True)
    checklist = models.JSONField(default=list, blank=True)
    blocked_by = models.ManyToManyField("self", symmetrical=False, blank=True, related_name="blocks")
    assignees = models.ManyToManyField(settings.AUTH_USER_MODEL, related_name="assigned_home_tasks", blank=True)
    reviewers = models.ManyToManyField(settings.AUTH_USER_MODEL, related_name="review_home_tasks", blank=True)
    review_policy = models.CharField(max_length=8, choices=ReviewPolicy.choices, default=ReviewPolicy.NONE)
    review_quorum = models.PositiveSmallIntegerField(default=1)
    parent = models.ForeignKey("self", null=True, blank=True, on_delete=models.CASCADE, related_name="subtasks")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    archived_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ("due_at", "created_at")
        indexes = [models.Index(fields=("owner", "status", "due_at"))]
        constraints = [models.CheckConstraint(condition=models.Q(progress_percent__lte=100), name="home_task_progress_percent_lte_100")]


class HomeTaskAttachment(models.Model):
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="attachments")
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    uploaded_at = models.DateTimeField(null=True, db_index=True)
    name = models.CharField(max_length=255)
    size = models.PositiveIntegerField()
    content = models.BinaryField(editable=False)


class WorkspaceDocument(models.Model):
    """A file stored directly in a workspace or its portfolio."""

    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="documents")
    portfolio = models.ForeignKey("hierarchy.WorkList", on_delete=models.CASCADE, null=True, blank=True, related_name="documents")
    name = models.CharField(max_length=255)
    size = models.PositiveIntegerField()
    content = models.BinaryField(editable=False)
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    uploaded_at = models.DateTimeField(auto_now_add=True, db_index=True)


class HomeTaskBrdVersion(models.Model):
    """Immutable uploaded requirements documents for a task."""

    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="brd_versions")
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    version = models.PositiveIntegerField()
    name = models.CharField(max_length=255)
    size = models.PositiveIntegerField()
    content = models.BinaryField(editable=False)
    uploaded_at = models.DateTimeField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("task", "version"), name="home_unique_task_brd_version"),
        ]


class HomeTaskAccountabilityHistory(models.Model):
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="accountability_history")
    previous_membership = models.ForeignKey("workspaces.WorkspaceMembership", null=True, blank=True, on_delete=models.SET_NULL, related_name="accountability_history_previous")
    accountable_membership = models.ForeignKey("workspaces.WorkspaceMembership", null=True, blank=True, on_delete=models.SET_NULL, related_name="accountability_history_current")
    previous_name_snapshot = models.CharField(max_length=180, blank=True)
    accountable_name_snapshot = models.CharField(max_length=180, blank=True)
    source = models.CharField(max_length=8, choices=HomeTask.AccountabilitySource.choices, default=HomeTask.AccountabilitySource.NONE)
    reason = models.CharField(max_length=32)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="task_accountability_changes")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at",)
        indexes = [models.Index(fields=("task", "created_at"), name="task_account_history_idx")]


class HomeTaskAssigneeAllocation(models.Model):
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="assignee_allocations")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="home_task_allocations")
    allocation_percent = models.PositiveSmallIntegerField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("task", "user"), name="home_task_assignee_allocation_uniq"),
            models.CheckConstraint(condition=models.Q(allocation_percent__gte=1, allocation_percent__lte=100), name="home_task_assignee_allocation_percent_range"),
        ]


class HomeTaskAgentAssignment(models.Model):
    """Allocation of a task to an AI actor; agents are not login users."""
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="agent_assignments")
    agent = models.ForeignKey("workspaces.WorkspaceAgent", on_delete=models.CASCADE, related_name="task_assignments")
    allocation_percent = models.PositiveSmallIntegerField(default=100)
    assigned_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("task", "agent"), name="home_task_agent_assignment_uniq"),
            models.CheckConstraint(condition=models.Q(allocation_percent__gte=1, allocation_percent__lte=100), name="home_task_agent_allocation_range"),
        ]


class HomeTaskDependency(models.Model):
    class RelationType(models.TextChoices):
        FINISH_TO_START = "FS", "Blocks start"
        FINISH_TO_FINISH = "FF", "Blocks completion"
        INFORMATIONAL = "IN", "Informational"

    class ReleaseCondition(models.TextChoices):
        COMPLETE = "COMPLETE", "Predecessor complete"
        APPROVED = "APPROVED", "Predecessor approved"
        DEPLOYED = "DEPLOYED", "Predecessor deployed successfully"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    predecessor = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="successor_edges")
    successor = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="predecessor_edges")
    relation_type = models.CharField(max_length=2, choices=RelationType.choices, default=RelationType.FINISH_TO_START)
    release_condition = models.CharField(max_length=10, choices=ReleaseCondition.choices, default=ReleaseCondition.COMPLETE)
    buffer_override_minutes = models.PositiveIntegerField(null=True, blank=True)
    position = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("position", "created_at")
        constraints = [
            models.UniqueConstraint(fields=("predecessor", "successor"), name="home_task_dependency_edge_uniq"),
            models.CheckConstraint(condition=~models.Q(predecessor=models.F("successor")), name="home_task_dependency_no_self"),
        ]


class HomeTaskScheduleRevision(models.Model):
    class Kind(models.TextChoices):
        BASELINE = "BASELINE", "Baseline"
        PLAN_CHANGE = "PLAN_CHANGE", "Plan change"
        FORECAST = "FORECAST", "Forecast change"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="schedule_revisions")
    revision = models.PositiveIntegerField()
    kind = models.CharField(max_length=16, choices=Kind.choices)
    planned_start_date = models.DateField(null=True, blank=True)
    planned_start_at = models.DateTimeField(null=True, blank=True)
    due_at = models.DateTimeField(null=True, blank=True)
    planned_duration_minutes = models.PositiveIntegerField(null=True, blank=True)
    dependency_buffer_minutes = models.PositiveIntegerField(default=0)
    forecast_start_at = models.DateTimeField(null=True, blank=True)
    forecast_finish_at = models.DateTimeField(null=True, blank=True)
    cause = models.CharField(max_length=60)
    cause_task = models.ForeignKey(HomeTask, null=True, blank=True, on_delete=models.SET_NULL, related_name="caused_schedule_revisions")
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="home_task_schedule_revisions")
    reason = models.CharField(max_length=500, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("revision",)
        constraints = [models.UniqueConstraint(fields=("task", "revision"), name="home_schedule_task_revision_uniq")]
        indexes = [models.Index(fields=("task", "created_at"))]


class HomeTaskDeploymentAttempt(models.Model):
    class Outcome(models.TextChoices):
        SUCCEEDED = "SUCCEEDED", "Succeeded"
        FAILED = "FAILED", "Failed"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="deployment_attempts")
    outcome = models.CharField(max_length=12, choices=Outcome.choices)
    environment = models.CharField(max_length=80, blank=True)
    version = models.CharField(max_length=120, blank=True)
    note = models.CharField(max_length=1000, blank=True)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="home_task_deployment_attempts")
    attempted_at = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ("-attempted_at", "-id")


class HomeTaskFieldDefinition(models.Model):
    class FieldType(models.TextChoices):
        TEXT = "TEXT", "Text"
        NUMBER = "NUMBER", "Number"
        DATE = "DATE", "Date"
        DROPDOWN = "DROPDOWN", "Dropdown"
        CHECKBOX = "CHECKBOX", "Checkbox"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="task_field_definitions")
    name = models.CharField(max_length=100)
    field_type = models.CharField(max_length=12, choices=FieldType.choices)
    options = models.JSONField(default=list, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="created_task_field_definitions")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("created_at", "name")
        constraints = [models.UniqueConstraint(fields=("workspace", "name"), name="home_task_field_workspace_name_uniq")]


class HomeTaskFieldValue(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="field_values")
    field = models.ForeignKey(HomeTaskFieldDefinition, on_delete=models.CASCADE, related_name="values")
    value = models.JSONField(null=True, blank=True)
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="updated_home_task_field_values")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("task", "field"), name="home_task_field_value_uniq")]


class HomeTaskCheckpoint(models.Model):
    class State(models.TextChoices):
        UPCOMING = "UPCOMING", "Upcoming"
        IN_PROGRESS = "IN_PROGRESS", "In progress"
        SUBMITTED = "SUBMITTED", "Submitted"
        ACCEPTED = "ACCEPTED", "Accepted"
        CHANGES_REQUESTED = "CHANGES_REQUESTED", "Changes requested"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="progress_checkpoints")
    sequence = models.PositiveSmallIntegerField()
    target_percent = models.PositiveSmallIntegerField()
    title = models.CharField(max_length=180)
    target_at = models.DateTimeField(null=True, blank=True)
    state = models.CharField(max_length=24, choices=State.choices, default=State.UPCOMING)
    created_at = models.DateTimeField(auto_now_add=True)
    class Meta:
        ordering = ("sequence",)
        constraints = [models.UniqueConstraint(fields=("task", "sequence"), name="home_checkpoint_task_sequence_uniq"), models.CheckConstraint(condition=models.Q(target_percent__gt=0, target_percent__lte=100), name="home_checkpoint_percent_range")]


class HomeTaskWorkItem(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="work_items")
    sequence = models.PositiveSmallIntegerField()
    title = models.CharField(max_length=180)
    weight_percent = models.PositiveSmallIntegerField()
    target_at = models.DateTimeField(null=True, blank=True)
    is_completed = models.BooleanField(default=False)
    completed_at = models.DateTimeField(null=True, blank=True)
    completed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="completed_home_task_work_items")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("sequence",)
        constraints = [
            models.UniqueConstraint(fields=("task", "sequence"), name="home_work_item_task_sequence_uniq"),
            models.CheckConstraint(condition=models.Q(weight_percent__gt=0, weight_percent__lte=100), name="home_work_item_weight_range"),
        ]


class HomeTaskWorkItemComment(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    work_item = models.ForeignKey(HomeTaskWorkItem, on_delete=models.CASCADE, related_name="comments")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="home_work_item_comments")
    body = models.TextField(max_length=4000)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("created_at", "id")


class HomeTaskTimeEntry(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="time_entries")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="home_task_time_entries")
    duration_minutes = models.PositiveIntegerField()
    note = models.CharField(max_length=500, blank=True)
    is_billable = models.BooleanField(default=False)
    tags = models.JSONField(default=list, blank=True)
    started_at = models.DateTimeField(default=timezone.now)
    created_at = models.DateTimeField(auto_now_add=True)
    class Meta:
        ordering = ("-started_at",)
        constraints = [models.CheckConstraint(condition=models.Q(duration_minutes__gt=0), name="home_time_entry_duration_positive")]


class HomeTaskTimer(models.Model):
    """One active timer per user; stopping it creates an immutable time entry."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="active_timers")
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="active_home_task_timer")
    started_at = models.DateTimeField(default=timezone.now)
    note = models.CharField(max_length=500, blank=True)
    is_billable = models.BooleanField(default=False)
    tags = models.JSONField(default=list, blank=True)


class HomeTaskProgressUpdate(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="progress_updates")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="home_task_progress_updates")
    progress_percent = models.PositiveSmallIntegerField()
    note = models.CharField(max_length=500)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at",)
        constraints = [models.CheckConstraint(condition=models.Q(progress_percent__lte=100), name="home_progress_update_percent_lte_100")]


class HomeTaskReviewCycle(models.Model):
    class State(models.TextChoices):
        PENDING = "PENDING", "Pending"
        APPROVED = "APPROVED", "Approved"
        CHANGES_REQUESTED = "CHANGES_REQUESTED", "Changes requested"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="review_cycles")
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="requested_home_task_reviews")
    reviewers = models.ManyToManyField(settings.AUTH_USER_MODEL, related_name="assigned_home_task_review_cycles")
    policy = models.CharField(max_length=8, choices=HomeTask.ReviewPolicy.choices)
    quorum_required = models.PositiveSmallIntegerField(default=1)
    state = models.CharField(max_length=24, choices=State.choices, default=State.PENDING)
    created_at = models.DateTimeField(auto_now_add=True)
    closed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ("-created_at",)


class HomeTaskReviewDecision(models.Model):
    class Decision(models.TextChoices):
        APPROVE = "APPROVE", "Approve"
        CHANGES_REQUESTED = "CHANGES_REQUESTED", "Request changes"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    cycle = models.ForeignKey(HomeTaskReviewCycle, on_delete=models.CASCADE, related_name="decisions")
    reviewer = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="home_task_review_decisions")
    decision = models.CharField(max_length=24, choices=Decision.choices)
    note = models.CharField(max_length=500, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("created_at",)
        constraints = [models.UniqueConstraint(fields=("cycle", "reviewer"), name="home_review_decision_cycle_user_uniq")]


class HomeTaskStatus(models.Model):
    class Category(models.TextChoices):
        NOT_STARTED = "NOT_STARTED", "Not started"
        ACTIVE = "ACTIVE", "Active"
        DONE = "DONE", "Done"
        CLOSED = "CLOSED", "Closed"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="task_statuses")
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="home_task_statuses")
    name = models.CharField(max_length=32)
    color = models.CharField(max_length=7, default="#7B68EE")
    category = models.CharField(max_length=12, choices=Category.choices, default=Category.ACTIVE)
    position = models.PositiveSmallIntegerField(default=0)
    class Meta:
        ordering = ("position", "name")
        constraints = [models.UniqueConstraint(fields=("workspace", "name"), name="home_task_status_workspace_name_uniq")]


class HomeComment(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="comments")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="home_comments")
    assignee = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="assigned_home_comments")
    parent = models.ForeignKey("self", null=True, blank=True, on_delete=models.CASCADE, related_name="replies")
    body = models.TextField(blank=True)
    resolved_at = models.DateTimeField(null=True, blank=True)
    is_read = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at",)


class WorkspaceBlockerRecipient(models.Model):
    membership = models.OneToOneField(
        "workspaces.WorkspaceMembership", on_delete=models.CASCADE, related_name="blocker_recipient",
    )


class HomeTaskBlocker(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="blockers")
    reporter = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    recipient = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    resolved_at = models.DateTimeField(null=True, blank=True)
    description = models.TextField()
    pending_days = models.PositiveSmallIntegerField(null=True, blank=True)
    pending_reason = models.TextField(blank=True)
    pending_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")

    class Meta:
        ordering = ("-created_at", "-pk")


class HomeTaskBlockerEntry(models.Model):
    blocker = models.ForeignKey(HomeTaskBlocker, on_delete=models.CASCADE, related_name="entries")
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    kind = models.CharField(max_length=12)
    body = models.TextField(blank=True)
    days = models.PositiveSmallIntegerField(null=True, blank=True)
    previous_due_at = models.DateTimeField(null=True, blank=True)
    due_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("created_at", "pk")


class HomeInboxItem(models.Model):
    class Kind(models.TextChoices):
        GENERAL = "GENERAL", "General update"
        TASK_CREATED = "TASK_CREATED", "Task created"
        TASK_BLOCKER = "TASK_BLOCKER", "Task blocker"

    class State(models.TextChoices):
        PRIMARY = "PRIMARY", "Primary"
        OTHER = "OTHER", "Other"
        LATER = "LATER", "Later"
        CLEARED = "CLEARED", "Cleared"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="home_inbox")
    # Legacy notifications have no reliable workspace attribution. Keep them stored but out of scoped feeds.
    workspace = models.ForeignKey("workspaces.Workspace", null=True, on_delete=models.CASCADE, related_name="inbox_items")
    kind = models.CharField(max_length=16, choices=Kind.choices, default=Kind.GENERAL)
    task = models.ForeignKey(HomeTask, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    blocker = models.ForeignKey(HomeTaskBlocker, null=True, blank=True, on_delete=models.CASCADE, related_name="+")
    title = models.CharField(max_length=240)
    summary = models.TextField(blank=True)
    state = models.CharField(max_length=8, choices=State.choices, default=State.PRIMARY)
    is_read = models.BooleanField(default=False)
    created_at = models.DateTimeField(default=timezone.now)
    snoozed_until = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ("-created_at",)
        constraints = [models.UniqueConstraint(fields=("user", "blocker"), condition=Q(blocker__isnull=False),
                                               name="home_inbox_unique_task_blocker_user")]


class HomeOverviewPreference(models.Model):
    """Private Overview widget layout for one member in one workspace."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="overview_preferences")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="home_overview_preferences")
    widgets = models.JSONField(default=list)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("workspace", "user"), name="home_overview_pref_workspace_user_uniq")]


class HomeTaskViewPreference(models.Model):
    """Private table, Gantt, and calendar settings for a member's overview scope."""
    class Scope(models.TextChoices):
        ALL_WORKSPACES = "ALL_WORKSPACES", "All workspaces"
        WORKSPACE = "WORKSPACE", "Workspace"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="home_task_view_preferences")
    scope = models.CharField(max_length=20, choices=Scope.choices, default=Scope.ALL_WORKSPACES)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, null=True, blank=True, related_name="task_view_preferences")
    configuration = models.JSONField(default=dict)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=(Q(scope="ALL_WORKSPACES", workspace__isnull=True) | Q(scope="WORKSPACE", workspace__isnull=False)),
                name="home_task_view_pref_scope_workspace_check",
            ),
            models.UniqueConstraint(fields=("user",), condition=Q(scope="ALL_WORKSPACES"), name="home_task_view_pref_all_user_uniq"),
            models.UniqueConstraint(fields=("user", "workspace"), condition=Q(scope="WORKSPACE"), name="home_task_view_pref_workspace_user_uniq"),
        ]


class HomePost(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="posts")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="home_posts")
    title = models.CharField(max_length=200, blank=True)
    body = models.TextField()
    channel = models.CharField(max_length=120, default="General")
    post_type = models.CharField(max_length=24, default="POST")
    mentioned_users = models.ManyToManyField(settings.AUTH_USER_MODEL, blank=True, related_name="mentioned_in_home_posts")
    mention_all = models.BooleanField(default=False)
    scheduled_for = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("-created_at",)


class HomeMeeting(models.Model):
    class MomStatus(models.TextChoices):
        PREPARING = "PREPARING", "Preparing"
        IN_PROGRESS = "IN_PROGRESS", "In progress"
        DRAFT = "DRAFT", "Draft"
        IN_REVIEW = "IN_REVIEW", "In review"
        PUBLISHED = "PUBLISHED", "Published"
        ARCHIVED = "ARCHIVED", "Archived"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="meetings")
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="home_meetings")
    title = models.CharField(max_length=200)
    starts_at = models.DateTimeField()
    ends_at = models.DateTimeField()
    notes = models.TextField(blank=True)
    notes_rich = models.TextField(blank=True)
    capture_teams_notes = models.BooleanField(default=False)
    teams_notes_checked_at = models.DateTimeField(null=True, blank=True)
    summary = models.TextField(blank=True)
    mom_status = models.CharField(max_length=16, choices=MomStatus.choices, default=MomStatus.PREPARING)
    published_at = models.DateTimeField(null=True, blank=True)
    participants = models.JSONField(default=list, blank=True)
    class Template(models.TextChoices):
        BLANK = "BLANK", "Blank"
        WEEKLY_REVIEW = "WEEKLY_REVIEW", "Weekly review"
        STANDUP = "STANDUP", "Standup"
        RETROSPECTIVE = "RETROSPECTIVE", "Retrospective"
        ONE_ON_ONE = "ONE_ON_ONE", "1:1"
        CLIENT_CALL = "CLIENT_CALL", "Client call"

    class Sharing(models.TextChoices):
        WORKSPACE = "WORKSPACE", "Workspace"
        ATTENDEES = "ATTENDEES", "Attendees only"

    time_zone = models.CharField(max_length=64, blank=True)
    location_or_link = models.CharField(max_length=2048, blank=True)
    template = models.CharField(max_length=20, choices=Template.choices, default=Template.BLANK)
    sharing = models.CharField(max_length=10, choices=Sharing.choices, default=Sharing.WORKSPACE)
    project = models.ForeignKey("project_planning.Project", null=True, blank=True, on_delete=models.SET_NULL, related_name="meetings")
    teams_event_id = models.CharField(max_length=512, null=True, blank=True)
    teams_join_url = models.URLField(max_length=2048, blank=True)
    teams_web_url = models.URLField(max_length=2048, blank=True)
    teams_last_synced_at = models.DateTimeField(null=True, blank=True)
    zoom_meeting_id = models.CharField(max_length=64, null=True, blank=True)
    zoom_join_url = models.URLField(max_length=2048, blank=True)
    zoom_last_synced_at = models.DateTimeField(null=True, blank=True)
    google_event_id = models.CharField(max_length=1024, null=True, blank=True)
    google_meet_url = models.URLField(max_length=2048, blank=True)
    google_last_synced_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("starts_at",)
        indexes = [
            models.Index(fields=("workspace", "starts_at"), name="home_meet_workspace_start_idx"),
            models.Index(fields=("workspace", "mom_status"), name="home_meet_workspace_status_idx"),
        ]
        constraints = [
            models.UniqueConstraint(fields=("workspace", "owner", "teams_event_id"), condition=models.Q(teams_event_id__isnull=False), name="home_meeting_teams_event_once"),
            models.UniqueConstraint(fields=("workspace", "owner", "zoom_meeting_id"), condition=models.Q(zoom_meeting_id__isnull=False), name="home_meeting_zoom_event_once"),
            models.UniqueConstraint(fields=("workspace", "owner", "google_event_id"), condition=models.Q(google_event_id__isnull=False), name="home_meeting_google_event_once"),
        ]


class HomeMeetingAttendee(models.Model):
    class Role(models.TextChoices):
        REQUIRED = "REQUIRED", "Required"
        OPTIONAL = "OPTIONAL", "Optional"

    meeting = models.ForeignKey(HomeMeeting, on_delete=models.CASCADE, related_name="attendees")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)
    email = models.EmailField()
    role = models.CharField(max_length=8, choices=Role.choices, default=Role.REQUIRED)

    class Meta:
        ordering = ("id",)
        constraints = [
            models.UniqueConstraint(fields=("meeting", "user"), condition=models.Q(user__isnull=False), name="home_meet_attendee_user_once"),
            models.UniqueConstraint(models.F("meeting"), models.functions.Lower("email"), name="home_meet_attendee_email_once"),
        ]


class IntegrationOAuthState(models.Model):
    """One-time OAuth transaction state bound to a user and active workspace."""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    provider = models.CharField(max_length=48)
    state_hash = models.CharField(max_length=64, unique=True)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="integration_oauth_states")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="integration_oauth_states")
    code_verifier = models.CharField(max_length=128, blank=True)
    expires_at = models.DateTimeField()
    created_at = models.DateTimeField(auto_now_add=True)


class IntegrationConnection(models.Model):
    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        EXPIRED = "expired", "Expired"
        REVOKED = "revoked", "Revoked"
        ERROR = "error", "Error"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    provider = models.CharField(max_length=48)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="integration_connections")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="integration_connections")
    external_account_id = models.CharField(max_length=256, blank=True)
    external_account_email = models.EmailField(blank=True)
    display_name = models.CharField(max_length=240, blank=True)
    scopes = models.JSONField(default=list, blank=True)
    access_token_encrypted = models.TextField(blank=True)
    refresh_token_encrypted = models.TextField()
    expires_at = models.DateTimeField(null=True, blank=True)
    token_type = models.CharField(max_length=40, default="Bearer")
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.ACTIVE)
    connected_at = models.DateTimeField(auto_now_add=True)
    last_refreshed_at = models.DateTimeField(null=True, blank=True)
    last_error = models.CharField(max_length=160, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("workspace", "user", "provider"), name="home_integration_user_provider_once")]
        indexes = [models.Index(fields=("workspace", "provider", "status"), name="home_integration_scope_idx")]


class TeamsOAuthState(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    state_hash = models.CharField(max_length=64, unique=True)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="teams_oauth_states")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="teams_oauth_states")
    code_verifier = models.CharField(max_length=128)
    expires_at = models.DateTimeField()
    created_at = models.DateTimeField(auto_now_add=True)


class MicrosoftTeamsConnection(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="teams_connections")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="teams_connections")
    tenant_id = models.CharField(max_length=128, blank=True)
    microsoft_user_id = models.CharField(max_length=128)
    display_name = models.CharField(max_length=240, blank=True)
    email = models.EmailField(blank=True)
    refresh_token_encrypted = models.TextField()
    connected_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("workspace", "user"), name="home_teams_connection_per_user")]


class ZoomOAuthState(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    state_hash = models.CharField(max_length=64, unique=True)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="zoom_oauth_states")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="zoom_oauth_states")
    expires_at = models.DateTimeField()
    created_at = models.DateTimeField(auto_now_add=True)


class ZoomConnection(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="zoom_connections")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="zoom_connections")
    zoom_user_id = models.CharField(max_length=128)
    display_name = models.CharField(max_length=240, blank=True)
    email = models.EmailField(blank=True)
    refresh_token_encrypted = models.TextField()
    connected_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("workspace", "user"), name="home_zoom_connection_per_user")]


class HomeMeetingAgendaItem(models.Model):
    class State(models.TextChoices):
        OPEN = "OPEN", "Open"
        DISCUSSED = "DISCUSSED", "Discussed"
        DEFERRED = "DEFERRED", "Deferred"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    meeting = models.ForeignKey(HomeMeeting, on_delete=models.CASCADE, related_name="agenda_items")
    title = models.CharField(max_length=240)
    details = models.TextField(blank=True)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="meeting_agenda_items")
    planned_minutes = models.PositiveSmallIntegerField(null=True, blank=True)
    capture_key = models.CharField(max_length=64, null=True, blank=True)
    capture_timestamp = models.CharField(max_length=20, blank=True)
    state = models.CharField(max_length=12, choices=State.choices, default=State.OPEN)
    position = models.PositiveSmallIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("position", "created_at")
        constraints = [models.UniqueConstraint(fields=("meeting", "capture_key"), name="home_meeting_transcript_cue_once")]


class HomeMeetingDecision(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    meeting = models.ForeignKey(HomeMeeting, on_delete=models.CASCADE, related_name="decisions")
    agenda_item = models.ForeignKey(HomeMeetingAgendaItem, null=True, blank=True, on_delete=models.SET_NULL, related_name="decisions")
    text = models.TextField()
    rationale = models.TextField(blank=True)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="meeting_decisions_owned")
    decided_on = models.DateField(null=True, blank=True)
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="meeting_decisions_recorded")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("created_at",)


class HomeMeetingActionItem(models.Model):
    class State(models.TextChoices):
        OPEN = "OPEN", "Open"
        CONVERTED = "CONVERTED", "Task created"
        CANCELLED = "CANCELLED", "Cancelled"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    meeting = models.ForeignKey(HomeMeeting, on_delete=models.CASCADE, related_name="action_items")
    agenda_item = models.ForeignKey(HomeMeetingAgendaItem, null=True, blank=True, on_delete=models.SET_NULL, related_name="action_items")
    title = models.CharField(max_length=240)
    description = models.TextField(blank=True)
    team = models.ForeignKey("workspaces.Team", null=True, blank=True, on_delete=models.SET_NULL, related_name="meeting_action_items")
    assignees = models.ManyToManyField(settings.AUTH_USER_MODEL, related_name="meeting_action_items", blank=True)
    reviewers = models.ManyToManyField(settings.AUTH_USER_MODEL, related_name="meeting_action_reviews", blank=True)
    due_at = models.DateTimeField(null=True, blank=True)
    time_estimate_minutes = models.PositiveIntegerField(null=True, blank=True)
    priority = models.CharField(max_length=8, choices=HomeTask.Priority.choices, default=HomeTask.Priority.NORMAL)
    dependency_tasks = models.ManyToManyField(HomeTask, blank=True, related_name="meeting_action_dependencies")
    state = models.CharField(max_length=12, choices=State.choices, default=State.OPEN)
    task = models.OneToOneField(HomeTask, null=True, blank=True, on_delete=models.SET_NULL, related_name="meeting_action_item")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="meeting_action_items_created")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("created_at",)


class MemberTaskPriority(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    membership = models.ForeignKey("workspaces.WorkspaceMembership", on_delete=models.CASCADE, related_name="task_priorities")
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, related_name="member_priorities")
    position = models.PositiveSmallIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("position", "created_at")
        constraints = [models.UniqueConstraint(fields=("membership", "task"), name="member_task_priority_uniq")]
        indexes = [models.Index(fields=("membership", "position"), name="member_priority_order_idx")]


class HomeTaskTeamShare(models.Model):
    """A team can collaborate on exactly this task, not its list or project."""

    task = models.ForeignKey("HomeTask", on_delete=models.CASCADE, related_name="team_shares")
    team = models.ForeignKey("workspaces.Team", on_delete=models.CASCADE, related_name="shared_tasks")

    class Meta:
        constraints = [models.UniqueConstraint(fields=("task", "team"), name="home_task_team_share_uniq")]

class WatcherGrant(models.Model):
    class Mode(models.TextChoices):
        VIEW = "VIEW", "View only"
        MANAGE = "MANAGE", "Manage work"
        EXCLUDE = "EXCLUDE", "Excluded from task"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    member = models.ForeignKey("workspaces.WorkspaceMembership", on_delete=models.CASCADE, related_name="watcher_grants")
    task = models.ForeignKey(HomeTask, on_delete=models.CASCADE, null=True, blank=True, related_name="watcher_grants")
    portfolio = models.ForeignKey("hierarchy.WorkList", on_delete=models.CASCADE, null=True, blank=True, related_name="watcher_grants")
    whole_workspace = models.BooleanField(default=False)
    mode = models.CharField(max_length=7, choices=Mode.choices, default=Mode.VIEW)
    granted_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=(Q(whole_workspace=True, task__isnull=True, portfolio__isnull=True)
                                              | Q(whole_workspace=False, task__isnull=False, portfolio__isnull=True)
                                              | Q(whole_workspace=False, task__isnull=True, portfolio__isnull=False)),
                                   name="watcher_exactly_one_target"),
            models.CheckConstraint(condition=~Q(mode="EXCLUDE") | Q(task__isnull=False), name="watcher_exclusion_requires_task"),
            models.UniqueConstraint(fields=("member",), condition=Q(whole_workspace=True), name="watcher_unique_member_workspace"),
            models.UniqueConstraint(fields=("member", "task"), condition=Q(task__isnull=False), name="watcher_unique_member_task"),
            models.UniqueConstraint(fields=("member", "portfolio"), condition=Q(portfolio__isnull=False), name="watcher_unique_member_portfolio"),
        ]

# Register the Delivery Insights models with this Django app.
from .delivery_models import DeliveryCommitment, DeliveryWait  # noqa: E402,F401
