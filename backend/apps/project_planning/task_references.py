"""Cross-workspace task links never grant access to the destination task."""
from types import SimpleNamespace

from django.db.models import Exists, OuterRef, Q

from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.home.access import visible_task_filter
from apps.home.models import HomeTask
from apps.home.serializers import TaskSerializer
from apps.home.statuses import task_status_options
from apps.home.views import TaskViewSet
from apps.workspaces.audit import record_audit
from apps.workspaces.context import active_membership_for, active_workspace_for
from .models import ProjectTaskReference, ProjectTaskShare
from .policy import MANAGE, canonical_project, role_for


class TaskWorkspaceRequest:
    """Use canonical task endpoint permissions without mutating the incoming request."""
    def __init__(self, request, workspace_id, *, create):
        self.original = request
        self.headers = {**request.headers, "X-Workspace-ID": str(workspace_id)}
        self.resolver_match = SimpleNamespace(
            url_name="home-task-list" if create else "home-task-detail",
            route="api/v1/home/tasks/",
        )
        self._project_planning_write = None

    def __getattr__(self, name):
        return getattr(self.original, name)


def create_linked_task(request, project, payload, workspace_id):
    if payload.get("work_list"):
        raise ValidationError({"work_list": "A task in another workspace cannot use this project's list."})
    dest_request = TaskWorkspaceRequest(request, workspace_id, create=True)
    workspace = active_workspace_for(dest_request)
    member = active_membership_for(dest_request, workspace)
    if member.access_scope or not all(member.has_permission(key) for key in ("use_tasks", "create_tasks")):
        raise PermissionDenied("You cannot create tasks in the selected destination workspace.")
    serializer = TaskSerializer(data=payload, context={"request": dest_request})
    serializer.is_valid(raise_exception=True)
    adapter = TaskViewSet()
    adapter.request = dest_request
    adapter.perform_create(serializer)
    ProjectTaskReference.objects.create(project=project, task=serializer.instance)
    record_audit(request, project.workspace, "project.task_reference_added", "project", project.pk, {})
    return serializer.data


def visible_reference_queryset(request, refs):
    """Intersect the incoming project scope with the viewer's actual task permissions."""
    visible = HomeTask.objects.none()
    for workspace_id in refs.order_by().values_list("task__workspace_id", flat=True).distinct():
        dest_request = TaskWorkspaceRequest(request, workspace_id, create=False)
        try:
            workspace = active_workspace_for(dest_request)
            active_membership_for(dest_request, workspace)
            visibility = visible_task_filter(dest_request, workspace)
        except PermissionDenied:
            continue
        visible = visible | HomeTask.objects.filter(visibility, workspace=workspace)
    return refs.filter(task__in=visible.values("pk"))


def project_reference_queryset(request, member, refs):
    native_refs = visible_reference_queryset(request, refs)
    rows = refs.annotate(native_access=Exists(native_refs.filter(pk=OuterRef("pk"))))
    if member.access_scope or getattr(getattr(request, "auth", None), "membership_id", None):
        return rows.filter(native_access=True)
    return rows.filter(Q(native_access=True) | Q(shares__recipient=member)).distinct()


def may_manage_reference_shares(request, member, ref):
    if member.access_scope or role_for(ref.project, member) not in MANAGE:
        return False
    if getattr(getattr(request, "auth", None), "membership_id", None):
        return False
    task = ref.task
    if canonical_project(task):
        return False
    source_request = TaskWorkspaceRequest(request, task.workspace_id, create=False)
    try:
        source_member = active_membership_for(source_request, task.workspace)
        return bool(not source_member.access_scope and source_member.has_permission("use_tasks")
                    and (source_member.has_permission("manage_tasks") or
                         (task.owner_id == request.user.pk and source_member.has_permission("edit_tasks")))
                    and HomeTask.objects.filter(visible_task_filter(source_request, task.workspace),
                                                pk=task.pk, archived_at__isnull=True).exists())
    except PermissionDenied:
        return False


def reference_sharing_choices(request, project, ref):
    from .services import eligible_members
    marked = set(ref.shares.values_list("recipient_id", flat=True))
    return [{"id":str(m.pk),"name":m.user.full_name or m.user.email,"shared":m.pk in marked}
            for m,_ in eligible_members(request,project) if m.user.is_active and not m.portal_admin_anchor
            and not m.access_scope and m.has_permission("use_projects") and m.has_permission("use_tasks")]


def replace_reference_shares(request, project, ref, incoming):
    choices = {row["id"] for row in reference_sharing_choices(request, project, ref)}
    ids = {str(pk) for pk in incoming}
    if not ids <= choices:
        raise ValidationError({"recipients":"Choose active project participants."})
    previous = {str(pk) for pk in ref.shares.values_list("recipient_id",flat=True)}
    ref.shares.exclude(recipient_id__in=ids).delete()
    ProjectTaskShare.objects.bulk_create([ProjectTaskShare(reference=ref,recipient_id=pk) for pk in ids-previous])
    if ids != previous:
        record_audit(request,project.workspace,"project.linked_task_shares_updated","project_task_reference",ref.pk,
                     {"added":sorted(ids-previous),"removed":sorted(previous-ids)})


def visible_references(request, member, project, after=None, limit=25):
    refs = ProjectTaskReference.objects.filter(project=project, task__archived_at__isnull=True)
    if after is not None:
        refs = refs.filter(pk__gt=after)
    rows = list(project_reference_queryset(request,member,refs).select_related("project","task__workspace","task__work_list").order_by("pk")[:limit + 1])
    return {
        "results": [{"id": ref.task_id, "title": ref.task.title, "status": ref.task.status,
                     "workspace_id": ref.task.workspace_id, "workspace_name": ref.task.workspace.name,
                     "shared_read_only":not ref.native_access,
                     "description":ref.task.description if not ref.native_access else "",
                     "can_share":ref.native_access and may_manage_reference_shares(request,member,ref)}
                    for ref in rows[:limit]],
        "next_cursor": str(rows[limit - 1].pk) if len(rows) > limit else None,
    }


def overview_reference_rows(request, member, projects):
    refs = ProjectTaskReference.objects.filter(project__in=projects, task__archived_at__isnull=True)
    refs = project_reference_queryset(request,member,refs).select_related(
        "project", "task__workspace", "task__work_list__space"
    ).prefetch_related("task__assignees").order_by("-task__updated_at", "pk")
    rows = {}
    for ref in refs[:200]:
        task = ref.task
        if task.pk in rows:
            continue
        rows[task.pk] = {
            "id": str(task.pk), "title": task.title, "status": task.status, "priority": task.priority,
            "workspace_id": str(task.workspace_id), "workspace_name": task.workspace.name,
            "workspace_time_zone": task.workspace.time_zone, "project_name": ref.project.name,
            "project_id": str(ref.project_id), "shared_read_only": not ref.native_access,
            "due_at": task.due_at, "completed_at": task.completed_at, "updated_at": task.updated_at,
            "planned_start_date": task.planned_start_date,
            "assignee_details": [{"id":str(user.pk),"name":user.full_name or user.email} for user in task.assignees.all()] if ref.native_access else [],
            "owner_id": str(request.user.pk) if task.owner_id == request.user.pk else None,
            "status_options": task_status_options(task.work_list, task.workspace),
            "relationship": "PROJECT_LINK", "can_update": False,
        }
    return list(rows.values())
