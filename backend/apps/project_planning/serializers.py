"""Strict input serializers for the project-specific API."""
from rest_framework import serializers

from apps.home.models import HomeTask
from .models import Project, ProjectGrant


class Strict(serializers.Serializer):
    def to_internal_value(self, data):
        if hasattr(data, "keys"):
            unknown = sorted(set(data.keys()) - set(self.fields))
            if unknown:
                raise serializers.ValidationError({key: "Unknown or read-only field." for key in unknown})
        return super().to_internal_value(data)


class Charter(Strict):
    name = serializers.CharField(max_length=160, required=False)
    description = serializers.CharField(max_length=12000, allow_blank=True, required=False)
    goals = serializers.CharField(max_length=12000, allow_blank=True, required=False)
    success_criteria = serializers.CharField(max_length=12000, allow_blank=True, required=False)
    start_date = serializers.DateField(allow_null=True, required=False)
    target_end_date = serializers.DateField(allow_null=True, required=False)


class ProjectCreate(Charter):
    name = serializers.CharField(max_length=160)
    space_id = serializers.UUIDField()
    slug = serializers.RegexField(r"^[a-z0-9]+(-[a-z0-9]+)*$", max_length=96, required=False)
    owner_membership_id = serializers.UUIDField(required=False)


class ProjectPatch(Charter):
    status = serializers.ChoiceField(choices=Project.Status.choices, required=False)


class GrantInput(Strict):
    role = serializers.ChoiceField(choices=ProjectGrant.Role.choices)


class OwnerInput(Strict):
    new_owner_membership_id = serializers.UUIDField()


class EmptyInput(Strict):
    pass


class TaskPatch(Strict):
    title = serializers.CharField(max_length=240, required=False)
    description = serializers.CharField(max_length=24000, allow_blank=True, required=False)
    status = serializers.CharField(max_length=32, required=False)
    priority = serializers.ChoiceField(choices=HomeTask.Priority.choices, required=False)
    assignee_user_ids = serializers.ListField(child=serializers.UUIDField(), max_length=100, required=False)
    deadline_at = serializers.DateTimeField(allow_null=True, required=False)
    estimate_minutes = serializers.IntegerField(min_value=0, max_value=525600, allow_null=True, required=False)
    tags = serializers.ListField(child=serializers.CharField(max_length=40), max_length=50, required=False)
    progress_percent = serializers.IntegerField(min_value=0, max_value=100, required=False)

    def validate_assignee_user_ids(self, value):
        if len(set(value)) != len(value):
            raise serializers.ValidationError("Choose each assignee once.")
        return value


class TaskCreate(TaskPatch):
    home_list_id = serializers.UUIDField()
    parent_task_id = serializers.UUIDField(allow_null=True, required=False)
    title = serializers.CharField(max_length=240)


class WbsCreate(Strict):
    kind = serializers.ChoiceField(choices=("PHASE", "LIST"))
    parent_id = serializers.UUIDField(allow_null=True, required=False)
    title = serializers.CharField(max_length=120)


class WbsMove(Strict):
    kind = serializers.ChoiceField(choices=("PHASE", "LIST", "TASK"))
    node_id = serializers.UUIDField()
    new_parent_id = serializers.UUIDField(allow_null=True)
    before_id = serializers.UUIDField(required=False)
    after_id = serializers.UUIDField(required=False)

    def validate(self, attrs):
        if "before_id" in attrs and "after_id" in attrs:
            raise serializers.ValidationError("Choose at most one sibling anchor.")
        return attrs
