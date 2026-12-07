from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.utils import timezone
from rest_framework.test import APITestCase

from apps.workspaces.models import WorkspaceMembership
from .models import HomeMeeting, HomeMeetingActionItem, HomeTask, IntegrationConnection
from .teams_agenda import capture_cues, extract_from_graph

TRANSCRIPT = """WEBVTT

00:00:01.000 --> 00:00:03.000
<v Fictional Speaker>We should all note items.</v>

00:00:04.000 --> 00:00:08.000
<v Fictional Speaker>Note it: Review the launch checklist.</v>

00:00:09.000 --> 00:00:14.000
One more thing. Please note it — Verify the handoff dates.

00:00:15.000 --> 00:00:16.000
Note it.
"""


class TeamsAgendaTests(APITestCase):
    def setUp(self):
        user=get_user_model()
        self.organizer=user.objects.create_user(email="organizer-teams@example.test")
        self.other=user.objects.create_user(email="another-teams@example.test")
        self.workspace=self.organizer.owned_workspaces.get()
        WorkspaceMembership.objects.create(workspace=self.workspace,user=self.other,role=WorkspaceMembership.Role.MEMBER)
        self.client.force_authenticate(self.organizer)
        self.client.defaults["HTTP_X_WORKSPACE_ID"]=str(self.workspace.pk)
        self.connection=IntegrationConnection.objects.create(workspace=self.workspace,user=self.organizer,
            provider="microsoft",status=IntegrationConnection.Status.ACTIVE,scopes=["OnlineMeetings.Read","OnlineMeetingTranscript.Read.All"])
        self.meeting=HomeMeeting.objects.create(workspace=self.workspace,owner=self.organizer,title="QA Teams",
            starts_at=timezone.now()-timedelta(hours=2),ends_at=timezone.now()-timedelta(hours=1),
            sharing=HomeMeeting.Sharing.ATTENDEES,teams_event_id="fixture",
            teams_join_url="https://teams.microsoft.com/l/meetup-join/fixture")
        self.url=f"/api/v1/home/meetings/{self.meeting.pk}/import-teams-agenda/"

    def test_parser_and_graph_contract(self):
        with patch("apps.home.teams_agenda._access_token",return_value="fixture-token"), patch("apps.home.teams_agenda.request_json",side_effect=[{"value":[{"id":"meeting/identity"}]},{"value":[{"id":"transcript/identity"}]}]) as graph, patch("apps.home.teams_agenda.graph_content",return_value=TRANSCRIPT) as raw:
            ready, points=extract_from_graph(self.connection,self.meeting.teams_join_url)
            self.assertTrue(ready)
            self.assertEqual([(stamp,note) for _,stamp,note in points],[
                ("00:00:04.000","Review the launch checklist."),("00:00:09.000","Verify the handoff dates.")])
            self.assertIn("/v1.0/me/onlineMeetings?",graph.call_args_list[0].args[1])
            raw.assert_called_once_with("fixture-token","/me/onlineMeetings/meeting%2Fidentity/transcripts/transcript%2Fidentity/content")

    def test_import_only_organizer_private_and_idempotent(self):
        with patch("apps.home.teams_agenda.extract_from_graph", return_value=(True,list(capture_cues(TRANSCRIPT,"fixture")))) as fetch:
            first=self.client.post(self.url,{},format="json")
            self.assertEqual(first.status_code,200,first.data)
            self.assertEqual(first.data,{"ready":True,"matched":2,"added":2})
            self.assertEqual(self.client.post(self.url,{},format="json").data["added"],0)
            self.assertEqual(self.meeting.agenda_items.count(),2)
            self.assertFalse(HomeTask.objects.exists())
            self.assertEqual(self.client.patch(f"/api/v1/home/meetings/{self.meeting.pk}/",{"sharing":"WORKSPACE"},format="json").status_code,400)
            self.client.force_authenticate(self.other)
            self.assertEqual(self.client.post(self.url,{},format="json").status_code,404)
            self.assertEqual(fetch.call_count,2)

    def test_automatic_capture_only_for_opted_in_meetings(self):
        with patch("apps.home.teams_agenda.extract_from_graph",return_value=(True,list(capture_cues(TRANSCRIPT,"fixture")))) as graph:
            call_command("sync_teams_agenda")
            graph.assert_not_called()
            self.meeting.capture_teams_notes=True
            self.meeting.save(update_fields=("capture_teams_notes",))
            call_command("sync_teams_agenda")
            call_command("sync_teams_agenda")
            graph.assert_called_once()
            self.assertEqual(self.meeting.agenda_items.count(),2)

    def test_nested_subtask_conversion(self):
        parent=HomeTask.objects.create(workspace=self.workspace,owner=self.organizer,title="Parent")
        child=HomeTask.objects.create(workspace=self.workspace,owner=self.organizer,title="Existing subtask",parent=parent)
        item=HomeMeetingActionItem.objects.create(meeting=self.meeting,title="Capture follow-up")
        url=f"/api/v1/home/meeting-action-items/{item.id}/create-task/"
        wrong_workspace=self.other.owned_workspaces.get()
        outside=HomeTask.objects.create(workspace=wrong_workspace,owner=self.other,title="Outside")
        self.assertEqual(self.client.post(url,{"parent_task_id":str(outside.pk)},format="json").status_code,404)
        saved=self.client.post(url,{"parent_task_id":str(child.pk)},format="json")
        self.assertEqual(saved.status_code,201,saved.data)
        self.assertEqual(HomeTask.objects.get(pk=saved.data["task"]["id"]).parent_id,child.pk)
        self.assertEqual(self.client.post(url,{"parent_task_id":str(child.pk)},format="json").status_code,200)
        self.assertEqual(self.client.post(url,{"parent_task_id":str(parent.pk)},format="json").status_code,400)

    def test_teams_calendar_scheduling_uses_structured_attendee_roles(self):
        start=timezone.now()+timedelta(days=1)
        data={"title":"A fixture meeting","starts_at":start.isoformat(),"ends_at":(start+timedelta(minutes=30)).isoformat(),
              "capture_teams_notes":True,"sharing":"ATTENDEES","attendees":[{"email":"test@example.test","role":"OPTIONAL"}],
              "idempotency_key":"ab563b4a-a285-4c3e-a586-5505a68f7024"}
        event={"id":"fixture-new","onlineMeeting":{"joinUrl":"https://teams.microsoft.com/l/meetup-join/new"}}
        with patch("apps.home.microsoft_teams._graph_request",return_value=event) as provider:
            url="/api/v1/home/teams/schedule/"
            first=self.client.post(url,data,format="json")
            self.assertEqual(first.status_code,201,first.data)
            self.assertIs(first.data["capture_teams_notes"],True)
            self.assertEqual(provider.call_args.kwargs["payload"]["attendees"][0]["type"],"optional")
            again=self.client.post(url,data,format="json")
            self.assertEqual(again.status_code,201,again.data)
            self.assertEqual(first.data["id"],again.data["id"])
