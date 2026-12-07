import hashlib
import json
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import transaction
from django.db.models import Max
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException, NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.home.models import MemberTaskPriority
from apps.workspaces.context import active_membership_for
from apps.workspaces.models import WorkspaceMembership
from .models import PlannerBlock
from .services import (UTC, accessible_tasks, agenda, block_payload, capacity_window, iso,
                       local_instant, meetings_for, queue, readiness, time_off_in)


class Conflict(APIException):
    status_code = 409
    default_code = "planner_conflict"

    def __init__(self, code, detail):
        super().__init__({"code": code, "detail": detail})


class BlockInput(serializers.Serializer):
    task_id = serializers.UUIDField(required=False, allow_null=True)
    label = serializers.CharField(required=False, allow_blank=True, max_length=120)
    starts_at = serializers.CharField(required=False, max_length=56)
    ends_at = serializers.CharField(required=False, max_length=56)
    local_start = serializers.CharField(required=False, max_length=16)
    duration_minutes = serializers.IntegerField(required=False, min_value=15, max_value=480)
    offset_minutes = serializers.IntegerField(required=False, min_value=-840, max_value=840)
    client_request_id = serializers.UUIDField(required=False)
    version = serializers.IntegerField(required=False, min_value=1)


def membership_for(request, lock=False):
    if not settings.PLANNER_ENABLED:
        raise NotFound("Planner is disabled in this deployment.")
    membership = active_membership_for(request)
    if not lock:
        return membership
    membership = WorkspaceMembership.objects.select_for_update().select_related("workspace", "user").filter(
        pk=membership.pk, state=WorkspaceMembership.State.ACTIVE,
    ).first()
    if not membership:
        raise PermissionDenied("An active workspace membership is required.")
    return membership


def editable_task(request, membership, task_id):
    if not task_id:
        raise NotFound("This task is no longer available for planning.")
    task = accessible_tasks(request, membership).filter(pk=task_id).first()
    if not task:
        raise NotFound("Choose an active task assigned to you in this workspace.")
    return task


def get_times(form, zone):
    if "local_start" in form:
        if not form.get("duration_minutes") or "starts_at" in form or "ends_at" in form:
            raise ValidationError({"local_start":"Give a local start and duration, or two offset timestamps."})
        try:
            wall = datetime.strptime(form["local_start"], "%Y-%m-%dT%H:%M")
        except ValueError as exc:
            raise ValidationError({"local_start":"Choose a date and time."}) from exc
        start = local_instant(wall, zone, form.get("offset_minutes"))
        return start, start + timedelta(minutes=form["duration_minutes"])
    try:
        start = parse_datetime(form.get("starts_at", ""))
        end = parse_datetime(form.get("ends_at", ""))
    except (ValueError, OverflowError):
        start = end = None
    if not start or not end or not timezone.is_aware(start) or not timezone.is_aware(end):
        raise ValidationError({"starts_at":"Both instants need an explicit UTC offset."})
    return start.astimezone(UTC), end.astimezone(UTC)


def validate_window(membership, start, end, zone, task, instance=None):
    now_day = timezone.now().astimezone(zone).date()
    day = start.astimezone(zone).date()
    if day < now_day or day > now_day + timedelta(days=365):
        raise ValidationError({"local_start":"Choose a date from today through the next 365 days."})
    if not (timedelta(minutes=15) <= end-start <= timedelta(hours=8)) or end.astimezone(zone).date() != day:
        raise ValidationError({"duration_minutes":"Use 15 to 480 minutes within a single workspace-local day."})
    opening = capacity_window(membership.workspace, zone, day)
    if not opening or start < opening[0] or end > opening[1] or time_off_in(membership, day).exists():
        raise Conflict("OUTSIDE_AVAILABILITY", "Choose a time within your work hours on an available day.")
    if task and readiness(task) != "READY":
        raise Conflict("TASK_NOT_READY", "This task is blocked, complete, or waiting on a dependency.")
    overlap = membership.planner_blocks.filter(cancelled_at__isnull=True, starts_at__lt=end, ends_at__gt=start)
    if instance:
        overlap = overlap.exclude(pk=instance.pk)
    if overlap.exists():
        raise Conflict("BLOCK_CONFLICT", "That time overlaps another work block. Pick one of your free slots.")
    if meetings_for(membership, start, end):
        raise Conflict("MEETING_CONFLICT", "That time overlaps a meeting you attend. Pick one of your free slots.")


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def agenda_view(request):
    membership = membership_for(request)
    workspace = membership.workspace
    today = timezone.now().astimezone(ZoneInfo(workspace.time_zone)).date()
    try:
        day = date.fromisoformat(request.query_params.get("from", today.isoformat()))
        days = int(request.query_params.get("days", 1))
    except (ValueError, TypeError) as exc:
        raise ValidationError({"from":"Choose a date and a window of 1 to 14 days."}) from exc
    if not 1 <= days <= 14 or abs((day-today).days) > 730:
        raise ValidationError({"days":"Use 1 to 14 days within two years of today."})
    response = Response(agenda(request, membership, day, days))
    response["Cache-Control"] = "no-store"
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def queue_view(request):
    response = Response(queue(request, membership_for(request)))
    response["Cache-Control"] = "no-store"
    return response


def payload(request, membership, block):
    titles = dict(accessible_tasks(request, membership).filter(pk=block.task_id).values_list("id", "title")) if block.task_id else {}
    return block_payload(block, titles)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def create_block(request):
    membership = membership_for(request, lock=True)
    parser = BlockInput(data=request.data)
    parser.is_valid(raise_exception=True)
    form = parser.validated_data
    key = form.get("client_request_id")
    if not key:
        raise ValidationError({"client_request_id":"A request ID is required."})
    zone = ZoneInfo(membership.workspace.time_zone)
    start, end = get_times(form, zone)
    task_id, label = form.get("task_id"), form.get("label", "")
    if bool(task_id) == bool(label):
        raise ValidationError({"label":"Choose one assigned task or give your focus block a name."})
    fingerprint = hashlib.sha256(json.dumps([str(task_id or ""), label, iso(start), iso(end)]).encode()).hexdigest()
    block = membership.planner_blocks.filter(request_key=key).first()
    if block:
        if fingerprint != block.request_fingerprint:
            raise Conflict("REQUEST_REUSED", "This request ID was already used for a different work block.")
        return Response(payload(request, membership, block))
    task = editable_task(request, membership, task_id) if task_id else None
    validate_window(membership, start, end, zone, task)
    block = PlannerBlock.objects.create(
        membership=membership, task=task, kind=PlannerBlock.Kind.TASK if task else PlannerBlock.Kind.FOCUS,
        label=label, starts_at=start, ends_at=end, request_key=key, request_fingerprint=fingerprint,
    )
    return Response(payload(request, membership, block), status=201)


@api_view(["PATCH", "POST"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def edit_block(request, block_id, cancel=False):
    if (cancel and request.method != "POST") or (not cancel and request.method != "PATCH"):
        return Response({"detail":"Method not allowed."}, status=405)
    membership = membership_for(request, lock=True)
    block = membership.planner_blocks.filter(pk=block_id).first()
    if not block:
        raise NotFound("Work block not found.")
    parser = BlockInput(data=request.data)
    parser.is_valid(raise_exception=True)
    form = parser.validated_data
    if cancel and block.cancelled_at:
        return Response(payload(request, membership, block))
    if form.get("version") != block.version:
        raise Conflict("STALE_VERSION", "This block changed elsewhere. Refresh the plan before saving again.")
    if cancel:
        block.cancelled_at = timezone.now()
        block.version += 1
        block.save(update_fields=("cancelled_at", "version", "updated_at"))
        return Response(payload(request, membership, block))
    if block.cancelled_at:
        raise Conflict("CANCELLED", "A cancelled block cannot be edited.")
    if "task_id" in form:
        raise ValidationError({"task_id":"The linked task cannot be changed."})
    zone = ZoneInfo(membership.workspace.time_zone)
    start, end = get_times(form, zone)
    task = editable_task(request, membership, block.task_id) if block.kind == PlannerBlock.Kind.TASK else None
    label = form.get("label", block.label)
    if (not task and not label) or (task and label):
        raise ValidationError({"label":"Each focus block needs a name. Task blocks use the task title."})
    validate_window(membership, start, end, zone, task, instance=block)
    block.starts_at, block.ends_at, block.label = start, end, label
    block.version += 1
    block.save(update_fields=("starts_at", "ends_at", "label", "version", "updated_at"))
    return Response(payload(request, membership, block))


@api_view(["PUT", "DELETE"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def pin_task(request, task_id):
    membership = membership_for(request, lock=True)
    rows = MemberTaskPriority.objects.filter(membership=membership)
    if request.method == "DELETE":
        rows.filter(task_id=task_id).delete()
        return Response(status=204)
    task = editable_task(request, membership, task_id)
    if readiness(task) == "DONE":
        raise ValidationError({"task_id":"Completed tasks cannot be pinned."})
    highest = rows.aggregate(high=Max("position"))["high"]
    if not rows.filter(task=task).exists():
        if rows.count() >= 30:
            raise ValidationError({"task_id":"Unpin another task before adding more than 30 priorities."})
        if highest is not None and highest > 30000:
            for pos, row in enumerate(rows.order_by("position", "created_at")):
                rows.filter(pk=row.pk).update(position=pos)
            highest = rows.count()-1
        rows.create(membership=membership, task=task, position=0 if highest is None else highest+1)
    return Response(status=204)
