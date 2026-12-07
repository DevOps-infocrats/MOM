from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, time, timedelta, timezone as utc
from threading import Barrier
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.contrib.auth import get_user_model
from django.db import connections, connection
from django.test import SimpleTestCase, override_settings
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient, APITestCase, APITransactionTestCase

from apps.home.models import HomeMeeting, HomeTask
from apps.workspaces.models import WorkspaceMembership, WorkspaceTimeOff
from .models import PlannerBlock
from .services import local_instant, minutes, open_intervals


def make_workspace():
    User = get_user_model()
    owner = User.objects.create_user("planner-owner@example.test", full_name="Planner Owner")
    member = User.objects.create_user("planner-member@example.test", full_name="Planner Member")
    workspace = owner.owned_workspaces.get()
    workspace.work_days = list(range(7))
    workspace.time_zone = "Asia/Kolkata"
    workspace.save(update_fields=["work_days", "time_zone"])
    membership = WorkspaceMembership.objects.create(workspace=workspace, user=member)
    day = timezone.now().astimezone(ZoneInfo(workspace.time_zone)).date() + timedelta(days=1)
    return owner, member, workspace, membership, day


class PlannerWindowTests(SimpleTestCase):
    def test_half_open_union(self):
        start = datetime(2026, 5, 18, 9, tzinfo=utc.utc)
        slot = lambda minute: start+timedelta(minutes=minute)
        free = open_intervals(slot(0), slot(120), [(slot(-10),slot(20)),(slot(10),slot(40)),(slot(40),slot(60)),(slot(110),slot(130))])
        self.assertEqual(free,[(slot(60),slot(110))])
        self.assertEqual(minutes(free),50)

    def test_dst_gap_and_fold(self):
        zone=ZoneInfo("America/New_York")
        with self.assertRaises(ValidationError):
            local_instant(datetime(2026,3,8,2,30),zone)
        with self.assertRaises(ValidationError):
            local_instant(datetime(2026,11,1,1,30),zone)
        self.assertEqual(local_instant(datetime(2026,11,1,1,30),zone,-300).hour,6)


@override_settings(PLANNER_ENABLED=True)
class PlannerApiTests(APITestCase):
    def setUp(self):
        self.owner,self.member,self.workspace,self.membership,self.day = make_workspace()
        self.headers = {"HTTP_X_WORKSPACE_ID":str(self.workspace.id)}
        self.client.force_authenticate(self.member)
        self.task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Assigned report",
                                            due_at=self.at("16:00")+timedelta(days=1), planned_start_at=self.at("13:00"),
                                            planned_duration_minutes=180, time_estimate_minutes=120)
        self.task.assignees.add(self.member)

    def at(self, clock):
        return datetime.combine(self.day,time.fromisoformat(clock),tzinfo=ZoneInfo(self.workspace.time_zone))

    def data(self, clock="09:00", **kwargs):
        return dict(local_start=f"{self.day}T{clock}",duration_minutes=30,client_request_id=str(uuid4()),**kwargs)

    def post(self, data):
        return self.client.post("/api/v1/planner/blocks/",data,format="json",**self.headers)

    def agenda(self):
        return self.client.get(f"/api/v1/planner/agenda/?from={self.day}&days=1",**self.headers).data["days"][0]

    def test_create_move_cancel_idempotency_and_unchanged_project_task(self):
        original = (self.task.due_at,self.task.planned_start_at,self.task.planned_duration_minutes,self.task.status)
        data = self.data(task_id=str(self.task.id))
        saved = self.post(data)
        self.assertEqual(saved.status_code,201,saved.data)
        self.assertEqual(self.post(data).data["id"],saved.data["id"])
        changed_payload = {**data,"duration_minutes":45}
        self.assertEqual(self.post(changed_payload).data["code"],"REQUEST_REUSED")
        adjacent = self.post(self.data("09:30",task_id=str(self.task.id)))
        self.assertEqual(adjacent.status_code,201,adjacent.data)
        self.assertEqual(self.agenda()["planned_minutes"],60)
        path=f"/api/v1/planner/blocks/{saved.data['id']}/"
        moved=self.client.patch(path,{"version":1,"local_start":f"{self.day}T11:00","duration_minutes":45},format="json",**self.headers)
        self.assertEqual(moved.status_code,200,moved.data)
        self.assertEqual(moved.data["version"],2)
        self.assertEqual(self.client.patch(path,{"version":1},format="json",**self.headers).data["code"],"STALE_VERSION")
        cancelled=self.client.post(path+"cancel/",{"version":2},format="json",**self.headers)
        self.assertTrue(cancelled.data["cancelled"])
        repeated=self.client.post(path+"cancel/",{"version":2},format="json",**self.headers)
        self.assertEqual(repeated.data["version"],3)
        self.assertEqual(self.agenda()["planned_minutes"],30)
        self.task.refresh_from_db()
        self.assertEqual((self.task.due_at,self.task.planned_start_at,self.task.planned_duration_minutes,self.task.status),original)

    def test_busy_meetings_and_overlap_do_not_double_count(self):
        HomeMeeting.objects.create(workspace=self.workspace,owner=self.owner,title="Invited meeting",starts_at=self.at("10:00"),ends_at=self.at("11:00"),participants=[self.member.email.upper()])
        HomeMeeting.objects.create(workspace=self.workspace,owner=self.member,title="My meeting",starts_at=self.at("10:30"),ends_at=self.at("11:30"))
        HomeMeeting.objects.create(workspace=self.workspace,owner=self.owner,title="Unrelated",starts_at=self.at("12:00"),ends_at=self.at("13:00"))
        self.assertEqual(self.post(self.data("10:30",label="Focus")).data["code"],"MEETING_CONFLICT")
        self.assertEqual(self.post(self.data("11:30",label="Private focus")).status_code,201)
        self.assertEqual(self.post(self.data("11:45",label="Overlap")).data["code"],"BLOCK_CONFLICT")
        day=self.agenda()
        self.assertEqual(day["free_minutes"],360)
        self.assertEqual({row["title"] for row in day["meetings"]},{"My meeting","Invited meeting"})

    def test_time_off_removes_work_capacity(self):
        WorkspaceTimeOff.objects.create(workspace=self.workspace,membership=self.membership,start_date=self.day,end_date=self.day,kind="PERSONAL")
        self.assertEqual(self.agenda()["capacity_minutes"],0)
        self.assertEqual(self.post(self.data(label="Focus")).data["code"],"OUTSIDE_AVAILABILITY")

    def test_blocked_and_unassigned_tasks_are_never_scheduled(self):
        hidden=HomeTask.objects.create(workspace=self.workspace,owner=self.owner,title="Not assigned")
        self.assertEqual(self.post(self.data(task_id=str(hidden.id))).status_code,404)
        self.task.status="BLOCKED"
        self.task.save(update_fields=["status"])
        self.assertEqual(self.post(self.data(task_id=str(self.task.id))).data["code"],"TASK_NOT_READY")
        rows=self.client.get("/api/v1/planner/queue/",**self.headers).data["tasks"]
        self.assertEqual(len(rows),1)
        self.assertEqual(rows[0]["readiness"],"BLOCKED")

    def test_pins_persist_and_unavailable_block_hides_task_title(self):
        path=f"/api/v1/planner/priorities/{self.task.id}/"
        self.assertEqual(self.client.put(path,{},format="json",**self.headers).status_code,204)
        self.assertTrue(self.client.get("/api/v1/planner/queue/",**self.headers).data["tasks"][0]["pinned"])
        saved=self.post(self.data(task_id=str(self.task.id)))
        self.task.assignees.remove(self.member)
        shown=self.agenda()["blocks"][0]
        self.assertEqual(shown["title"],"Unavailable task")
        self.assertIsNone(shown["task_id"])
        self.assertEqual(self.client.post(f"/api/v1/planner/blocks/{saved.data['id']}/cancel/",{"version":1},format="json",**self.headers).status_code,200)
        self.assertEqual(self.client.delete(path,**self.headers).status_code,204)

    def test_privacy_and_workspace_scope(self):
        saved=self.post(self.data(label="Private notes"))
        self.assertEqual(saved.status_code,201)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.agenda()["blocks"],[])
        self.assertEqual(self.client.post(f"/api/v1/planner/blocks/{saved.data['id']}/cancel/",{"version":1},format="json",**self.headers).status_code,404)
        self.client.force_authenticate(self.member)
        self.membership.state=WorkspaceMembership.State.SUSPENDED
        self.membership.save(update_fields=["state"])
        self.assertEqual(self.client.get("/api/v1/planner/agenda/",**self.headers).status_code,403)
        self.assertEqual(self.client.get("/api/v1/planner/agenda/",HTTP_X_WORKSPACE_ID=str(uuid4())).status_code,403)


@override_settings(PLANNER_ENABLED=True)
class PlannerConcurrencyTests(APITransactionTestCase):
    def test_overlapping_concurrent_writes_only_save_once(self):
        if connection.vendor != "postgresql":
            self.skipTest("Row-locking verification requires PostgreSQL")
        _, member, workspace, _, day = make_workspace()
        ready=Barrier(2)
        def create(_):
            try:
                api=APIClient()
                api.force_authenticate(member)
                ready.wait(timeout=8)
                response=api.post("/api/v1/planner/blocks/",{"label":"Concurrent focus","local_start":f"{day}T11:00","duration_minutes":60,"client_request_id":str(uuid4())},format="json",HTTP_X_WORKSPACE_ID=str(workspace.id))
                return response.status_code
            finally:
                connections.close_all()
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(create,range(2))),[201,409])
        self.assertEqual(PlannerBlock.objects.count(),1)
