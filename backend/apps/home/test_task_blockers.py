from datetime import datetime, time
from unittest.mock import patch
from zoneinfo import ZoneInfo

from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from apps.workspaces.models import WorkspaceMembership, WorkspaceRole
from .models import HomeInboxItem, HomeTask


class TaskBlockerTests(APITestCase):
    def setUp(self):
        user = get_user_model()
        self.owner = user.objects.create_user("blocker-owner@example.test", full_name="Scheduler")
        self.dev = user.objects.create_user("blocker-dev@example.test", full_name="Assigned developer")
        self.other = user.objects.create_user("blocker-other@example.test", full_name="Unassigned")
        self.workspace = self.owner.owned_workspaces.get()
        self.workspace.time_zone = "Asia/Kolkata"
        self.workspace.work_days = [0, 1, 2, 3, 4]
        self.workspace.workday_start = time(9)
        self.workspace.workday_end = time(17)
        self.workspace.holidays = ["2026-12-14"]
        self.workspace.save()
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.dev,
            custom_role=self.workspace.roles.get(preset=WorkspaceRole.Preset.DEVELOPER))
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other)
        self.client.defaults["HTTP_X_WORKSPACE_ID"] = str(self.workspace.pk)
        self.task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner,
            title="Restricted task", due_at=self.stamp(11), dependency_buffer_minutes=35)
        self.task.assignees.add(self.dev)
        self.url = f"/api/v1/home/tasks/{self.task.pk}/blockers/"

    @staticmethod
    def stamp(day, hour=17):
        return datetime(2026, 12, day, hour, tzinfo=ZoneInfo("Asia/Kolkata"))

    def report(self, actor=None, target=None):
        self.client.force_authenticate(actor or self.owner)
        res = self.client.post(self.url, {"description":"Waiting for access","recipient_id":str((target or self.dev).pk)}, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        return str(res.data["id"])

    def do(self, blocker, op, **values):
        return self.client.post(self.url+blocker+"/", {"operation":op,**values}, format="json")

    def due_preview(self, blocker, **values):
        r=self.do(blocker,"preview",**values)
        self.assertEqual(r.status_code,200,r.data)
        return {"expected_due_at":r.json()["due_at"],"expected_proposed_due_at":r.json()["proposed_due_at"],
                **({"expected_request_id":r.data["request_id"]} if r.data["request_id"] else {})}

    def test_report_reply_inbox_and_visibility_removal(self):
        blocker = self.report()
        self.client.force_authenticate(self.owner)
        r = self.client.get(self.url+"?people=1")
        self.assertEqual([str(x["id"]) for x in r.data], [str(self.dev.pk)])
        r = self.client.post(self.url, {"description":"Private","recipient_id":str(self.other.pk)},format="json")
        self.assertEqual(r.status_code,400,r.data)
        dup=self.client.post(self.url,{"description":"Waiting for access","recipient_id":str(self.dev.pk)},format="json")
        self.assertEqual(dup.status_code,200,dup.data)
        self.assertEqual(str(dup.data["id"]),blocker)
        self.client.force_authenticate(self.dev)
        [notice] = self.client.get("/api/v1/home/inbox/?state=PRIMARY").data
        self.assertEqual(notice["blocker_id"],blocker)
        thread = self.client.get(self.url+"?blocker="+blocker)
        self.assertEqual(thread.status_code,200,thread.data)
        self.assertEqual(thread.data["results"][0]["description"],"Waiting for access")
        self.assertFalse(thread.data["results"][0]["can_apply"])
        personal = self.dev.owned_workspaces.get()
        across = self.client.get("/api/v1/home/inbox/?state=PRIMARY", HTTP_X_WORKSPACE_ID=str(personal.pk))
        self.assertEqual(across.status_code, 200, across.data)
        [cross_notice] = across.json()
        self.assertEqual(cross_notice["blocker_id"], blocker)
        self.assertEqual(cross_notice["workspace_id"], str(self.workspace.pk))
        seen = self.client.post(f'/api/v1/home/inbox/{cross_notice["id"]}/read/', {"is_read": True},
                                format="json", HTTP_X_WORKSPACE_ID=str(personal.pk))
        self.assertEqual(seen.status_code, 200, seen.data)
        self.assertTrue(HomeInboxItem.objects.get(pk=cross_notice["id"]).is_read)
        for text in ("Checking the role", "Access is ready"):
            res=self.do(blocker,"reply",body=text)
            self.assertEqual(res.status_code,200,res.data)
        self.assertEqual(HomeInboxItem.objects.filter(user=self.owner,blocker_id=blocker).count(),1)
        self.task.assignees.clear()
        self.assertEqual(self.client.get("/api/v1/home/inbox/?state=PRIMARY").data,[])
        self.assertEqual(self.client.get(self.url).status_code,404)
        self.assertEqual(self.client.get("/api/v1/home/inbox/?state=PRIMARY", HTTP_X_WORKSPACE_ID=str(personal.pk)).data, [])
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(self.url).status_code,404)

    def test_approval_extends_date_skipping_weekend_and_holiday_and_is_not_replayed(self):
        blocker = self.report()
        self.client.force_authenticate(self.dev)
        preview = self.due_preview(blocker,days=2)
        self.assertEqual(datetime.fromisoformat(preview["expected_proposed_due_at"]), self.stamp(16))
        self.assertEqual(self.do(blocker,"apply",days=2,body="Wait for access",**preview).status_code,403)
        result=self.do(blocker,"request",days=2,body="Wait for access",**preview)
        self.assertEqual(result.status_code,200,result.data)
        self.task.refresh_from_db()
        self.assertEqual(self.task.due_at,self.stamp(11))
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.do(blocker,"resolve").status_code,400)
        preview = self.due_preview(blocker)
        result=self.do(blocker,"approve",**preview)
        self.assertEqual(result.status_code,200,result.data)
        self.assertTrue(result.data["schedule_changed"])
        self.assertNotEqual(self.do(blocker,"approve",**preview).status_code,200)
        self.task.refresh_from_db()
        self.assertEqual(self.task.due_at,self.stamp(16))
        self.assertEqual(self.task.schedule_buffer_days,2)
        self.assertEqual(self.task.dependency_buffer_minutes,35)
        self.assertEqual(self.task.schedule_revisions.order_by("-revision").first().cause,"BLOCKER_BUFFER")
        response=self.client.get(f"/api/v1/home/tasks/{self.task.pk}/activity/")
        self.assertTrue(any(event["label"]=="Buffer days added" for event in response.data))
        self.assertEqual(self.do(blocker,"resolve").status_code,200)
        self.assertEqual(self.task.blockers.get(pk=blocker).resolved_at is not None,True)
        self.assertNotEqual(self.task.status,"DONE")

    def test_direct_buffer_requires_fresh_preview_and_keeps_original_plan_when_started(self):
        self.task.scheduled_work_days = 1
        self.task.planned_duration_minutes = 480
        self.task.planned_start_date = self.stamp(11).date()
        self.task.planned_start_at = self.stamp(11,9)
        self.task.planned_due_at = self.stamp(11)
        self.task.status = "ASSIGNED"
        self.task.save()
        blocker=self.report()
        preview=self.due_preview(blocker,days=1)
        self.workspace.holidays=["2026-12-14","2026-12-15"]
        self.workspace.save(update_fields=["holidays"])
        self.assertEqual(self.do(blocker,"apply",days=1,body="Wait",**preview).status_code,409)
        preview=self.due_preview(blocker,days=1)
        r=self.do(blocker,"apply",days=1,body="Wait",**preview)
        self.assertEqual(r.status_code,200,r.data)
        self.assertEqual(self.do(blocker,"apply",days=1,body="Wait",**preview).status_code,409)
        with patch("apps.home.views.timezone.now",return_value=self.stamp(16,9)):
            r=self.client.patch(f"/api/v1/home/tasks/{self.task.pk}/",{"status":"IN_PROGRESS"},format="json")
        self.assertEqual(r.status_code,200,r.data)
        self.task.refresh_from_db()
        self.assertEqual(self.task.due_at,self.stamp(17))
        self.assertEqual(self.task.planned_due_at,self.stamp(11))
        self.assertEqual(self.task.planned_duration_minutes,480)

    def test_undated_task_can_set_new_due_date_with_explicit_starting_date(self):
        self.task.due_at = None
        self.task.save(update_fields=["due_at"])
        blocker = self.report()
        self.assertEqual(self.do(blocker,"preview",days=2).status_code,400)
        preview = self.due_preview(blocker,days=2,base_date="2026-12-11")
        self.assertIsNone(preview["expected_due_at"])
        self.assertEqual(datetime.fromisoformat(preview["expected_proposed_due_at"]),self.stamp(16))
        self.task.refresh_from_db()
        self.assertIsNone(self.task.due_at)
        self.assertEqual(self.do(blocker,"apply",days=2,base_date="2026-12-15",body="Blocked",**preview).status_code,409)
        result = self.do(blocker,"apply",days=2,base_date="2026-12-11",**preview)
        self.assertEqual(result.status_code,200,result.data)
        self.task.refresh_from_db()
        self.assertEqual(self.task.due_at,self.stamp(16))
        self.assertEqual(self.task.schedule_buffer_days,2)

    def test_undated_buffer_request_keeps_selected_start_for_approval(self):
        self.task.due_at = None
        self.task.save(update_fields=["due_at"])
        blocker = self.report()
        self.client.force_authenticate(self.dev)
        preview = self.due_preview(blocker,days=2,base_date="2026-12-11")
        request = self.do(blocker,"request",days=2,base_date="2026-12-11",body="",**preview)
        self.assertEqual(request.status_code,200,request.data)
        self.task.refresh_from_db()
        self.assertIsNone(self.task.due_at)
        self.client.force_authenticate(self.owner)
        review = self.do(blocker,"preview")
        self.assertEqual(review.status_code,200,review.data)
        self.assertEqual(datetime.fromisoformat(review.json()["base_due_at"]),self.stamp(11))
        approved = self.do(blocker,"approve",**self.due_preview(blocker))
        self.assertEqual(approved.status_code,200,approved.data)
        self.task.refresh_from_db()
        self.assertEqual(self.task.due_at,self.stamp(16))

    def test_workspace_directory_filters_picker_without_granting_task_access(self):
        directory = "/api/v1/home/blocker-recipients/"
        dev_member = self.workspace.memberships.get(user=self.dev)
        other_member = self.workspace.memberships.get(user=self.other)
        self.client.force_authenticate(self.dev)
        self.assertEqual(self.client.get(directory).status_code, 403)
        self.assertEqual(self.client.post(directory, {"member_id": str(dev_member.pk)}, format="json").status_code, 403)
        self.client.force_authenticate(self.owner)
        foreign = self.other.owned_workspaces.get().memberships.get(user=self.other)
        self.assertEqual(self.client.post(directory, {"member_id": str(foreign.pk)}, format="json").status_code, 400)
        payload = {"member_id": str(other_member.pk)}
        self.assertEqual(self.client.post(directory, payload, format="json").status_code, 201)
        self.assertEqual(self.client.post(directory, payload, format="json").status_code, 200)
        directory_result = self.client.get(directory)
        self.assertEqual(directory_result.status_code, 200, directory_result.data)
        self.assertEqual([str(row["id"]) for row in directory_result.data["recipients"]], [str(other_member.pk)])
        self.assertEqual(self.client.get(self.url + "?people=1").data, [])
        for target in (self.dev, self.other):
            result = self.client.post(self.url, {"description": "Not permitted", "recipient_id": str(target.pk)}, format="json")
            self.assertEqual(result.status_code, 400, result.data)
        self.assertFalse(self.task.blockers.exists())
        dev_payload = {"member_id": str(dev_member.pk)}
        self.assertEqual(self.client.post(directory, dev_payload, format="json").status_code, 201)
        self.assertEqual([str(row["id"]) for row in self.client.get(self.url + "?people=1").data], [str(self.dev.pk)])
        self.assertEqual(self.client.delete(directory + "?member_id=" + str(dev_member.pk)).status_code, 204)
        self.assertEqual(self.client.delete(directory + "?member_id=" + str(other_member.pk)).status_code, 204)
        self.assertEqual([str(row["id"]) for row in self.client.get(self.url + "?people=1").data], [str(self.dev.pk)])
