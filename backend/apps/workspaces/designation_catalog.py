from django.db import IntegrityError, transaction
from rest_framework import serializers, status
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response

from .audit import record_audit
from .models import WorkspaceDesignation, WorkspaceMembership


class DesignationSerializer(serializers.ModelSerializer):
    class Meta:
        model = WorkspaceDesignation
        fields = ("id", "name", "is_active", "created_at", "updated_at")
        read_only_fields = ("id", "created_at", "updated_at")

    def validate_name(self, value):
        name = " ".join(value.split())
        if not name:
            raise ValidationError("Enter a designation name.")
        return name


def designation_label(workspace, designation_id):
    row = workspace.designations.filter(pk=designation_id, is_active=True).first()
    if not row:
        raise ValidationError({"designation_id": "Choose an active designation in this workspace."})
    return row.name


class DesignationCatalogMixin:
    def _designation_editor(self, workspace, user):
        actor = workspace.memberships.get(user=user, state=WorkspaceMembership.State.ACTIVE)
        if not actor.has_permission("manage_members"):
            raise PermissionDenied("Only people who can manage workspace members can change designations.")

    def _write_designation(self, serializer, workspace, request):
        try:
            with transaction.atomic():
                row = serializer.save(workspace=workspace)
                record_audit(request, workspace, "workspace.designation_updated" if serializer.instance and request.method == "PATCH" else "workspace.designation_created",
                             "designation", row.id, {"name": row.name, "is_active": row.is_active})
        except IntegrityError as exc:
            raise ValidationError({"name": "A designation with this name already exists in the workspace."}) from exc
        return row

    @action(detail=True, methods=("get", "post"), url_path="designations")
    def designations(self, request, pk=None):
        workspace = self.get_object()
        if request.method == "GET":
            rows = workspace.designations.all()
            if request.query_params.get("include_archived") == "1":
                self._designation_editor(workspace, request.user)
            else:
                rows = rows.filter(is_active=True)
            return Response(DesignationSerializer(rows, many=True).data)
        self._designation_editor(workspace, request.user)
        serializer = DesignationSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        row = self._write_designation(serializer, workspace, request)
        return Response(DesignationSerializer(row).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("patch",), url_path=r"designations/(?P<designation_id>[0-9a-fA-F-]{36})")
    def update_designation(self, request, pk=None, designation_id=None):
        workspace = self.get_object()
        self._designation_editor(workspace, request.user)
        with transaction.atomic():
            parsed = serializers.UUIDField().run_validation(designation_id)
            row = workspace.designations.select_for_update().filter(id=parsed).first()
            if not row:
                raise NotFound("Designation not found.")
            serializer = DesignationSerializer(row, data=request.data, partial=True)
            serializer.is_valid(raise_exception=True)
            row = self._write_designation(serializer, workspace, request)
        return Response(DesignationSerializer(row).data)
