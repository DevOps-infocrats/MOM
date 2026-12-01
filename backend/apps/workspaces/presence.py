from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .models import WorkspaceMembership, WorkspacePresenceHour

PRESENCE_HISTORY_DAYS = 30


def workspace_zone(workspace):
    try:
        return ZoneInfo(workspace.time_zone)
    except ZoneInfoNotFoundError:
        return ZoneInfo("UTC")


def record_presence_hour(membership: WorkspaceMembership, workspace=None, observed_at=None):
    observed_at = observed_at or timezone.now()
    workspace = workspace or membership.workspace
    zone = workspace_zone(workspace)
    local_hour = observed_at.astimezone(zone).replace(minute=0, second=0, microsecond=0)
    sample, created = WorkspacePresenceHour.objects.get_or_create(
        membership=membership,
        hour_started_at=local_hour,
    )
    if created:
        cutoff = observed_at - timedelta(days=PRESENCE_HISTORY_DAYS)
        WorkspacePresenceHour.objects.filter(hour_started_at__lt=cutoff).delete()
    return sample


def hourly_presence_for_date(workspace, selected_date: date | None = None, team=None):
    zone = workspace_zone(workspace)
    now = timezone.now()
    local_today = now.astimezone(zone).date()
    selected_date = selected_date or local_today
    oldest_date = local_today - timedelta(days=PRESENCE_HISTORY_DAYS - 1)
    if selected_date < oldest_date or selected_date > local_today:
        raise ValidationError({"date": f"Choose a date from {oldest_date.isoformat()} through {local_today.isoformat()}."})

    start = datetime.combine(selected_date, time.min, tzinfo=zone)
    end = datetime.combine(selected_date + timedelta(days=1), time.min, tzinfo=zone)
    samples = WorkspacePresenceHour.objects.filter(
        membership__workspace=workspace,
        membership__state=WorkspaceMembership.State.ACTIVE,
        hour_started_at__gte=start,
        hour_started_at__lt=end,
    )
    if team is not None:
        samples = samples.filter(membership__team_memberships__team=team)
    samples = samples.values_list("membership_id", "hour_started_at")

    members_by_hour = [set() for _ in range(24)]
    all_seen = set()
    for membership_id, hour_started_at in samples.iterator():
        local_sample = hour_started_at.astimezone(zone)
        if local_sample.date() == selected_date:
            members_by_hour[local_sample.hour].add(str(membership_id))
            all_seen.add(str(membership_id))

    return {
        "date": selected_date.isoformat(),
        "time_zone": workspace.time_zone,
        "team_id": str(team.id) if team else None,
        "retention_days": PRESENCE_HISTORY_DAYS,
        "members_seen": len(all_seen),
        "hourly": [
            {"hour": hour, "online_count": len(members)}
            for hour, members in enumerate(members_by_hour)
        ],
    }
