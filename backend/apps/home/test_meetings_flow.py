from datetime import timedelta

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APITestCase

from apps.workspaces.models import WorkspaceMembership
from .models import HomeMeeting, HomeMeetingAttendee, HomeTask


class MeetingsWorkflowTests(APITestCase):
    meetings = "/api/v1/home/meetings/"
    agenda = "/api/v1/home/meeting-agenda-items/"
    decisions = "/api/v1/home/meeting-decisions/"
    actions = "/api/v1/home/meeting-action-items/"

    def setUp(self):
        user = get_user_model()
        self.owner = user.objects.create_user(email="organizer@example.test", full_name="Organizer")
        self.attendee = user.objects.create_user(email="attendee@example.test", full_name="Attendee")
        self.reader = user.objects.create_user(email="reader@example.test", full_name="Reader")
        self.outsider = user.objects.create_user(email="outside@example.test", full_name="Outsider")
        self.workspace = self.owner.owned_workspaces.get()
        for person in [self.attendee, self.reader]:
            WorkspaceMembership.objects.create(user=person, workspace=self.workspace, role=WorkspaceMembership.Role.MEMBER, manager=WorkspaceMembership.objects.get(user=self.owner, workspace=self.workspace))
        self.client.defaults["HTTP_X_WORKSPACE_ID"] = str(self.workspace.pk)
        self.client.force_authenticate(self.owner)

    def create(self, **overrides):
        start = timezone.now() + timedelta(days=1)
        return self.client.post(self.meetings, {
            "title": "Project review", "starts_at": start.isoformat(), "ends_at": (start + timedelta(minutes=45)).isoformat(),
            "time_zone": "Asia/Kolkata", "template": "WEEKLY_REVIEW", "location_or_link": "Room 3", **overrides,
        }, format="json")

    def test_create_edit_delete_draft_and_attendee_round_trip(self):
        initial = self.create(mom_status="DRAFT", attendees=[
            {"user_id": str(self.attendee.pk), "role": "OPTIONAL"},
            {"email": "Guest@example.test", "role": "REQUIRED"},
        ])
        self.assertEqual(initial.status_code, 201, initial.data)
        self.assertEqual(initial.data["duration_minutes"], 45)
        self.assertEqual(initial.data["participants"], ["attendee@example.test", "guest@example.test"])
        self.assertEqual([row["role"] for row in initial.data["attendees"]], ["OPTIONAL", "REQUIRED"])
        self.assertEqual(HomeMeetingAttendee.objects.count(), 2)
        url = f"{self.meetings}{initial.data['id']}/"
        saved = self.client.patch(url, {"title": "Updated", "mom_status": "PREPARING", "attendees": [{"user_id": str(self.attendee.pk)}]}, format="json")
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertEqual(saved.data["participants"], ["attendee@example.test"])
        self.assertEqual(self.client.get(self.meetings, {"search": "Updated", "attendee": "attendee@example.test"}).data[0]["title"], "Updated")
        self.assertEqual(self.client.delete(url).status_code, 204)
        self.assertFalse(HomeMeetingAttendee.objects.exists())

    def test_attendee_timezone_and_duplicate_validation(self):
        for rows in [
            [{"email": "broken-email"}],
            [{"user_id": str(self.outsider.pk)}],
            [{"user_id": str(self.attendee.pk)}, {"email": "ATTENDEE@example.test"}],
        ]:
            self.assertEqual(self.create(attendees=rows).status_code, 400)
        self.assertEqual(self.create(time_zone="Not/AZone").status_code, 400)
        self.assertEqual(self.create(ends_at=timezone.now().isoformat()).status_code, 400)
        self.assertFalse(HomeMeeting.objects.exists())

    def test_attendee_only_scope_covers_overview_and_children(self):
        result = self.create(sharing="ATTENDEES", attendees=[{"user_id": str(self.attendee.pk)}])
        self.assertEqual(result.status_code, 201, result.data)
        meeting_id = result.data["id"]
        url = f"{self.meetings}{meeting_id}/"
        self.client.force_authenticate(self.attendee)
        self.assertEqual(self.client.get(url).status_code, 200)
        self.assertEqual(self.client.patch(url, {"summary": "Attendee summary"}, format="json").status_code, 200)
        self.assertEqual(self.client.patch(url, {"title": "Not permitted"}, format="json").status_code, 403)
        topic = self.client.post(self.agenda, {"meeting": meeting_id, "title": "Attendee topic"}, format="json")
        self.assertEqual(topic.status_code, 201, topic.data)
        self.client.force_authenticate(self.reader)
        self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(self.client.get(self.agenda + topic.data["id"] + "/").status_code, 404)
        self.assertEqual(self.client.get("/api/v1/home/overview/").data["upcoming_meetings"], [])
        self.assertEqual(self.client.get("/api/v1/home/overview/all-tasks/").data["upcoming_meetings"], [])
        self.client.force_authenticate(self.outsider)
        self.assertEqual(self.client.get(url).status_code, 403)

    def test_notes_agenda_and_decisions(self):
        result = self.create()
        meeting_id = result.data["id"]
        url = f"{self.meetings}{meeting_id}/"
        notes = self.client.patch(url, {"notes_rich": '<h2>Notes</h2><p><strong>Important</strong><a href="https://example.test">Reference</a><img alt="Lab image"></p>'}, format="json")
        self.assertEqual(notes.status_code, 200, notes.data)
        self.assertIn("<strong>Important</strong>", notes.data["notes_rich"])
        self.assertNotIn("<img", notes.data["notes_rich"])
        self.assertIn("https://example.test", notes.data["notes_rich"])
        topic_ids = []
        for topic in ("One", "Two"):
            row = self.client.post(self.agenda, {"meeting": meeting_id, "title": topic, "owner_id": str(self.attendee.pk), "planned_minutes": 15}, format="json")
            self.assertEqual(row.status_code, 201, row.data)
            topic_ids.append(row.data["id"])
        ordered = self.client.post(url+"reorder-agenda/", {"agenda_ids": topic_ids[::-1]}, format="json")
        self.assertEqual(ordered.status_code, 200, ordered.data)
        self.assertEqual([item["id"] for item in ordered.data["agenda_items"]], topic_ids[::-1])
        self.assertEqual(self.client.post(url+"reorder-agenda/", {"agenda_ids": topic_ids[:1]}, format="json").status_code, 400)
        decision=self.client.post(self.decisions, {"meeting":meeting_id,"agenda_item":topic_ids[0],"text":"Ship next week","owner_id":str(self.attendee.pk),"decided_on":"2026-12-07"},format="json")
        self.assertEqual(decision.status_code, 201, decision.data)
        self.assertEqual(decision.data["owner_name"], "Attendee")

    def test_individual_and_bulk_task_creation_are_idempotent(self):
        meeting_id = self.create().data["id"]
        ids=[]
        for title in ("Follow up", "Prepare report"):
            result = self.client.post(self.actions, {"meeting":meeting_id,"title":title,"priority":"HIGH","assignee_ids":[str(self.attendee.pk)]},format="json")
            self.assertEqual(result.status_code, 201, result.data)
            ids.append(result.data["id"])
        url=self.actions+ids[0]+"/create-task/"
        first=self.client.post(url, {}, format="json")
        self.assertEqual(first.status_code, 201, first.data)
        repeat=self.client.post(url, {}, format="json")
        self.assertEqual(repeat.status_code, 200, repeat.data)
        self.assertEqual(first.data["task"]["id"],repeat.data["task"]["id"])
        batch=self.meetings+meeting_id+"/create-all-tasks/"
        self.assertEqual(self.client.post(batch,{},format="json").data,{"created":1})
        self.assertEqual(self.client.post(batch,{},format="json").data,{"created":0})
        self.assertEqual(HomeTask.objects.filter(workspace=self.workspace).count(),2)
        self.assertTrue(all(row["linked_task"] for row in self.client.get(self.meetings+meeting_id+"/").data["action_items"]))
