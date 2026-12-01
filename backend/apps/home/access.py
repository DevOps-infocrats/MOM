from django.db.models import Q
from rest_framework.exceptions import PermissionDenied

from apps.hierarchy.access import accessible_lists, can_access_scope
from apps.workspaces.models import TeamMembership, WorkspaceMembership


def visible_task_filter(request):
    lists = accessible_lists(request).filter(archived_at__isnull=True, space__archived_at__isnull=True).values("id")
    teams = TeamMembership.objects.filter(
        membership__user=request.user,
        membership__state=WorkspaceMembership.State.ACTIVE,
    ).values("team_id")
    return (Q(work_list__isnull=True, list_memberships__isnull=True)
            | Q(work_list_id__in=lists)
            | Q(list_memberships__list_id__in=lists)
            | Q(team_id__in=teams)
            | Q(assignees=request.user)
            | Q(reviewers=request.user))


def require_task_edit(request, task):
    if task.work_list_id and not can_access_scope(request, task.work_list, write=True) and not task.assignees.filter(pk=request.user.pk).exists():
        raise PermissionDenied("You cannot edit a task in this List.")
