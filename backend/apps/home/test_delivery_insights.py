from datetime import datetime, time, timedelta
from types import SimpleNamespace
from unittest.mock import patch
from zoneinfo import ZoneInfo

from django.contrib.auth import get_user_model
from django.test import SimpleTestCase
from django.utils import timezone
from rest_framework.test import APITestCase

from apps.workspaces.models import Team, TeamMembership, WorkspaceMembership
from .delivery_models import DeliveryCommitment, DeliveryWait
from .delivery_scoring import evaluate
from .delivery_tracking import track_planned_assignment
from .models import HomeTask, HomeTaskDependency
from .serializers import TaskSerializer


class DeliveryScoringTests(SimpleTestCase):
    def test_holidays_overlaps_and_only_remaining_lateness_count(self):
        cal = SimpleNamespace(time_zone="Asia/Kolkata", work_days=[0, 1, 2, 3, 4],
                              workday_start=time(9), workday_end=time(17), holidays=["2026-12-14"])
        zone = ZoneInfo(cal.time_zone)
        def stamp(day, hour):
            return datetime(2026, 12, day, hour, tzinfo=zone)
        waits = [(stamp(10, 13), stamp(11, 13)), (stamp(11, 9), stamp(11, 13))]
        due, excused, late, score = evaluate(stamp(11, 17), stamp(16, 17), 1920, waits, cal)
        self.assertEqual((due, excused, late, score), (stamp(15, 17), 480, 480, 75))
        self.assertEqual(evaluate(stamp(11, 17), stamp(15, 17), 1920, waits, cal)[-1], 100)
        self.assertEqual(evaluate(stamp(11, 17), stamp(18, 17), 60, waits, cal)[-1], 0)


class DeliveryInsightsTests(APITestCase):
    def setUp(self):
        users = get_user_model()
        self.owner = users.objects.create_user(email="delivery-owner@example.test", full_name="Owner")
        self.worker = users.objects.create_user(email="delivery-worker@example.test", full_name="Worker")
        self.outsider = users.objects.create_user(email="delivery-outsider@example.test", full_name="Outsider")
        self.workspace = self.owner.owned_workspaces.get()
        self.member = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.worker)
        self.task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Successor",
                                            due_at=timezone.now()+timedelta(days=5), planned_duration_minutes=480)
        self.task.assignees.add(self.worker)
        self.dep = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Predecessor")
        self.task.blocked_by.add(self.dep)
        self.edge = HomeTaskDependency.objects.create(predecessor=self.dep, successor=self.task, relation_type="FF")
        self.url = f"/api/v1/workspaces/{self.workspace.pk}/delivery-insights/"
        self.client.force_authenticate(self.owner)

    def grant_view(self):
        self.member.permission_overrides = {"view_delivery_insights": True}
        self.member.save(update_fields=["permission_overrides"])

    def payload(self, role="ASSIGNEE"):
        return {"task_id": self.task.pk, "member_id": self.member.pk, "role": role, "label": "Handoff",
                "due_at": self.task.due_at.isoformat(), "planned_minutes": 480}

    def add(self):
        response = self.client.post(self.url, self.payload(), format="json")
        self.assertEqual(response.status_code, 201, response.data)
        return response.data["id"]

    def event(self, row, action, **fields):
        return self.client.post(f"{self.url}{row}/events/", {"action": action, **fields}, format="json")

    def test_team_filters_only_describe_visible_members_and_authorized_teams(self):
        own_team = Team.objects.create(workspace=self.workspace, name="Delivery")
        other_team = Team.objects.create(workspace=self.workspace, name="Separate team")
        TeamMembership.objects.create(team=own_team, membership=self.member)
        owner_membership = self.workspace.memberships.get(user=self.owner)
        TeamMembership.objects.create(team=other_team, membership=owner_membership)
        self.assertEqual({str(t["id"]) for t in self.client.get(self.url).data["teams"]},
                         {str(own_team.pk),str(other_team.pk)})
        self.grant_view()
        self.client.force_authenticate(self.worker)
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([str(t["id"]) for t in response.data["teams"]], [str(own_team.pk)])
        profile = next(p for p in response.data["profiles"] if str(p["id"]) == str(self.member.pk))
        self.assertEqual([str(t) for t in profile["team_ids"]], [str(own_team.pk)])

    def test_role_boundaries_and_immutable_plan(self):
        self.assertEqual(self.client.post(self.url, self.payload("ACCOUNTABLE"), format="json").status_code, 400)
        row = self.add()
        self.assertEqual(self.client.post(self.url, self.payload(), format="json").status_code, 400)
        self.task.due_at += timedelta(days=3)
        self.task.save(update_fields=["due_at"])
        self.assertNotEqual(self.task.due_at, DeliveryCommitment.objects.get(pk=row).original_due_at)
        self.client.force_authenticate(self.outsider)
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.client.force_authenticate(self.worker)
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.grant_view()
        self.assertEqual(self.client.get(self.url).status_code, 200)
        self.assertFalse(self.client.get(self.url).data["can_manage"])
        self.assertEqual(self.client.post(self.url, self.payload(), format="json").status_code, 403)
        self.assertEqual(self.event(row, "void", reason="test").status_code, 403)
        self.assertEqual(self.event(row, "start").status_code, 200)

    def test_report_release_approve_and_score(self):
        self.dep.assignees.add(self.worker)
        row = self.add()
        self.grant_view()
        self.client.force_authenticate(self.worker)
        self.assertEqual(self.event(row, "start").status_code, 200)
        self.assertEqual(self.event(row, "wait", predecessor_id=self.dep.pk).status_code, 200)
        self.assertEqual(self.event(row, "wait", predecessor_id=self.dep.pk).status_code, 200)
        wait = DeliveryWait.objects.get()
        self.assertEqual(self.client.get(self.url).data["commitments"][0]["state"], "Needs review")
        self.assertEqual(self.event(row, "approve", wait_id=wait.pk, reason="Verified").status_code, 403)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.event(row, "approve", wait_id=wait.pk, reason="Verified").status_code, 400)
        self.dep.completed_at = timezone.now()
        self.dep.status = HomeTask.Status.DONE
        self.dep.save(update_fields=["status", "completed_at"])
        self.assertEqual(self.event(row, "approve", wait_id=wait.pk, reason="Verified").status_code, 200)
        self.assertEqual(self.event(row, "reject", wait_id=wait.pk, reason="Changed").status_code, 400)
        self.client.force_authenticate(self.worker)
        self.assertEqual(self.event(row, "handoff").status_code, 200)
        summary = self.client.get(self.url).data
        self.assertEqual(summary["commitments"][0]["score"], 100)
        self.assertIsNone(summary["profiles"][0]["score"])

    def test_finish_dependency_permits_start_but_not_finishing(self):
        endpoint = f"/api/v1/home/tasks/{self.task.pk}/"
        headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.pk)}
        response = self.client.patch(endpoint, {"status": "IN_PROGRESS"}, format="json", **headers)
        self.assertEqual(response.status_code, 200, response.data)
        response = self.client.patch(endpoint, {"status": "DONE"}, format="json", **headers)
        self.assertEqual(response.status_code, 409, response.data)
        self.edge.relation_type = "IN"
        self.edge.save(update_fields=["relation_type"])
        response = self.client.patch(endpoint, {"status": "DONE"}, format="json", **headers)
        self.assertEqual(response.status_code, 200, response.data)

    def test_automatic_snapshot_and_completion_for_single_assignee(self):
        track_planned_assignment(self.task, self.owner)
        track_planned_assignment(self.task, self.owner)
        self.assertEqual(DeliveryCommitment.objects.count(), 1)
        self.dep.completed_at = timezone.now()
        self.dep.save(update_fields=["completed_at"])
        self.task.status, self.task.completed_at = HomeTask.Status.DONE, timezone.now()
        self.task.save(update_fields=["status", "completed_at"])
        self.assertEqual(self.client.get(self.url).data["commitments"][0]["score"], 100)
        self.task.completed_at = None
        self.task.status = HomeTask.Status.IN_PROGRESS
        self.task.save(update_fields=["status", "completed_at"])
        self.assertIsNone(self.client.get(self.url).data["commitments"][0]["score"])


    def test_late_unreported_dependency_requires_a_review(self):
        row = self.add()
        commitment = DeliveryCommitment.objects.get(pk=row)
        deadline = commitment.original_due_at
        self.dep.completed_at = deadline + timedelta(hours=1)
        self.dep.save(update_fields=["completed_at"])
        self.task.status, self.task.completed_at = HomeTask.Status.DONE, deadline + timedelta(hours=2)
        self.task.save(update_fields=["status", "completed_at"])
        with patch("apps.home.delivery_views.timezone.now", return_value=deadline + timedelta(hours=3)):
            result = self.client.get(self.url)
            self.assertEqual(result.status_code, 200, result.data)
            self.assertEqual(result["Cache-Control"], "private, no-store")
            self.assertEqual(result.data["commitments"][0]["state"], "Needs review")
            self.assertEqual(self.event(row, "review_unreported", predecessor_id=self.dep.pk, reason="Independent work continued despite the predecessor").status_code, 200)
            self.assertEqual(self.client.get(self.url).data["commitments"][0]["state"], "Scored")

    def test_people_and_tasks_without_scoring_history(self):
        hidden = HomeTask.objects.create(workspace=self.outsider.owned_workspaces.get(), owner=self.outsider, title="Other workspace")
        hidden.assignees.add(self.outsider)
        unassigned_member = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.outsider)
        for is_owner in (True, False):
            if not is_owner:
                self.grant_view()
                self.client.force_authenticate(self.worker)
            response = self.client.get(self.url)
            self.assertEqual(response.status_code, 200, response.data)
            data = response.data
            self.assertEqual(data["commitments"], [])
            self.assertEqual([row["id"] for row in data["activity_tasks"]], [self.task.pk])
            self.assertEqual(data["activity_tasks"][0]["created_at"], self.task.created_at)
            self.assertLessEqual(data["chart_as_of"], timezone.now())
            self.assertEqual(data["activity_tasks"][0]["people"], [{"id": self.member.pk, "roles": ["Assignee"]}])
            expected = {row["id"] for row in data["profiles"]}
            self.assertIn(self.member.pk, expected)
            self.assertEqual(unassigned_member.pk in expected, is_owner)
            self.assertTrue(all(row["score"] is None for row in data["profiles"]))
