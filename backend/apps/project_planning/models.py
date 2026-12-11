"""Project metadata and access; hierarchy and task records remain canonical."""
import uuid

from django.db import models
from django.db.models import F, Q


class Project(models.Model):
    class Status(models.TextChoices):
        DRAFT = "DRAFT", "Draft"
        ACTIVE = "ACTIVE", "Active"
        ON_HOLD = "ON_HOLD", "On hold"
        COMPLETE = "COMPLETE", "Complete"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="projects")
    space = models.ForeignKey("hierarchy.Space", on_delete=models.PROTECT, related_name="projects")
    root_folder = models.OneToOneField("hierarchy.Folder", on_delete=models.PROTECT, related_name="anchored_project")
    owner_membership = models.ForeignKey("workspaces.WorkspaceMembership", on_delete=models.PROTECT, related_name="owned_projects")
    slug = models.SlugField(max_length=96)
    name = models.CharField(max_length=160)
    description = models.TextField(blank=True)
    goals = models.TextField(blank=True)
    success_criteria = models.TextField(blank=True)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.DRAFT)
    start_date = models.DateField(null=True, blank=True)
    target_end_date = models.DateField(null=True, blank=True)
    row_version = models.PositiveBigIntegerField(default=1)
    schedule_revision = models.PositiveBigIntegerField(default=0)
    archived_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("workspace", "space", "slug"), name="pp_project_slug_scope_uniq"),
            models.CheckConstraint(condition=Q(start_date__isnull=True) | Q(target_end_date__isnull=True) | Q(start_date__lte=F("target_end_date")), name="pp_project_dates_order"),
            models.CheckConstraint(condition=Q(row_version__gte=1), name="pp_project_positive_version"),
        ]
        indexes = [
            models.Index(fields=("workspace", "space", "status", "id"), condition=Q(archived_at__isnull=True), name="pp_project_live_idx"),
        ]


class ProjectGrant(models.Model):
    class Role(models.TextChoices):
        MANAGER = "MANAGER", "Project manager"
        MEMBER = "MEMBER", "Member"
        VIEWER = "VIEWER", "Viewer"

    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name="grants")
    membership = models.ForeignKey("workspaces.WorkspaceMembership", on_delete=models.CASCADE, related_name="project_grants")
    role = models.CharField(max_length=16, choices=Role.choices)
    granted_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("project", "membership"), name="pp_grant_member_uniq"),
            models.CheckConstraint(condition=Q(role__in=("MANAGER", "MEMBER", "VIEWER")), name="pp_grant_valid_role"),
        ]
        indexes = [models.Index(fields=("membership", "project"), name="pp_grant_member_idx")]


class ProjectList(models.Model):
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name="list_bindings")
    work_list = models.OneToOneField("hierarchy.WorkList", on_delete=models.PROTECT, related_name="project_binding")
    bound_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=("project", "work_list"), name="pp_list_lookup_idx")]


class ProjectTaskShare(models.Model):
    """Explicit read-only access to one referenced task, never its workspace."""
    reference = models.ForeignKey("project_planning.ProjectTaskReference", on_delete=models.CASCADE, related_name="shares")
    recipient = models.ForeignKey("workspaces.WorkspaceMembership", on_delete=models.CASCADE,
                                  related_name="shared_project_task_refs")

    class Meta:
        constraints = [models.UniqueConstraint(fields=("reference", "recipient"), name="pp_reference_recipient_uniq")]


class ProjectCommand(models.Model):
    """Only response identifiers are retained; replay rechecks present access."""
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE)
    actor = models.ForeignKey("workspaces.WorkspaceMembership", on_delete=models.CASCADE)
    key = models.UUIDField()
    digest = models.CharField(max_length=64)
    project = models.ForeignKey(Project, on_delete=models.CASCADE)
    result_id = models.UUIDField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("workspace", "actor", "key"), name="pp_command_replay_uniq")]

class ProjectTaskReference(models.Model):
    """A planner shortcut to a task owned by another workspace."""

    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name="linked_tasks")
    task = models.ForeignKey("home.HomeTask", on_delete=models.CASCADE, related_name="project_references")

    class Meta:
        constraints = [models.UniqueConstraint(fields=("project", "task"), name="pp_task_reference_uniq")]
