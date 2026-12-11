from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo


def add_working_minutes(start_at, minutes, workspace):
    """Add scheduled working minutes using a workspace's local calendar."""
    if minutes < 0:
        raise ValueError("minutes must be non-negative")
    zone = ZoneInfo(workspace.time_zone)
    work_days = set(workspace.work_days)
    holidays = set(workspace.holidays or [])
    current = start_at.astimezone(zone)
    remaining = minutes

    def next_workday_start(day):
        while day.weekday() not in work_days or day.isoformat() in holidays:
            day += timedelta(days=1)
        return datetime.combine(day, workspace.workday_start, tzinfo=zone)

    if current.date().weekday() not in work_days or current.date().isoformat() in holidays:
        current = next_workday_start(current.date())
    else:
        opening = datetime.combine(current.date(), workspace.workday_start, tzinfo=zone)
        closing = datetime.combine(current.date(), workspace.workday_end, tzinfo=zone)
        if current < opening:
            current = opening
        elif current >= closing:
            current = next_workday_start(current.date() + timedelta(days=1))

    while remaining > 0:
        closing = datetime.combine(current.date(), workspace.workday_end, tzinfo=zone)
        available = max(0, int((closing - current).total_seconds() // 60))
        if remaining <= available:
            current += timedelta(minutes=remaining)
            remaining = 0
        else:
            remaining -= available
            current = next_workday_start(current.date() + timedelta(days=1))
    return current


def add_dependency_buffer(released_at, minutes, workspace):
    """Apply successor-calendar lag; a zero buffer preserves the exact release instant."""
    if minutes < 0:
        raise ValueError("minutes must be non-negative")
    if minutes == 0:
        return released_at
    return add_working_minutes(released_at, minutes, workspace)


def workday_start_on_or_after(day, workspace):
    """Return the next configured opening instant for a date-only plan start."""
    zone = ZoneInfo(workspace.time_zone)
    work_days = set(workspace.work_days)
    holidays = set(workspace.holidays or [])
    current = day if isinstance(day, date) else day.date()
    while current.weekday() not in work_days or current.isoformat() in holidays:
        current += timedelta(days=1)
    return datetime.combine(current, workspace.workday_start, tzinfo=zone)


def add_schedule_buffer_days(due_at, days, workspace):
    """Extend the local due date by working dates, preserving its local time."""
    if not days:
        return due_at
    day_start = due_at.astimezone(ZoneInfo(workspace.time_zone))
    day = day_start.date()
    holidays = set(workspace.holidays or [])
    work_days = set(workspace.work_days)
    if not work_days or days < 0:
        raise ValueError("Buffer requires a working calendar and nonnegative days.")
    for _ in range(days):
        day += timedelta(days=1)
        while day.weekday() not in work_days or day.isoformat() in holidays:
            day += timedelta(days=1)
    result = datetime.combine(day, day_start.timetz())
    # Normalize a wall time in a DST jump to an actual instant.
    return datetime.fromtimestamp(result.timestamp(), tz=result.tzinfo)
