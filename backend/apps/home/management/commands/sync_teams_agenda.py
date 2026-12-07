from datetime import timedelta
from time import sleep

from django.core.management.base import BaseCommand
from django.db import close_old_connections
from django.utils import timezone
from rest_framework.exceptions import APIException

from apps.home.models import HomeMeeting
from apps.home.teams_agenda import import_meeting_notes


class Command(BaseCommand):
    help = "Import explicit Teams agenda cues for recently ended, opted-in meetings."

    def add_arguments(self, parser):
        parser.add_argument("--watch", action="store_true", help="Check every 15 minutes in a dedicated worker.")

    def handle(self, *args, **options):
        if not options["watch"]:
            return self.sync_once()
        while True:
            close_old_connections()
            self.sync_once()
            close_old_connections()
            sleep(900)

    def sync_once(self):
        now = timezone.now()
        meetings = HomeMeeting.objects.filter(
            capture_teams_notes=True, teams_notes_checked_at__isnull=True,
            ends_at__gte=now-timedelta(hours=48), ends_at__lte=now,
            teams_event_id__isnull=False, sharing=HomeMeeting.Sharing.ATTENDEES,
        ).exclude(mom_status__in=(HomeMeeting.MomStatus.DRAFT, HomeMeeting.MomStatus.ARCHIVED, HomeMeeting.MomStatus.PUBLISHED))
        for meeting in meetings.order_by("-ends_at")[:15]:
            try:
                result = import_meeting_notes(meeting, automatic=True)
                if result["ready"]:
                    self.stdout.write(f"Meeting {meeting.pk}: {result['added']} agenda points added.")
            except (APIException, HomeMeeting.DoesNotExist):
                self.stderr.write(f"Meeting {meeting.pk}: import unavailable. Check organizer consent and Teams policy.")
