from django.db import transaction
from django.utils import timezone
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.workspaces.audit import record_audit
from apps.workspaces.context import active_membership_for, active_workspace_for
from apps.workspaces.models import WorkspaceMembership
from rest_framework.exceptions import PermissionDenied
from apps.home.models import HomeTask
from .models import Folder, ListGroup, ScopeAccessGrant, Space, SpaceAccess, StatusOption, WorkList
from .access import accessible_folders, accessible_lists, accessible_spaces, can_access_scope, require_project_access_manage, require_space_edit, require_space_manage, require_workspace_project_manage
from .statuses import DEFAULT_STATUSES, effective_statuses, is_completed, map_status
from .lifecycle import archive_tree, restore_tree
from .serializers import FolderSerializer, ListGroupSerializer, SpaceSerializer, StatusConfigSerializer, WorkListSerializer


def scoped_access(viewset, request, obj, target):
    space = viewset.space_for(obj)
    require_project_access_manage(request, space)
    if request.method != "GET" and not can_access_scope(request, obj, write=True):
        raise PermissionDenied("Manage this scope in its Project Planner.")
    lookup = {target: obj}
    grants = ScopeAccessGrant.objects.filter(**lookup)
    if request.method == "GET":
        return Response([{"user_id": str(grant.user_id), "email": grant.user.email, "role": grant.role}
                         for grant in grants.select_related("user")])

    class GrantSerializer(serializers.Serializer):
        user_id = serializers.UUIDField()
        role = serializers.ChoiceField(choices=ScopeAccessGrant.Role.choices, required=False)

    incoming = GrantSerializer(data=request.data)
    incoming.is_valid(raise_exception=True)
    user_id = incoming.validated_data["user_id"]
    if request.method == "POST":
        if "role" not in incoming.validated_data:
            raise serializers.ValidationError({"role": "Choose Viewer or Editor."})
        if not WorkspaceMembership.objects.filter(workspace=space.workspace, user_id=user_id, state=WorkspaceMembership.State.ACTIVE).exists():
            raise serializers.ValidationError({"user_id": "Choose an active workspace member."})
        grant, _ = ScopeAccessGrant.objects.update_or_create(**lookup, user_id=user_id, defaults={"role": incoming.validated_data["role"]})
        record_audit(request, space.workspace, f"hierarchy.{target}_access.granted", target, obj.id, {"user_id": str(user_id), "role": grant.role})
        return Response({"user_id": str(user_id), "role": grant.role})
    grants.filter(user_id=user_id).delete()
    record_audit(request, space.workspace, f"hierarchy.{target}_access.revoked", target, obj.id, {"user_id": str(user_id)})
    return Response(status=204)


def configure_statuses(request, scope, affected_lists, inherit=False):
    membership = active_membership_for(request)
    if membership.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN) and not membership.has_permission("manage_projects"):
        raise PermissionDenied("Only a workspace project manager can configure statuses.")
    incoming = StatusConfigSerializer(data=request.data)
    incoming.is_valid(raise_exception=True)
    if not inherit and incoming.validated_data["inherit"]:
        raise serializers.ValidationError({"inherit": "A Space cannot inherit statuses."})
    target = next(iter(scope.values()))
    with transaction.atomic():
        type(target).objects.select_for_update().get(pk=target.pk)
        tasks = list(HomeTask.objects.select_for_update().filter(work_list__in=affected_lists))
        previous = {task.id: effective_statuses(task.work_list) for task in tasks}
        StatusOption.objects.filter(**scope).delete()
        if not incoming.validated_data["inherit"]:
            StatusOption.objects.bulk_create([
                StatusOption(**scope, position=index, **row)
                for index, row in enumerate(incoming.validated_data["statuses"])
            ])
        remapped_count = 0
        for task in tasks:
            options = effective_statuses(task.work_list)
            mapped = map_status(task.status, previous[task.id], options)
            completed = is_completed(mapped, options)
            was_completed = is_completed(task.status, previous[task.id])
            if mapped != task.status or completed != was_completed:
                remapped_count += int(mapped != task.status)
                task.status = mapped
                task.completed_at = timezone.now() if completed else None
                task.save(update_fields=("status", "completed_at", "updated_at"))
        record_audit(request, active_workspace_for(request), "hierarchy.statuses.configured", "status_config", target.id,
                     {"scope": "list" if inherit else "space", "inherit": incoming.validated_data["inherit"], "remapped_tasks": remapped_count})
    if isinstance(target, Space):
        rows = list(StatusOption.objects.filter(space=target).values("code", "name", "category", "color", "position"))
        statuses = rows or DEFAULT_STATUSES
    else:
        statuses = effective_statuses(target)
    return Response({"inherited": incoming.validated_data["inherit"], "statuses": statuses})


class HierarchyViewSet(viewsets.ModelViewSet):
    permission_classes = (IsAuthenticated,)
    sibling_fields = ()

    def space_for(self, obj):
        if isinstance(obj, Space):
            return obj
        if isinstance(obj, ListGroup):
            return obj.list.space
        return obj.space

    def access_scope_for(self, obj):
        return obj.list if isinstance(obj, ListGroup) else obj

    def get_queryset(self):
        workspace = active_workspace_for(self.request)
        queryset = self.queryset.filter(**{self.workspace_field: workspace})
        space_ids = accessible_spaces(self.request).values("id")
        if self.entity == "space":
            queryset = queryset.filter(id__in=space_ids)
        elif self.entity == "folder":
            queryset = queryset.filter(id__in=accessible_folders(self.request).values("id"))
        elif self.entity == "list":
            queryset = queryset.filter(id__in=accessible_lists(self.request).values("id"))
        elif self.entity == "group":
            queryset = queryset.filter(list_id__in=accessible_lists(self.request).values("id"))
        else:
            queryset = queryset.filter(**{f"{self.space_path}__in": space_ids})
        if self.action == "list" and self.request.query_params.get("include_archived") != "1":
            queryset = queryset.filter(archived_at__isnull=True)
        return queryset

    def perform_create(self, serializer):
        if self.entity == "space":
            require_workspace_project_manage(self.request)
        else:
            destination = serializer.validated_data.get("space") or serializer.validated_data.get("list").space
            require_space_edit(self.request, destination)
            if "visibility" in serializer.validated_data:
                require_space_manage(self.request, destination)
            if self.entity == "folder" and serializer.validated_data.get("parent") and not can_access_scope(self.request, serializer.validated_data["parent"], write=True):
                raise PermissionDenied("You cannot add a child to this Folder.")
            if self.entity == "list" and serializer.validated_data.get("folder") and not can_access_scope(self.request, serializer.validated_data["folder"], write=True):
                raise PermissionDenied("You cannot add a List to this Folder.")
            if self.entity == "group" and not can_access_scope(self.request, serializer.validated_data["list"], write=True):
                raise PermissionDenied("You cannot add a Group to this List.")
        obj = serializer.save(**self.create_fields())
        if self.entity in ("folder", "list") and obj.visibility == "PRIVATE":
            ScopeAccessGrant.objects.get_or_create(folder=obj if self.entity == "folder" else None,
                work_list=obj if self.entity == "list" else None, user=self.request.user,
                defaults={"role": ScopeAccessGrant.Role.EDITOR})
        record_audit(self.request, active_workspace_for(self.request), f"hierarchy.{self.entity}.created", self.entity, obj.id)

    def create_fields(self):
        return {}

    def perform_update(self, serializer):
        require_space_edit(self.request, self.space_for(serializer.instance))
        if self.entity == "space" and "visibility" in serializer.validated_data:
            require_space_manage(self.request, serializer.instance)
        if self.entity != "space":
            if not can_access_scope(self.request, self.access_scope_for(serializer.instance), write=True):
                raise PermissionDenied("You cannot edit this hierarchy scope.")
            if "visibility" in serializer.validated_data:
                require_space_manage(self.request, self.space_for(serializer.instance))
            destination = serializer.validated_data.get("space")
            if self.entity == "group" and "list" in serializer.validated_data:
                destination = serializer.validated_data["list"].space
            if destination:
                require_space_edit(self.request, destination)
        for key in ("parent", "folder", "list"):
            destination_scope = serializer.validated_data.get(key)
            if destination_scope is not None and not can_access_scope(self.request, destination_scope, write=True):
                raise PermissionDenied("You cannot move this item into that hierarchy scope.")
        obj = serializer.save()
        if self.entity in ("folder", "list") and obj.visibility == "PRIVATE":
            ScopeAccessGrant.objects.get_or_create(folder=obj if self.entity == "folder" else None,
                work_list=obj if self.entity == "list" else None, user=self.request.user,
                defaults={"role": ScopeAccessGrant.Role.EDITOR})
        record_audit(self.request, active_workspace_for(self.request), f"hierarchy.{self.entity}.updated", self.entity, obj.id, {"fields": sorted(serializer.validated_data)})

    def perform_destroy(self, instance):
        if self.entity == "space" and instance.projects.exists():
            raise serializers.ValidationError({"detail": "Archive projects from Project Planner before managing the Space lifecycle; Spaces containing projects cannot be archived here in the pilot."})
        require_space_edit(self.request, self.space_for(instance))
        if self.entity in ("folder", "list", "group") and not can_access_scope(self.request, self.access_scope_for(instance), write=True):
            raise PermissionDenied("You cannot edit this hierarchy scope.")
        archive_tree(instance)
        record_audit(self.request, active_workspace_for(self.request), f"hierarchy.{self.entity}.archived", self.entity, instance.id)

    @action(detail=True, methods=("post",))
    def restore(self, request, pk=None):
        obj = self.get_object()
        require_space_edit(request, self.space_for(obj))
        if self.entity != "space" and not can_access_scope(request, self.access_scope_for(obj), write=True):
            raise PermissionDenied("Restore project work in Project Planner.")
        if self.entity == "space" and obj.projects.exists():
            raise PermissionDenied("Restore Spaces with project roots through the project lifecycle workflow.")
        restore_tree(obj)
        record_audit(request, active_workspace_for(request), f"hierarchy.{self.entity}.restored", self.entity, obj.id)
        return Response(self.get_serializer(obj).data)

    @action(detail=False, methods=("post",))
    def reorder(self, request):
        class OrderSerializer(serializers.Serializer):
            ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False)

        incoming = OrderSerializer(data=request.data)
        incoming.is_valid(raise_exception=True)
        ids = incoming.validated_data["ids"]
        if len(ids) != len(set(ids)):
            raise serializers.ValidationError({"ids": "Each sibling must appear exactly once."})
        with transaction.atomic():
            selected = list(self.get_queryset().select_for_update().filter(pk__in=ids, archived_at__isnull=True))
            if len(selected) != len(ids):
                raise serializers.ValidationError({"ids": "All ids must be active members of this workspace."})
            if self.entity == "space":
                require_workspace_project_manage(request)
            else:
                require_space_edit(request, self.space_for(selected[0]))
                if self.entity in ("folder", "list", "group") and not can_access_scope(request, self.access_scope_for(selected[0]), write=True):
                    raise PermissionDenied("You cannot reorder this hierarchy scope.")
            scope = {field: getattr(selected[0], field) for field in self.sibling_fields}
            siblings = list(self.get_queryset().select_for_update().filter(archived_at__isnull=True, **scope))
            if {row.id for row in siblings} != set(ids):
                raise serializers.ValidationError({"ids": "Provide every active sibling under one parent."})
            by_id = {row.id: row for row in selected}
            ordered = [by_id[item_id] for item_id in ids]
            for position, row in enumerate(ordered):
                row.position = position
            self.queryset.model.objects.bulk_update(ordered, ("position",))
            record_audit(request, active_workspace_for(request), f"hierarchy.{self.entity}.reordered", self.entity, str(ids[0]), {"ids": [str(item_id) for item_id in ids]})
        return Response(self.get_serializer(ordered, many=True).data)


class SpaceViewSet(HierarchyViewSet):
    queryset = Space.objects.all()
    serializer_class = SpaceSerializer
    workspace_field = "workspace"
    entity = "space"
    sibling_fields = ("workspace_id",)

    def create_fields(self):
        return {"workspace": active_workspace_for(self.request), "created_by": self.request.user}

    @action(detail=True, methods=("get", "post", "delete"), url_path="access")
    def access(self, request, pk=None):
        space = self.get_object()
        require_project_access_manage(request, space)
        if request.method == "GET":
            return Response([{"user_id": str(grant.user_id), "email": grant.user.email, "role": grant.role}
                             for grant in SpaceAccess.objects.filter(space=space).select_related("user")])

        class GrantSerializer(serializers.Serializer):
            user_id = serializers.UUIDField()
            role = serializers.ChoiceField(choices=SpaceAccess.Role.choices, required=False)

        incoming = GrantSerializer(data=request.data)
        incoming.is_valid(raise_exception=True)
        user_id = incoming.validated_data["user_id"]
        if request.method == "POST":
            if "role" not in incoming.validated_data:
                raise serializers.ValidationError({"role": "Choose Viewer or Editor."})
            if not WorkspaceMembership.objects.filter(workspace=space.workspace, user_id=user_id, state=WorkspaceMembership.State.ACTIVE).exists():
                raise serializers.ValidationError({"user_id": "Choose an active workspace member."})
            grant, _ = SpaceAccess.objects.update_or_create(space=space, user_id=user_id, defaults={"role": incoming.validated_data["role"]})
            record_audit(request, space.workspace, "hierarchy.space_access.granted", "space", space.id, {"user_id": str(user_id), "role": grant.role})
            return Response({"user_id": str(user_id), "role": grant.role})
        SpaceAccess.objects.filter(space=space, user_id=user_id).delete()
        record_audit(request, space.workspace, "hierarchy.space_access.revoked", "space", space.id, {"user_id": str(user_id)})
        return Response(status=204)

    @action(detail=True, methods=("get", "put"), url_path="statuses")
    def statuses(self, request, pk=None):
        space = self.get_object()
        if request.method == "PUT":
            if space.projects.exists():
                raise PermissionDenied("Changing inherited Space statuses is disabled while this Space contains pilot projects.")
            inheriting = list(WorkList.objects.filter(space=space).exclude(status_options__isnull=False).distinct())
            return configure_statuses(request, {"space": space}, inheriting)
        rows = list(StatusOption.objects.filter(space=space).values("code", "name", "category", "color", "position"))
        return Response({"inherited": not bool(rows), "statuses": rows or DEFAULT_STATUSES})


class FolderViewSet(HierarchyViewSet):
    queryset = Folder.objects.all()
    serializer_class = FolderSerializer
    workspace_field = "space__workspace"
    entity = "folder"
    sibling_fields = ("space_id", "parent_id")
    space_path = "space"

    @action(detail=True, methods=("get", "post", "delete"), url_path="access")
    def access(self, request, pk=None):
        return scoped_access(self, request, self.get_object(), "folder")


class WorkListViewSet(HierarchyViewSet):
    queryset = WorkList.objects.all()
    serializer_class = WorkListSerializer
    workspace_field = "space__workspace"
    entity = "list"
    sibling_fields = ("space_id", "folder_id")
    space_path = "space"

    def get_queryset(self):
        queryset = super().get_queryset()
        return queryset.select_related("project_binding") if self.action in ("list", "retrieve") else queryset

    @action(detail=True, methods=("get", "post", "delete"), url_path="access")
    def access(self, request, pk=None):
        return scoped_access(self, request, self.get_object(), "work_list")

    @action(detail=True, methods=("get", "put"), url_path="statuses")
    def statuses(self, request, pk=None):
        work_list = self.get_object()
        if request.method == "PUT":
            if not can_access_scope(request, work_list, write=True):
                raise PermissionDenied("You cannot edit this List workflow.")
            return configure_statuses(request, {"list": work_list}, [work_list], inherit=True)
        return Response({"inherited": not StatusOption.objects.filter(list=work_list).exists(), "statuses": effective_statuses(work_list)})


class ListGroupViewSet(HierarchyViewSet):
    queryset = ListGroup.objects.all()
    serializer_class = ListGroupSerializer
    workspace_field = "list__space__workspace"
    entity = "group"
    sibling_fields = ("list_id",)
    space_path = "list__space"
