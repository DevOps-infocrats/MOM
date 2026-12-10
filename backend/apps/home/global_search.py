from django.db.models import Q
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import NotFound
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.hierarchy.access import accessible_lists, accessible_spaces
from apps.workspaces.context import active_membership_for, active_workspace_for

from .access import visible_task_filter
from .models import HomeTask


class SearchFilters(serializers.Serializer):
    q = serializers.CharField(max_length=160, required=False, allow_blank=True, default="")
    kind = serializers.ChoiceField(choices=("all", "task", "space", "portfolio"), default="all")
    space = serializers.UUIDField(required=False)


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def global_search(request):
    workspace = active_workspace_for(request)
    member = active_membership_for(request, workspace)
    form = SearchFilters(data=request.query_params)
    form.is_valid(raise_exception=True)
    query, kind = form.validated_data["q"], form.validated_data["kind"]
    space = form.validated_data.get("space")
    can_browse = member.access_scope or member.has_permission("use_spaces")
    spaces = accessible_spaces(request, workspace=workspace).filter(archived_at__isnull=True) if can_browse else None
    if space and (spaces is None or not spaces.filter(pk=space).exists()):
        raise NotFound("Space not found.")
    results = []
    if kind in ("all", "task") and (member.access_scope or member.has_permission("use_tasks")):
        tasks = HomeTask.objects.filter(visible_task_filter(request, workspace), archived_at__isnull=True)
        if space:
            tasks = tasks.filter(work_list__space_id=space)
        if query:
            match = Q(title__icontains=query) | Q(description__icontains=query)
            tasks = tasks.filter(match)
        values = tasks.order_by("-updated_at", "pk").values("id", "title", "work_list__name").distinct()[:20]
        results.extend({"kind": "task", "id": row["id"], "name": row["title"],
                        "context": row["work_list__name"] or workspace.name} for row in values)
    if spaces is not None and kind in ("all", "space"):
        values = spaces.filter(name__icontains=query).order_by("name", "pk").values("id", "name")[:10]
        results.extend({"kind": "space", **row, "context": workspace.name} for row in values)
    if spaces is not None and kind in ("all", "portfolio"):
        lists = accessible_lists(request, workspace=workspace).filter(space_id__in=spaces.order_by().values("pk"),
                                                                      archived_at__isnull=True)
        if space:
            lists = lists.filter(space_id=space)
        values = lists.filter(name__icontains=query).order_by("name", "pk").values("id", "name", "space__name")[:10]
        results.extend({"kind": "portfolio", "id": row["id"], "name": row["name"],
                        "context": row["space__name"]} for row in values)
    return Response({"results": results})
