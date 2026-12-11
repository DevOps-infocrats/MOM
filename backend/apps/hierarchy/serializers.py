from rest_framework import serializers

from apps.workspaces.context import active_workspace_for
from .access import can_access_scope, can_edit_space, can_manage_space
from .models import Folder, ListGroup, Space, StatusOption, WorkList


class SpaceSerializer(serializers.ModelSerializer):
    can_edit = serializers.SerializerMethodField()
    can_manage = serializers.SerializerMethodField()

    class Meta:
        model = Space
        fields = ("id", "name", "position", "visibility", "created_by", "can_edit", "can_manage", "archived_at", "created_at")
        read_only_fields = ("id", "created_by", "can_edit", "can_manage", "archived_at", "created_at")

    def get_can_edit(self, obj):
        return can_edit_space(self.context["request"], obj)

    def get_can_manage(self, obj):
        return can_manage_space(self.context["request"], obj)


class FolderSerializer(serializers.ModelSerializer):
    can_edit = serializers.SerializerMethodField()
    can_manage = serializers.SerializerMethodField()
    class Meta:
        model = Folder
        fields = ("id", "space", "parent", "name", "visibility", "can_edit", "can_manage", "position", "archived_at", "created_at")
        read_only_fields = ("id", "archived_at", "created_at")

    def get_can_edit(self, obj): return can_access_scope(self.context["request"], obj, write=True)
    def get_can_manage(self, obj): return can_manage_space(self.context["request"], obj.space)

    def validate(self, attrs):
        workspace = active_workspace_for(self.context["request"])
        space = attrs.get("space", getattr(self.instance, "space", None))
        parent = attrs.get("parent", getattr(self.instance, "parent", None))
        if not space or space.workspace_id != workspace.id or space.archived_at:
            raise serializers.ValidationError({"space": "Choose an active space in this workspace."})
        if parent:
            if parent.space_id != space.id or parent.archived_at:
                raise serializers.ValidationError({"parent": "Choose an active folder in this space."})
            if not can_access_scope(self.context["request"], parent, write=True):
                raise serializers.ValidationError({"parent": "You cannot move this Folder beneath the selected Folder."})
            ancestor = parent
            seen = set()
            while ancestor:
                if ancestor.id in seen or (self.instance and ancestor.id == self.instance.id):
                    raise serializers.ValidationError({"parent": "Folders cannot contain a cycle."})
                seen.add(ancestor.id)
                ancestor = ancestor.parent
        return attrs


class WorkListSerializer(serializers.ModelSerializer):
    is_project_list = serializers.SerializerMethodField()
    project_id = serializers.UUIDField(source='project_binding.project_id', read_only=True, default=None)
    can_edit = serializers.SerializerMethodField()
    can_manage = serializers.SerializerMethodField()
    class Meta:
        model = WorkList
        fields = ("id", "space", "folder", "name", "visibility", "can_edit", "can_manage", "position", "archived_at", "created_at", "is_project_list", "project_id")
        read_only_fields = ("id", "archived_at", "created_at")

    def get_is_project_list(self, obj): return hasattr(obj, "project_binding")
    def get_can_edit(self, obj): return can_access_scope(self.context["request"], obj, write=True)
    def get_can_manage(self, obj): return can_manage_space(self.context["request"], obj.space)

    def validate(self, attrs):
        workspace = active_workspace_for(self.context["request"])
        space = attrs.get("space", getattr(self.instance, "space", None))
        folder = attrs.get("folder", getattr(self.instance, "folder", None))
        if not space or space.workspace_id != workspace.id or space.archived_at:
            raise serializers.ValidationError({"space": "Choose an active space in this workspace."})
        if folder and (folder.space_id != space.id or folder.archived_at):
            raise serializers.ValidationError({"folder": "Choose an active folder in this space."})
        if folder and not can_access_scope(self.context["request"], folder, write=True):
            raise serializers.ValidationError({"folder": "You cannot move this List into the selected Folder."})
        return attrs


class ListGroupSerializer(serializers.ModelSerializer):
    class Meta:
        model = ListGroup
        fields = ("id", "list", "name", "position", "archived_at", "created_at")
        read_only_fields = ("id", "archived_at", "created_at")

    def validate_list(self, value):
        workspace = active_workspace_for(self.context["request"])
        if value.space.workspace_id != workspace.id or value.archived_at or value.space.archived_at:
            raise serializers.ValidationError("Choose an active list in this workspace.")
        if not can_access_scope(self.context["request"], value, write=True):
            raise serializers.ValidationError("You cannot edit this List.")
        return value


class StatusOptionInputSerializer(serializers.Serializer):
    code = serializers.RegexField(r"^[A-Z][A-Z0-9_]{0,31}$", max_length=32)
    name = serializers.CharField(max_length=32)
    category = serializers.ChoiceField(choices=StatusOption.Category.choices)
    color = serializers.RegexField(r"^#[0-9A-Fa-f]{6}$")


class StatusConfigSerializer(serializers.Serializer):
    inherit = serializers.BooleanField(default=False)
    statuses = StatusOptionInputSerializer(many=True, required=False)

    def validate(self, attrs):
        rows = attrs.get("statuses", [])
        if not attrs["inherit"] and not rows:
            raise serializers.ValidationError({"statuses": "Provide at least one status."})
        codes = [row["code"] for row in rows]
        if len(codes) != len(set(codes)):
            raise serializers.ValidationError({"statuses": "Status codes must be unique."})
        return attrs
