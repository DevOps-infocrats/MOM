import json
from io import BytesIO
from pathlib import PurePosixPath

from django.db import transaction
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response

from apps.workspaces.audit import record_audit
from apps.workspaces.context import active_membership_for

from .access import require_task_edit
from .models import HomeTask, HomeTaskAttachment

MAX_FILES = 5
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_TOTAL_BYTES = 25 * 1024 * 1024
EXTENSIONS = {".pdf", ".docx", ".xlsx", ".pptx", ".txt", ".csv", ".png", ".jpg", ".jpeg", ".webp", ".gif"}


def task_create_payload(request):
    if request.content_type.split(";", 1)[0].strip().lower() != "multipart/form-data":
        return request.data
    try:
        payload = json.loads(request.data.get("task", ""))
    except (TypeError, ValueError, RecursionError):
        payload = None
    if not isinstance(payload, dict):
        raise ValidationError({"task": "Provide valid task details with the attachments."})
    return payload


def prepare_task_attachments(request):
    files = request.FILES.getlist("attachments")
    if len(files) > MAX_FILES or sum(file.size for file in files) > MAX_TOTAL_BYTES:
        raise ValidationError({"attachments": "Choose up to 5 files, totaling at most 25 MB."})
    rows = []
    for file in files:
        name = PurePosixPath(file.name.replace(chr(92), "/")).name
        if len(name) > 255 or PurePosixPath(name).suffix.lower() not in EXTENSIONS:
            raise ValidationError({"attachments": "Choose a PDF, Office document, text file, CSV, or supported image."})
        if not 0 < file.size <= MAX_FILE_BYTES:
            raise ValidationError({"attachments": "Each file must be nonempty and no larger than 10 MB."})
        content = file.read(MAX_FILE_BYTES + 1)
        if len(content) != file.size:
            raise ValidationError({"attachments": "A file could not be read. Please select it again."})
        rows.append(HomeTaskAttachment(name=name, size=len(content), content=content, uploaded_by=request.user, uploaded_at=timezone.now()))
    return rows


class TaskAttachmentsMixin:
    @action(detail=True, methods=("get", "post"), url_path="attachments", parser_classes=(MultiPartParser,))
    def attachments(self, request, pk=None):
        task = self.get_object()
        if request.method == "GET":
            return Response(list(task.attachments.order_by("id").values("id", "name", "size")))
        with transaction.atomic():
            task = get_object_or_404(
                HomeTask.objects.select_for_update().filter(pk__in=self.get_queryset().order_by().values("pk")),
                pk=task.pk,
            )
            member = active_membership_for(request, task.workspace)
            if not member.has_permission("edit_tasks"):
                raise PermissionDenied("You cannot attach files to this task.")
            require_task_edit(request, task)
            files = prepare_task_attachments(request)
            if not files:
                raise ValidationError({"attachments": "Choose at least one file."})
            for file in files:
                file.task = task
            saved = HomeTaskAttachment.objects.bulk_create(files)
            record_audit(request, task.workspace, "task.attachments_added", "task", task.pk,
                         {"count": len(saved)})
        return Response([{"id": file.pk, "name": file.name, "size": file.size} for file in saved], status=201)

    @action(detail=True, methods=("get",), url_path=r"attachments/(?P<attachment_id>[0-9]+)/download")
    def download_attachment(self, request, pk=None, attachment_id=None):
        task = self.get_object()
        if len(attachment_id) > 18:
            from rest_framework.exceptions import NotFound
            raise NotFound()
        file = get_object_or_404(task.attachments, pk=attachment_id)
        response = FileResponse(BytesIO(file.content), as_attachment=True, filename=file.name,
                                content_type="application/octet-stream")
        response["X-Content-Type-Options"] = "nosniff"
        response["Cache-Control"] = "private, no-store"
        return response
