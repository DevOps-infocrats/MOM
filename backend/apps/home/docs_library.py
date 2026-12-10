"""A metadata-only library of files in the selected workspace."""
from io import BytesIO

from django.db import transaction
from django.db.models import CharField, DateTimeField, F, Q, Value
from django.db.models.functions import Cast
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.parsers import MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.chat.access import can_access_room
from apps.chat.models import ChatAttachment, ChatRoom
from apps.hierarchy.access import _scope_chain, accessible_lists, can_access_scope
from apps.hierarchy.models import TaskListMembership, WorkList
from apps.workspaces.audit import record_audit
from apps.workspaces.context import active_membership_for, active_workspace_for

from .access import visible_task_filter
from .models import HomeTask, HomeTaskAttachment, HomeTaskBrdVersion, WorkspaceDocument
from .task_attachments import prepare_task_attachments

PAGE_SIZE = 30


class DocsFilters(serializers.Serializer):
    scope = serializers.ChoiceField(choices=("all", "task", "portfolio", "workspace", "chat"), default="all")
    portfolio = serializers.UUIDField(required=False)
    q = serializers.CharField(max_length=240, allow_blank=True, default="")
    page = serializers.IntegerField(min_value=1, max_value=100000, default=1)


def _portfolios(request, member):
    if not member.has_permission("use_spaces"):
        return WorkList.objects.none()
    return accessible_lists(request, workspace=member.workspace).filter(
        archived_at__isnull=True, space__archived_at__isnull=True, folder__archived_at__isnull=True,
    )


def _scope(request, member, portfolios, selected=None, search=""):
    workspace = member.workspace
    tasks = HomeTask.objects.filter(
        visible_task_filter(request, workspace), workspace=workspace, archived_at__isnull=True,
    ).order_by()
    if selected:
        tasks = tasks.filter(Q(work_list_id=selected) | Q(list_memberships__list_id=selected))
    if search:
        matches = portfolios.filter(name__icontains=search).order_by().values("pk")
        matching_tasks = tasks.filter(Q(title__icontains=search) | Q(work_list_id__in=matches) |
                                      Q(list_memberships__list_id__in=matches)).values("pk")
    attachments = HomeTaskAttachment.objects.filter(task_id__in=tasks.values("pk"))
    brds = HomeTaskBrdVersion.objects.filter(task_id__in=tasks.values("pk"))
    direct = WorkspaceDocument.objects.filter(workspace=workspace).filter(
        Q(portfolio__isnull=True) | Q(portfolio_id__in=portfolios.order_by().values("pk")),
    )
    task_chat = room_chat = ChatAttachment.objects.none()
    if member.has_permission("use_chat"):
        task_chat = ChatAttachment.objects.filter(task_comment__task_id__in=tasks.values("pk"),
                                                  task_comment__chat_metadata__deleted_at__isnull=True)
        # Workspace channels and the caller's own private conversations only.
        # Team rooms reuse the original Chat team/reporting-line authorization.
        rooms = ChatRoom.objects.filter(workspace=workspace, is_archived=False)
        team_ids = [room.pk for room in rooms.filter(kind="TEAM").select_related("team", "workspace")
                    if can_access_room(request.user, room)]
        allowed = rooms.filter(Q(kind="CHANNEL") | Q(pk__in=team_ids) |
                               Q(kind__in=("DIRECT", "GROUP"), participants__user=request.user)).order_by()
        room_chat = ChatAttachment.objects.filter(message__room_id__in=allowed.values("pk"),
                                                  message__deleted_at__isnull=True)
    if selected:
        direct = direct.filter(portfolio_id=selected)
    if search:
        condition = Q(name__icontains=search)
        attachments = attachments.filter(condition | Q(task_id__in=matching_tasks))
        brds = brds.filter(condition | Q(task_id__in=matching_tasks))
        direct = direct.filter(condition | Q(portfolio__name__icontains=search))
        task_chat = task_chat.filter(Q(original_name__icontains=search) |
                                    Q(task_comment__task_id__in=matching_tasks))
        room_chat = room_chat.filter(Q(original_name__icontains=search) | Q(message__room__name__icontains=search))
    return {"attachment": attachments, "brd": brds, "task-chat": task_chat, "chat": room_chat,
            "portfolio": direct.filter(portfolio__isnull=False), "workspace": direct.filter(portfolio__isnull=True)}


FIELDS = ("kind", "file_id", "filename", "bytes", "uploaded", "uploader", "task_ref", "context", "portfolio_ref", "version_number")


def _project(qs, kind, *, task=None, chat=False, version=None, portfolio=None, room=None):
    return qs.order_by().values_list().annotate(
        kind=Value(kind),
        file_id=Cast("pk", CharField()),
        filename=F("original_name" if chat else "name"),
        bytes=F("size"),
        uploaded=Cast("created_at" if chat else "uploaded_at", DateTimeField()),
        uploader=F("uploaded_by__full_name"),
        task_ref=Cast(task + "_id", CharField()) if task else Value(None, output_field=CharField()),
        context=F(task + "__title") if task else F(room) if room else Value(None, output_field=CharField()),
        portfolio_ref=Cast(portfolio, CharField()) if portfolio else Value(None, output_field=CharField()),
        version_number=F("version") if version else Value(0),
    ).values_list(*FIELDS)


def _can_upload_workspace(member):
    return member.role in ("OWNER", "ADMIN") and not member.access_scope


@api_view(["GET", "POST"])
@parser_classes([MultiPartParser])
@permission_classes([IsAuthenticated])
def docs_library(request):
    workspace = active_workspace_for(request)
    member = active_membership_for(request, workspace)
    portfolios = _portfolios(request, member)
    if request.method == "POST":
        return _upload(request, member, portfolios)

    serializer = DocsFilters(data=request.query_params)
    serializer.is_valid(raise_exception=True)
    params = serializer.validated_data
    selected = params.get("portfolio") if params["scope"] == "portfolio" else None
    if selected and not portfolios.filter(pk=selected).exists():
        raise NotFound("This portfolio is unavailable.")
    scoped = _scope(request, member, portfolios, selected, params["q"])
    portfolio_ids = portfolios.order_by().values("pk")
    task_files = [
        _project(scoped["attachment"], "attachment", task="task", portfolio="task__work_list_id"),
        _project(scoped["brd"], "brd", task="task", version=True, portfolio="task__work_list_id"),
        _project(scoped["task-chat"], "task-chat", task="task_comment__task", chat=True,
                 portfolio="task_comment__task__work_list_id"),
    ]
    portfolio_files = _project(scoped["portfolio"], "portfolio", portfolio="portfolio_id")
    workspace_files = _project(scoped["workspace"], "workspace")
    chat_files = _project(scoped["chat"], "chat", chat=True, room="message__room__name")
    groups = {
        "all": [*task_files, portfolio_files, workspace_files, chat_files],
        "task": task_files,
        "portfolio": [
            _project(scoped["attachment"].filter(Q(task__work_list_id__in=portfolio_ids) |
                       Q(task__list_memberships__list_id__in=portfolio_ids)), "attachment", task="task", portfolio="task__work_list_id"),
            _project(scoped["brd"].filter(Q(task__work_list_id__in=portfolio_ids) |
                       Q(task__list_memberships__list_id__in=portfolio_ids)), "brd", task="task", version=True, portfolio="task__work_list_id"),
            _project(scoped["task-chat"].filter(Q(task_comment__task__work_list_id__in=portfolio_ids) |
                       Q(task_comment__task__list_memberships__list_id__in=portfolio_ids)), "task-chat",
                     task="task_comment__task", chat=True, portfolio="task_comment__task__work_list_id"),
            portfolio_files,
        ],
        "workspace": [workspace_files],
        "chat": [chat_files],
    }
    queries = groups[params["scope"]]
    rows = queries[0].union(*queries[1:]) if len(queries) > 1 else queries[0]
    rows = rows.order_by(F("uploaded").desc(nulls_last=True), "kind", "-file_id")
    offset = (params["page"] - 1) * PAGE_SIZE
    data = [dict(zip(FIELDS, row)) for row in rows[offset:offset + PAGE_SIZE + 1]]
    choices = [{"id": row.pk, "name": row.name, "can_upload": can_access_scope(request, row, write=True)
                and not any(node.archived_at for node in _scope_chain(row))}
               for row in portfolios.order_by("name", "pk").select_related("space", "folder")]
    labels = {str(choice["id"]): choice["name"] for choice in choices}
    task_ids = {record["task_ref"] for record in data if record["task_ref"]}
    secondary = {}
    for task_id, portfolio_id in TaskListMembership.objects.filter(
        task_id__in=task_ids, list_id__in=portfolio_ids,
    ).order_by("list__name", "list_id").values_list("task_id", "list_id"):
        secondary.setdefault(str(task_id), []).append(str(portfolio_id))
    for record in data:
        ids = [record.pop("portfolio_ref"), *secondary.get(record["task_ref"], [])]
        record["portfolios"] = [{"id": key, "name": labels[key]} for key in dict.fromkeys(ids) if key in labels]
    response = Response({"files": data[:PAGE_SIZE], "has_more": len(data) > PAGE_SIZE, "portfolios": choices,
                     "can_upload_workspace": _can_upload_workspace(member),
                     })
    response["Cache-Control"] = "private, no-store"
    return response


def _upload(request, member, portfolios):
    destination = request.data.get("portfolio", "")
    if destination:
        portfolio_id = serializers.UUIDField().run_validation(destination)
        portfolio = get_object_or_404(portfolios.select_related("space", "folder"), pk=portfolio_id)
        if not can_access_scope(request, portfolio, write=True) or any(node.archived_at for node in _scope_chain(portfolio)):
            raise PermissionDenied("You cannot upload to this portfolio.")
    else:
        if not _can_upload_workspace(member):
            raise PermissionDenied("Only workspace administrators can upload workspace-wide files.")
        portfolio = None
    files = prepare_task_attachments(request)
    if not files:
        raise serializers.ValidationError({"attachments": "Choose at least one file."})

    with transaction.atomic():
        rows = WorkspaceDocument.objects.bulk_create([
            WorkspaceDocument(workspace=member.workspace, portfolio=portfolio, name=file.name, size=file.size,
                              content=file.content, uploaded_by=request.user) for file in files
        ])
        for row in rows:
            record_audit(request, member.workspace, "docs.file_uploaded", "document", row.pk,
                         {"name": row.name, "portfolio_id": str(portfolio.pk) if portfolio else None})
    return Response({"uploaded": len(rows)}, status=201)


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def docs_download(request, kind, file_id):
    workspace = active_workspace_for(request)
    member = active_membership_for(request, workspace)
    scoped = _scope(request, member, _portfolios(request, member))
    if kind not in scoped:
        raise NotFound("File not found.")
    is_chat = kind in ("chat", "task-chat")
    try:
        key = (serializers.UUIDField() if is_chat else serializers.IntegerField(
            min_value=1, max_value=9223372036854775807,
        )).run_validation(file_id)
    except serializers.ValidationError as exc:
        raise NotFound("File not found.") from exc
    row = get_object_or_404(scoped[kind], pk=key)
    try:
        handle = row.file.open("rb") if is_chat else BytesIO(row.content)
    except (OSError, ValueError) as exc:
        raise NotFound("This file is unavailable.") from exc
    response = FileResponse(handle, as_attachment=True, filename=row.original_name if is_chat else row.name,
                            content_type="application/octet-stream")
    response["X-Content-Type-Options"] = "nosniff"
    response["Cache-Control"] = "private, no-store"
    return response
