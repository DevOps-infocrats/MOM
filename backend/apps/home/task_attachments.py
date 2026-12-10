import json
from io import BytesIO
from pathlib import PurePosixPath

from django.http import FileResponse
from django.shortcuts import get_object_or_404
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from .models import HomeTaskAttachment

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
        if PurePosixPath(name).suffix.lower() not in EXTENSIONS:
            raise ValidationError({"attachments": "Choose a PDF, Office document, text file, CSV, or supported image."})
        if not 0 < file.size <= MAX_FILE_BYTES:
            raise ValidationError({"attachments": "Each file must be nonempty and no larger than 10 MB."})
        content = file.read(MAX_FILE_BYTES + 1)
        if len(content) != file.size:
            raise ValidationError({"attachments": "A file could not be read. Please select it again."})
        rows.append(HomeTaskAttachment(name=name, size=len(content), content=content))
    return rows


class TaskAttachmentsMixin:
    @action(detail=True, methods=("get",), url_path="attachments")
    def attachments(self, request, pk=None):
        task = self.get_object()
        return Response(list(task.attachments.order_by("id").values("id", "name", "size")))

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
