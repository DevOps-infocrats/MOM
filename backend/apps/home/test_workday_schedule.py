from datetime import datetime, time
from unittest.mock import patch
from zoneinfo import ZoneInfo

from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from .models import HomeTask


class TaskWorkdayScheduleTests(APITestCase):
    tasks = "/api/v1/home/tasks/"

    def setUp(self):
        self.owner = get_user_model().objects.create_user(email="calendar-owner@example.test", full_name="Owner")
        self.workspace = self.owner.owned_workspaces.get()
        self.member = self.workspace.memberships.get(user=self.owner)
        self.workspace.time_zone = "Asia/Kolkata"
        self.workspace.work_days = [0, 1, 2, 3, 4]
        self.workspace.workday_start = time(9)
        self.workspace.workday_end = time(16, 30)
        self.workspace.holidays = ["2026-12-07"]
        self.workspace.save()
        self.headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.pk)}
        self.client.force_authenticate(self.owner)

    def stamp(self, d, h, minute=0):
        return datetime(2026, 12, d, h, minute, tzinfo=ZoneInfo("Asia/Kolkata"))

    def create_dynamic(self, **extra):
        response = self.client.post(self.tasks, {
            "title": "Calendar task", "status": "ASSIGNED",
            "planned_start_date": "2026-12-02", "scheduled_work_days": 4,
            "assignee_ids": [str(self.owner.pk)], "accountability_source": "MANUAL",
            "accountable_person_id": str(self.owner.pk), **extra,
        }, format="json", **self.headers)
        self.assertEqual(response.status_code, 201, response.data)
        return HomeTask.objects.get(pk=response.data["id"])

    def set_status(self, task, status):
        response = self.client.patch(self.tasks + str(task.pk) + "/", {"status": status},
                                     format="json", **self.headers)
        self.assertEqual(response.status_code, 200, response.data)
        task.refresh_from_db()

    def test_plans_and_recalculates_from_first_active_start_only(self):
        task = self.create_dynamic(due_at=self.stamp(2, 10).isoformat(), time_estimate_minutes=1)
        self.assertEqual(task.time_estimate_minutes, 4 * 450)
        self.assertEqual(task.planned_due_at, self.stamp(8, 16, 30))
        self.assertIsNone(task.actual_start_at)
        with patch("apps.home.views.timezone.now", return_value=self.stamp(4, 9)):
            self.set_status(task, "BLOCKED")
            self.assertIsNone(task.actual_start_at)
            self.set_status(task, "IN_PROGRESS")
        self.assertEqual(task.actual_start_at, self.stamp(4, 9))
        self.assertEqual(task.planned_due_at, self.stamp(8, 16, 30))
        self.assertEqual(task.due_at, self.stamp(10, 16, 30))
        with patch("apps.home.views.timezone.now", return_value=self.stamp(10, 13)):
            self.set_status(task, "ASSIGNED")
            self.set_status(task, "IN_PROGRESS")
        self.assertEqual(task.actual_start_at, self.stamp(4, 9))
        self.assertEqual(task.due_at, self.stamp(10, 16, 30))

    def test_off_hours_anchor_rolls_to_next_workspace_day(self):
        task = self.create_dynamic(scheduled_work_days=1)
        with patch("apps.home.views.timezone.now", return_value=self.stamp(4, 18)):
            self.set_status(task, "IN_PROGRESS")
        self.assertEqual(task.actual_start_at, self.stamp(4, 18))
        self.assertEqual(task.due_at, self.stamp(8, 16, 30))

    def test_fixed_end_is_preserved_when_started(self):
        task = self.create_dynamic(scheduled_work_days=None, due_at=self.stamp(12, 10).isoformat())
        with patch("apps.home.views.timezone.now", return_value=self.stamp(4, 9)):
            self.set_status(task, "IN_PROGRESS")
        self.assertEqual(task.due_at, self.stamp(12, 10))
        self.assertEqual(task.actual_start_at, self.stamp(4, 9))

    def test_rejects_missing_planned_start_and_invalid_duration(self):
        for payload in ({"scheduled_work_days": 4}, {"scheduled_work_days": 0, "planned_start_date": "2026-12-02"}):
            response = self.client.post(self.tasks, {"title": "Missing plan", **payload}, format="json", **self.headers)
            self.assertEqual(response.status_code, 400, response.data)
