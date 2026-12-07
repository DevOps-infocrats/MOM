from datetime import datetime, time, timedelta, timezone as utc
from uuid import UUID
from zoneinfo import ZoneInfo

from django.db.models import Sum
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.home.statuses import task_status_options
from apps.home.access import visible_task_filter
from apps.home.models import HomeMeeting, HomeTask, HomeTaskAssigneeAllocation, MemberTaskPriority
from apps.home.serializers import TaskSerializer
from apps.workspaces.models import WorkspaceTimeOff


UTC = utc.utc
LIMIT = 300


def iso(value):
    return value.astimezone(UTC).isoformat() if value else None


def wall_choices(local, zone):
    """Reject DST gaps and require an explicit UTC offset for ambiguous local times."""
    return sorted({
        instant for fold in (0, 1)
        if (instant := local.replace(tzinfo=zone, fold=fold).astimezone(UTC)).astimezone(zone).replace(tzinfo=None) == local
    })


def local_instant(local, zone, offset_minutes=None):
    choices = wall_choices(local, zone)
    if offset_minutes is not None:
        choices = [value for value in choices if value.astimezone(zone).utcoffset() == timedelta(minutes=offset_minutes)]
    if len(choices) != 1:
        if choices:
            raise ValidationError({"local_start": "This time occurs twice. Choose a time outside the clock change or supply its UTC offset."})
        raise ValidationError({"local_start": "This time does not occur in the workspace time zone. Choose another time."})
    return choices[0]


def boundary(day, clock, zone, *, end=False):
    wall = datetime.combine(day, clock)
    # Calendar configuration can fall in a DST gap. Move forward to the first valid minute.
    for minute in range(181):
        candidates = wall_choices(wall + timedelta(minutes=minute), zone)
        if candidates:
            return candidates[-1 if end else 0]
    return wall.replace(tzinfo=zone).astimezone(UTC)


def capacity_window(workspace, zone, day):
    if day.weekday() not in workspace.work_days or day.isoformat() in (workspace.holidays or []):
        return None
    if workspace.workday_start >= workspace.workday_end:
        return None
    start = boundary(day, workspace.workday_start, zone)
    end = boundary(day, workspace.workday_end, zone, end=True)
    return (start, end) if end > start else None


def within(interval, lo, hi):
    start, end = max(interval[0], lo), min(interval[1], hi)
    return (start, end) if start < end else None


def open_intervals(lo, hi, occupied):
    cursor = lo
    gaps = []
    for start, end in sorted(window for row in occupied if (window := within(row, lo, hi))):
        if start > cursor:
            gaps.append((cursor, start))
        cursor = max(cursor, end)
    if cursor < hi:
        gaps.append((cursor, hi))
    return gaps


def minutes(rows):
    return round(sum((end - start).total_seconds() for start, end in rows) / 60)


def meetings_for(membership, lo, hi):
    user = membership.user
    email = user.email.strip().casefold()
    user_id = str(user.id)
    rows = HomeMeeting.objects.filter(workspace_id=membership.workspace_id, starts_at__lt=hi, ends_at__gt=lo).exclude(mom_status=HomeMeeting.MomStatus.ARCHIVED).only(
        "id", "owner_id", "title", "starts_at", "ends_at", "participants"
    )
    result = []
    for meeting in rows:
        attendees = meeting.participants if isinstance(meeting.participants, list) else []
        def matches(value):
            if isinstance(value, str):
                return value.strip().casefold() in {email, user_id}
            if isinstance(value, dict):
                return str(value.get("email") or "").strip().casefold() == email or str(value.get("user_id") or "") == user_id
            return False
        if meeting.owner_id == user.id or any(matches(value) for value in attendees):
            result.append(meeting)
    return result


def time_off_in(membership, day, through=None):
    return WorkspaceTimeOff.objects.filter(workspace_id=membership.workspace_id, membership=membership, start_date__lte=through or day, end_date__gte=day)


def accessible_tasks(request, membership):
    return HomeTask.objects.filter(visible_task_filter(request, membership.workspace), workspace_id=membership.workspace_id, archived_at__isnull=True,
                                   assignees=membership.user_id).select_related("work_list", "workspace").distinct()


def readiness(task):
    current = next((item for item in task_status_options(task.work_list, task.workspace) if item["code"] == task.status), None)
    if task.completed_at or (current and current["category"] in ("DONE", "CLOSED")):
        return "DONE"
    if task.status == "BLOCKED" or (current and any(word in (current["code"] + " " + current["name"]).casefold() for word in ("block", "wait", "hold"))):
        return "BLOCKED"
    return TaskSerializer().get_readiness_state(task)


def block_payload(block, titles):
    linked = titles.get(block.task_id)
    return {
        "id": str(block.id), "kind": block.kind,
        "task_id": str(block.task_id) if linked else None,
        "title": (linked or "Unavailable task") if block.kind == "TASK" else block.label,
        "starts_at": iso(block.starts_at), "ends_at": iso(block.ends_at), "version": block.version,
        "cancelled": bool(block.cancelled_at), "unavailable": block.kind == "TASK" and not linked,
    }


def agenda(request, membership, day, count):
    workspace = membership.workspace
    zone = ZoneInfo(workspace.time_zone)
    hi_day = day + timedelta(days=count)
    lo, hi = boundary(day, time.min, zone), boundary(hi_day, time.min, zone)
    blocks = list(membership.planner_blocks.filter(cancelled_at__isnull=True, starts_at__lt=hi, ends_at__gt=lo))
    titles = dict(accessible_tasks(request, membership).filter(pk__in=[block.task_id for block in blocks if block.task_id]).values_list("id", "title"))
    meetings = meetings_for(membership, lo, hi)
    days_off = list(time_off_in(membership, day, hi_day - timedelta(days=1)).values_list("start_date", "end_date"))
    result = []
    def overlaps(a, b, left, right):
        return a < right and b > left
    for i in range(count):
        date = day + timedelta(days=i)
        left = boundary(date, time.min, zone)
        right = boundary(date + timedelta(days=1), time.min, zone)
        work = capacity_window(workspace, zone, date)
        off = any(start <= date <= end for start, end in days_off)
        window = None if off else work
        reserved = [(row.starts_at, row.ends_at) for row in blocks if overlaps(row.starts_at, row.ends_at, left, right)]
        my_meetings = [row for row in meetings if overlaps(row.starts_at, row.ends_at, left, right)]
        busy = [(row.starts_at, row.ends_at) for row in my_meetings]
        gaps = open_intervals(*window, reserved + busy) if window else []
        result.append({
            "date": date.isoformat(), "time_off": off,
            "work_start": iso(window[0]) if window else None, "work_end": iso(window[1]) if window else None,
            "capacity_minutes": minutes([window]) if window else 0, "free_minutes": minutes(gaps),
            "planned_minutes": minutes([clip for row in reserved if (clip := within(row, left, right))]),
            "meeting_minutes": minutes([clip for row in busy if (clip := within(row, left, right))]),
            "free_slots": [{"starts_at": iso(a), "ends_at": iso(b)} for a, b in gaps if (b-a).total_seconds() >= 900],
            "meetings": [{"id": str(row.id), "title": row.title, "starts_at": iso(row.starts_at), "ends_at": iso(row.ends_at)} for row in my_meetings],
            "blocks": [dict(block_payload(row, titles), conflict=off or not work or row.starts_at < work[0] or row.ends_at > work[1] or any(overlaps(row.starts_at,row.ends_at,a,b) for a,b in busy))
                       for row in blocks if overlaps(row.starts_at, row.ends_at, left, right)],
        })
    return {"time_zone": workspace.time_zone, "today": timezone.now().astimezone(zone).date().isoformat(), "days": result}


def queue(request, membership):
    now = timezone.now()
    zone = ZoneInfo(membership.workspace.time_zone)
    today = now.astimezone(zone).date()
    ranks = dict(MemberTaskPriority.objects.filter(membership=membership).values_list("task_id", "position"))
    source = accessible_tasks(request, membership).filter(completed_at__isnull=True).order_by("due_at", "id")
    tasks = list(source[:LIMIT+1])
    clipped = len(tasks) > LIMIT
    tasks = tasks[:LIMIT]
    ids = [task.id for task in tasks]
    allocations = dict(HomeTaskAssigneeAllocation.objects.filter(task_id__in=ids, user=membership.user_id).values_list("task_id", "allocation_percent"))
    reserved = {}
    for task_id, start, end in membership.planner_blocks.filter(task_id__in=ids, cancelled_at__isnull=True).values_list("task_id", "starts_at", "ends_at"):
        reserved[task_id] = reserved.get(task_id, 0) + minutes([(start, end)])
    priority = {"URGENT": 0, "HIGH": 1, "NORMAL": 2, "LOW": 3}
    rows = []
    for task in tasks:
        state = readiness(task)
        if state == "DONE":
            continue
        due_day = task.due_at.astimezone(zone).date() if task.due_at else None
        estimate = round(task.time_estimate_minutes * allocations.get(task.id, 100) / 100) if task.time_estimate_minutes else None
        timing = "OVERDUE" if task.due_at and task.due_at < now else "DUE_SOON" if due_day and due_day <= today + timedelta(days=7) else "LATER"
        planned = reserved.get(task.id, 0)
        rows.append({"id":str(task.id), "title":task.title, "due_at":iso(task.due_at), "priority":task.priority,
                     "readiness":state, "timing":timing, "estimate_minutes":estimate, "planned_minutes":planned,
                     "remaining_minutes":max(estimate-planned,0) if estimate is not None else None,
                     "pinned":task.id in ranks, "pin_rank":ranks.get(task.id)})
    rows.sort(key=lambda row: (row["pin_rank"] if row["pinned"] else 65536, {"OVERDUE":0,"DUE_SOON":1,"LATER":2}[row["timing"]],
                               priority.get(row["priority"], 4), row["due_at"] or "9999", row["id"]))
    return {"tasks": rows, "limited": clipped}
