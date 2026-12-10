from datetime import datetime, time, timedelta
from types import SimpleNamespace
from zoneinfo import ZoneInfo
from datetime import timezone as utc_timezone

from .scheduling import add_working_minutes


def snapshot_calendar(workspace):
    return {
        "time_zone": workspace.time_zone,
        "work_days": workspace.work_days,
        "workday_start": workspace.workday_start.isoformat(),
        "workday_end": workspace.workday_end.isoformat(),
        "holidays": workspace.holidays or [],
    }


def working_calendar(snapshot):
    return SimpleNamespace(**{
        **snapshot,
        "workday_start": time.fromisoformat(snapshot["workday_start"]),
        "workday_end": time.fromisoformat(snapshot["workday_end"]),
    })


def working_seconds(start, end, cal):
    if end <= start:
        return 0
    zone = ZoneInfo(cal.time_zone)
    day, last = start.astimezone(zone).date(), end.astimezone(zone).date()
    holidays, days = set(cal.holidays), set(cal.work_days)
    total = 0
    utc = utc_timezone.utc
    start, end = start.astimezone(utc), end.astimezone(utc)
    while day <= last:
        if day.weekday() in days and day.isoformat() not in holidays:
            opening = datetime.combine(day, cal.workday_start, zone).astimezone(utc)
            closing = datetime.combine(day, cal.workday_end, zone).astimezone(utc)
            total += max(0, (min(end, closing) - max(start, opening)).total_seconds())
        day += timedelta(days=1)
    return int(total)


def excused_minutes(intervals, cal):
    merged = []
    for start, end in sorted(intervals):
        if end <= start:
            continue
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    return sum(working_seconds(start, end, cal) for start, end in merged) // 60


def evaluate(original_due, completed, planned_minutes, intervals, cal):
    minutes = excused_minutes(intervals, cal)
    adjusted = add_working_minutes(original_due, minutes, cal) if minutes else original_due
    late = working_seconds(adjusted, completed, cal) if completed else 0
    denom = planned_minutes * 60
    deduction = (late * 100 * 2 + denom) // (denom * 2)
    return adjusted, minutes, late // 60, max(0, 100 - deduction)
