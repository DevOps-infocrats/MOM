import uuid

from django.db import models
from django.conf import settings


class Space(models.Model):
    class Visibility(models.TextChoices):
        WORKSPACE = "WORKSPACE", "Workspace"
        PRIVATE = "PRIVATE", "Private"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE, related_name="spaces")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="created_spaces")
    name = models.CharField(max_length=120)
    visibility = models.CharField(max_length=9, choices=Visibility.choices, default=Visibility.WORKSPACE)
    position = models.PositiveIntegerField(default=0)
    archived_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("position", "created_at")


class SpaceAccess(models.Model):
    class Role(models.TextChoices):
        VIEWER = "VIEWER", "Viewer"
        EDITOR = "EDITOR", "Editor"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    space = models.ForeignKey(Space, on_delete=models.CASCADE, related_name="access_grants")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="space_access_grants")
    role = models.CharField(max_length=6, choices=Role.choices, default=Role.VIEWER)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("space", "user"), name="hierarchy_space_user_access_unique")]


class ScopeAccessGrant(models.Model):
    """Explicit access to a private Folder or List; missing visibility inherits."""
    class Role(models.TextChoices):
        VIEWER = "VIEWER", "Viewer"
        EDITOR = "EDITOR", "Editor"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    folder = models.ForeignKey("Folder", null=True, blank=True, on_delete=models.CASCADE, related_name="access_grants")
    work_list = models.ForeignKey("WorkList", null=True, blank=True, on_delete=models.CASCADE, related_name="access_grants")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="hierarchy_scope_grants")
    role = models.CharField(max_length=6, choices=Role.choices, default=Role.VIEWER)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=(models.Q(folder__isnull=False, work_list__isnull=True) | models.Q(folder__isnull=True, work_list__isnull=False)), name="hierarchy_scope_grant_one_target"),
            models.UniqueConstraint(fields=("folder", "user"), name="hierarchy_folder_user_access_unique"),
            models.UniqueConstraint(fields=("work_list", "user"), name="hierarchy_list_user_access_unique"),
        ]


class Folder(models.Model):
    class Visibility(models.TextChoices):
        WORKSPACE = "WORKSPACE", "Workspace"
        PRIVATE = "PRIVATE", "Private"
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    space = models.ForeignKey(Space, on_delete=models.CASCADE, related_name="folders")
    parent = models.ForeignKey("self", null=True, blank=True, on_delete=models.CASCADE, related_name="children")
    name = models.CharField(max_length=120)
    visibility = models.CharField(max_length=9, choices=Visibility.choices, null=True, blank=True, default=None)
    position = models.PositiveIntegerField(default=0)
    archived_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("position", "created_at")


class WorkList(models.Model):
    class Visibility(models.TextChoices):
        WORKSPACE = "WORKSPACE", "Workspace"
        PRIVATE = "PRIVATE", "Private"
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    space = models.ForeignKey(Space, on_delete=models.CASCADE, related_name="lists")
    folder = models.ForeignKey(Folder, null=True, blank=True, on_delete=models.CASCADE, related_name="lists")
    name = models.CharField(max_length=120)
    visibility = models.CharField(max_length=9, choices=Visibility.choices, null=True, blank=True, default=None)
    position = models.PositiveIntegerField(default=0)
    archived_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("position", "created_at")


class ListGroup(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    list = models.ForeignKey(WorkList, on_delete=models.CASCADE, related_name="groups")
    name = models.CharField(max_length=120)
    position = models.PositiveIntegerField(default=0)
    archived_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("position", "created_at")


class TaskListMembership(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey("home.HomeTask", on_delete=models.CASCADE, related_name="list_memberships")
    list = models.ForeignKey(WorkList, on_delete=models.CASCADE, related_name="task_memberships")
    added_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("task", "list"), name="hierarchy_task_list_unique")]


class StatusOption(models.Model):
    class Category(models.TextChoices):
        NOT_STARTED = "NOT_STARTED", "Not started"
        ACTIVE = "ACTIVE", "Active"
        DONE = "DONE", "Done"
        CLOSED = "CLOSED", "Closed"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    space = models.ForeignKey(Space, null=True, blank=True, on_delete=models.CASCADE, related_name="status_options")
    list = models.ForeignKey(WorkList, null=True, blank=True, on_delete=models.CASCADE, related_name="status_options")
    code = models.CharField(max_length=32)
    name = models.CharField(max_length=32)
    category = models.CharField(max_length=12, choices=Category.choices)
    color = models.CharField(max_length=7, default="#7B68EE")
    position = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ("position", "name")
        constraints = [
            models.CheckConstraint(condition=(models.Q(space__isnull=False, list__isnull=True) | models.Q(space__isnull=True, list__isnull=False)), name="hierarchy_status_one_scope"),
            models.UniqueConstraint(fields=("space", "code"), name="hierarchy_status_space_code_uniq"),
            models.UniqueConstraint(fields=("list", "code"), name="hierarchy_status_list_code_uniq"),
        ]
