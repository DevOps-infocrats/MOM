from io import BytesIO
from pathlib import PurePosixPath
from zipfile import BadZipFile, ZipFile

from django.db import transaction
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response

from apps.workspaces.audit import record_audit
from .access import require_task_edit
from .models import HomeTask, HomeTaskBrdVersion

MAX_BYTES = 10 * 1024 * 1024
TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}


def read_brd(upload):
    if not upload or not 0 < upload.size <= MAX_BYTES:
        raise ValidationError({"file": "Choose a nonempty PDF or DOCX up to 10 MB."})
    name = PurePosixPath(upload.name.replace(chr(92), "/")).name
    suffix = PurePosixPath(name).suffix.lower()
    content = upload.read(MAX_BYTES + 1)
    if len(content) != upload.size:
        raise ValidationError({"file": "The file could not be read."})
    if suffix == ".pdf" and content.startswith(b"%PDF-"):
        return name, content
    if suffix == ".docx":
        try:
            with ZipFile(BytesIO(content)) as archive:
                names = set(archive.namelist())
                if {"[Content_Types].xml", "word/document.xml"} <= names and not any(
                    entry.lower().endswith("/vbaproject.bin") for entry in names
                ):
                    return name, content
        except (BadZipFile, ValueError):
            pass
    raise ValidationError({"file": "Choose a valid PDF or DOCX document."})


def _brd_status(task, can_upload):
    versions = list(HomeTaskBrdVersion.objects.filter(task=task).order_by("-version").values(
        "version", "name", "size", "uploaded_at",
    ))
    return {"document": versions[0] if versions else None, "versions": versions, "can_upload": can_upload}


class TaskBrdMixin:
    @action(detail=True, methods=("get", "post"), url_path="brd", parser_classes=(MultiPartParser,))
    def brd(self, request, pk=None):
        task = self.get_object()
        if request.method == "POST":
            require_task_edit(request, task)
            name, content = read_brd(request.FILES.get("file"))
            with transaction.atomic():
                task = get_object_or_404(HomeTask.objects.select_for_update(), pk=task.pk, archived_at__isnull=True)
                require_task_edit(request, task)
                latest = HomeTaskBrdVersion.objects.filter(task=task).order_by("-version").values_list("version", flat=True).first()
                version = (latest or 0) + 1
                HomeTaskBrdVersion.objects.create(
                    task=task, version=version, name=name, size=len(content), content=content, uploaded_at=timezone.now(), uploaded_by=request.user,
                )
                record_audit(request, task.workspace, "task.brd_attached" if version == 1 else "task.brd_version_added",
                             "task", task.pk, {"version": version})
                payload = _brd_status(task, True)
            return Response(payload, status=201)
        can_upload = True
        try:
            require_task_edit(request, task)
        except PermissionDenied:
            can_upload = False
        return Response(_brd_status(task, can_upload))

    @action(detail=True, methods=("get",), url_path="brd/download")
    def download_brd(self, request, pk=None):
        task = self.get_object()
        documents = HomeTaskBrdVersion.objects.filter(task=task).order_by("-version")
        version = request.query_params.get("version")
        if version is not None:
            version = serializers.IntegerField(min_value=1, max_value=2147483647).run_validation(version)
            documents = documents.filter(version=version)
        document = documents.first()
        if document is None:
            raise NotFound("This BRD version is not available.")
        response = FileResponse(BytesIO(document.content), as_attachment=True, filename=document.name,
                                content_type=TYPES.get(PurePosixPath(document.name).suffix.lower(), "application/octet-stream"))
        response["X-Content-Type-Options"] = "nosniff"
        response["Cache-Control"] = "private, no-store"
        return response
