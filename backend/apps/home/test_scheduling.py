from datetime import datetime, time
from types import SimpleNamespace
from unittest import TestCase
from zoneinfo import ZoneInfo

from .scheduling import add_dependency_buffer, add_working_minutes, workday_start_on_or_after


class WorkingCalendarTests(TestCase):
    def setUp(self):
        self.calendar = SimpleNamespace(
            time_zone="Asia/Kolkata",
            work_days=[0, 1, 2, 3, 4],
            workday_start=time(9),
            workday_end=time(17),
            holidays=[],
        )

    def test_buffer_skips_weekend_and_preserves_workspace_timezone(self):
        finished = datetime(2026, 11, 27, 16, 0, tzinfo=ZoneInfo("Asia/Kolkata"))
        ready = add_working_minutes(finished, 120, self.calendar)
        self.assertEqual(ready.isoformat(), "2026-11-30T10:00:00+05:30")

    def test_buffer_skips_configured_holiday(self):
        self.calendar.holidays = ["2026-11-30"]
        finished = datetime(2026, 11, 27, 16, 0, tzinfo=ZoneInfo("Asia/Kolkata"))
        ready = add_working_minutes(finished, 120, self.calendar)
        self.assertEqual(ready.isoformat(), "2026-12-01T10:00:00+05:30")

    def test_zero_buffer_preserves_release_instant_after_working_hours(self):
        released = datetime(2026, 11, 27, 18, 15, tzinfo=ZoneInfo("Asia/Kolkata"))
        self.assertEqual(add_dependency_buffer(released, 0, self.calendar), released)

    def test_planned_minutes_cross_shift_and_dst_using_local_hours(self):
        self.calendar.time_zone = "America/New_York"
        started = datetime(2026, 3, 6, 16, 0, tzinfo=ZoneInfo("America/New_York"))
        finish = add_working_minutes(started, 120, self.calendar)
        self.assertEqual(finish.isoformat(), "2026-03-09T10:00:00-04:00")

    def test_date_only_plan_starts_at_local_open_and_skips_weekends(self):
        start = workday_start_on_or_after(datetime(2026, 11, 28, 12, tzinfo=ZoneInfo("UTC")).date(), self.calendar)
        self.assertEqual(start.isoformat(), "2026-11-30T09:00:00+05:30")
