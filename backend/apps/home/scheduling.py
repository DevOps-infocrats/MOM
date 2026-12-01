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
