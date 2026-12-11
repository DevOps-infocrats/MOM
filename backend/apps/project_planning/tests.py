from uuid import uuid4

from django.contrib.auth import get_user_model
from django.test import override_settings
from rest_framework.test import APITestCase

from apps.hierarchy.models import Space
from apps.home.models import HomeTask
from apps.workspaces.models import WorkspaceMembership
from .models import Project, ProjectList

ROOT="/api/v1/project-planning/projects/"


@override_settings(PROJECT_PLANNING_ENABLED=True)
class ProjectPlannerTests(APITestCase):
    def setUp(self):
        User=get_user_model()
        self.owner,self.member,self.viewer,self.outsider,self.other=[User.objects.create_user(
            f"project-{role}@example.test",full_name=role.title(),password="Secure-Test-3974!") for role in ("owner","member","viewer","outsider","other")]
        self.workspace=self.owner.owned_workspaces.get()
        self.other_workspace=self.other.owned_workspaces.get()
        self.member_link,self.viewer_link,_=[WorkspaceMembership.objects.create(workspace=self.workspace,user=user) for user in (self.member,self.viewer,self.outsider)]
        self.space=Space.objects.create(workspace=self.workspace,name="Delivery")
        self.client.force_authenticate(self.owner)

    def call(self,method,path,data=None,etag=None,key=None,workspace=None):
        headers={"HTTP_X_WORKSPACE_ID":str((workspace or self.workspace).id)}
        if etag:headers["HTTP_IF_MATCH"]=etag
        if method=="post":headers["HTTP_IDEMPOTENCY_KEY"]=str(key or uuid4())
        kwargs={"data":data,"format":"json"} if data is not None else {}
        return getattr(self.client,method)(path,**kwargs,**headers)

    def create(self,name="Portal rollout"):
        res=self.call("post",ROOT,{"space_id":str(self.space.pk),"name":name})
        self.assertEqual(res.status_code,201,getattr(res,"data",None))
        return res

    def get_path(self,res):
        return ROOT+str(res.data["id"])+"/"

    def lists(self,path):
        return self.call("get",path+"options/").data["lists"]

    def task(self,path,title="First task",**fields):
        result=self.call("post",path+"tasks/",{"home_list_id":str(self.lists(path)[0]["id"]),"title":title,**fields})
        self.assertEqual(result.status_code,201,getattr(result,"data",None))
        return result

    def grant(self,path,member,role):
        version=self.call("get",path)["ETag"]
        result=self.call("put",path+f"grants/{member.pk}/",{"role":role},etag=version)
        self.assertEqual(result.status_code,200,getattr(result,"data",None))
        return result

    def test_compose_task_uses_selected_project_and_preserves_task_fields(self):
        path=self.get_path(self.create())
        home=str(self.lists(path)[0]["id"])
        other_path=self.get_path(self.create("Other project"))
        self.assertTrue(self.lists(path)[0]["can_create_task"])
        payload={"work_list":home,"title":"Composed task","checkpoint_titles":["Verify release"],
                 "checklist":[{"text":"Run tests","done":False}],"tags":["release"]}
        res=self.call("post",path+"tasks/compose/",payload)
        self.assertEqual(res.status_code,201,res.data)
        task=HomeTask.objects.get(pk=res.data["id"])
        self.assertEqual(str(task.work_list_id),home)
        self.assertEqual(list(task.work_items.values_list("title", flat=True)), ["Verify release"])
        self.assertEqual(task.tags,["release"])
        self.assertEqual(self.call("post",other_path+"tasks/compose/",payload).status_code,404)
        self.assertEqual(str(self.call("get",path+"tasks/").data["results"][0]["id"]),res.data["id"])
        self.grant(path,self.viewer_link,"VIEWER")
        self.client.force_authenticate(self.viewer)
        self.assertFalse(self.lists(path)[0]["can_create_task"])
        self.assertEqual(self.call("post",path+"tasks/compose/",payload).status_code,403)
        self.assertEqual(HomeTask.objects.filter(title="Composed task").count(),1)

    def test_linked_task_stays_in_destination_and_uses_both_permission_boundaries(self):
        path = self.get_path(self.create())
        compose = path + f"tasks/compose/?destination_workspace={self.other_workspace.pk}"
        self.assertEqual(self.call("post", compose, {"title": "No destination membership"}).status_code, 403)
        WorkspaceMembership.objects.create(workspace=self.other_workspace, user=self.owner, role="ADMIN")
        self.assertEqual(self.call("post", compose, {
            "title": "Invalid cross-workspace list", "work_list": str(self.lists(path)[0]["id"]),
        }).status_code, 400)
        created = self.call("post", compose, {"title": "Destination only", "tags": ["linked"], "status": "TODO", "team_id": None, "assignee_ids": [], "assignee_allocations": [], "reviewer_ids": [], "review_policy": "NONE", "parent": None})
        self.assertEqual(created.status_code, 201, created.data)
        task = HomeTask.objects.get(pk=created.data["id"])
        self.assertEqual(task.workspace_id, self.other_workspace.pk)
        self.assertIsNone(task.work_list_id)
        self.assertEqual(task.tags, ["linked"])
        self.assertFalse(self.call("get", path+"tasks/").data["results"])
        links = path + "tasks/references/"
        linked = self.call("get", links)
        self.assertEqual(linked.status_code, 200, linked.data)
        self.assertEqual(linked.data["results"][0]["id"], task.pk)
        overview = "/api/v1/project-planning/overview/references/"
        row, = self.call("get", overview).data["results"]
        self.assertEqual((row["id"],row["workspace_id"],row["relationship"],row["can_update"]),
                         (str(task.pk),str(self.other_workspace.pk),"PROJECT_LINK",False))
        self.grant(path,self.viewer_link,"VIEWER")
        self.client.force_authenticate(self.viewer)
        self.assertEqual(self.call("get", links).data["results"], [])
        self.assertEqual(self.call("post", compose, {"title": "Viewer cannot create"}).status_code, 403)
        WorkspaceMembership.objects.create(workspace=self.other_workspace, user=self.viewer)
        self.assertEqual(self.call("get", links).data["results"], [])
        task.assignees.add(self.viewer)
        self.assertEqual(self.call("get", links).data["results"][0]["id"], task.pk)
        task.assignees.remove(self.viewer)
        self.assertEqual(self.call("get", links).data["results"], [])
        self.assertEqual(self.call("get", overview).data["results"], [])

    def test_explicit_share_reveals_only_one_reference_and_is_revocable(self):
        src = self.get_path(self.create("Shared project"))
        self.grant(src,self.viewer_link,"VIEWER")
        self.grant(src,self.member_link,"MEMBER")
        WorkspaceMembership.objects.create(workspace=self.other_workspace,user=self.owner,role="ADMIN")
        compose=src+f"tasks/compose/?destination_workspace={self.other_workspace.pk}"
        task=self.call("post",compose,{"title":"Specifically shared task","description":"Only the linked task is visible."})
        secret=self.call("post",compose,{"title":"Another linked task"})
        self.assertEqual(task.status_code,201,task.data)
        self.assertEqual(secret.status_code,201,secret.data)
        root=src+"tasks/references/"
        detail=root+f"{task.data['id']}/"
        sharing=detail+"sharing/"
        self.client.force_authenticate(self.viewer)
        self.assertEqual(self.call("get",root).data["results"],[])
        self.assertEqual(self.call("get",detail).status_code,404)
        self.assertEqual(self.call("get",sharing).status_code,403)
        self.client.force_authenticate(self.owner)
        granted=self.call("put",sharing,{"recipients":[str(self.viewer_link.pk)]})
        self.assertEqual(granted.status_code,200,granted.data)
        self.client.force_authenticate(self.viewer)
        row,=self.call("get",root).data["results"]
        self.assertTrue(row["shared_read_only"])
        self.assertEqual(str(row["id"]),str(task.data["id"]))
        view=self.call("get",detail)
        self.assertEqual(view.status_code,200,view.data)
        self.assertEqual(view.data["description"],"Only the linked task is visible.")
        self.assertEqual(self.call("get",root+f"{secret.data['id']}/").status_code,404)
        self.assertEqual(self.call("get",f"/api/v1/home/tasks/{task.data['id']}/",workspace=self.other_workspace).status_code,403)
        overview,=self.call("get","/api/v1/project-planning/overview/references/").data["results"]
        self.assertTrue(overview["shared_read_only"])
        self.assertFalse(overview["can_update"])
        self.client.force_authenticate(self.member)
        self.assertEqual(self.call("get",detail).status_code,404)
        self.client.force_authenticate(self.owner)
        revoked=self.call("put",sharing,{"recipients":[]})
        self.assertEqual(revoked.status_code,200,revoked.data)
        self.client.force_authenticate(self.viewer)
        self.assertEqual(self.call("get",detail).status_code,404)
    def test_multiple_projects_same_space_create_retry_and_isolated_tasks(self):
        key=uuid4()
        payload={"space_id":str(self.space.pk),"name":"One"}
        first=self.call("post",ROOT,payload,key=key)
        self.assertEqual(first.status_code,201,first.data)
        repeated=self.call("post",ROOT,payload,key=key)
        self.assertEqual(repeated.data["id"],first.data["id"])
        changed=self.call("post",ROOT,{**payload,"name":"Changed"},key=key)
        self.assertEqual(changed.status_code,409)
        second=self.create("Two")
        self.assertEqual(Project.objects.filter(space=self.space).count(),2)
        self.assertEqual(ProjectList.objects.filter(project__space=self.space).count(),2)
        hierarchy = self.call("get", "/api/v1/hierarchy/lists/")
        self.assertEqual(hierarchy.status_code, 200, hierarchy.data)
        project_list_ids = set(ProjectList.objects.filter(project__space=self.space).values_list("work_list_id", flat=True))
        self.assertEqual({row["id"] for row in hierarchy.data if row["is_project_list"]},
                         {str(pk) for pk in project_list_ids})
        first_path=self.get_path(first)
        second_path=self.get_path(second)
        t=self.task(first_path)
        self.assertEqual(HomeTask.objects.get(pk=t.data["id"]).title,"First task")
        self.assertEqual(self.call("get",second_path+"tasks/"+str(t.data["id"])+"/").status_code,404)
        self.assertEqual(self.call("get",second_path+"tasks/").data["results"],[])

    def test_viewer_member_outsider_and_legacy_guards(self):
        path=self.get_path(self.create())
        self.grant(path,self.member_link,"MEMBER");self.grant(path,self.viewer_link,"VIEWER")
        t=self.task(path,assignee_user_ids=[str(self.member.id)],deadline_at="2026-12-18T11:30:00Z")
        task_id=t.data["id"]
        task_path=path+f"tasks/{task_id}/"
        self.client.force_authenticate(self.viewer)
        self.assertEqual(self.call("get",task_path).status_code,404)
        self.assertEqual(self.call("get",path+"tasks/").data["results"],[])
        self.assertEqual(self.call("get",f"/api/v1/home/tasks/{task_id}/").status_code,404)
        self.client.force_authenticate(self.member)
        view=self.call("get",task_path)
        self.assertEqual(view.status_code,200,view.data)
        self.assertTrue(view.data["can_update_status"])
        self.assertEqual(self.call("patch",f"/api/v1/home/tasks/{task_id}/",{"title":"Cross edit"}).status_code,403)
        self.assertEqual(self.call("patch",task_path,{"title":"Not allowed"},etag=view["ETag"]).status_code,403)
        updated=self.call("patch",task_path,{"status":"IN_PROGRESS"},etag=view["ETag"])
        self.assertEqual(updated.status_code,200,updated.data)
        self.assertEqual(updated.data["status"],"IN_PROGRESS")
        self.assertEqual(len(self.call("get",path+"tasks/?status=IN_PROGRESS").data["results"]),1)
        self.client.force_authenticate(self.outsider)
        self.assertEqual(self.call("get",path).status_code,404)
        self.assertEqual(self.call("get",f"/api/v1/home/tasks/{task_id}/").status_code,404)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.call("get",path,workspace=self.other_workspace).status_code,404)
        self.assertEqual(self.call("get",path).status_code,403)

    def test_assigned_subtask_is_visible_without_its_unassigned_parent(self):
        path=self.get_path(self.create())
        self.grant(path,self.member_link,"MEMBER")
        self.grant(path,self.viewer_link,"MANAGER")
        parent=self.task(path,"Hidden parent")
        child=self.task(path,"Assigned child",parent_task_id=str(parent.data["id"]),
                        assignee_user_ids=[str(self.member.pk)])
        self.client.force_authenticate(self.member)
        tasks=self.call("get",path+"tasks/").data["results"]
        self.assertEqual([row["id"] for row in tasks],[child.data["id"]])
        self.assertIsNone(tasks[0]["parent_task_id"])
        home=child.data["home_list_id"]
        wbs=self.call("get",path+f"wbs/?parent_kind=LIST&parent_id={home}").data["results"]
        self.assertEqual([(row["id"],row["parent_id"]) for row in wbs],[(child.data["id"],home)])
        self.client.force_authenticate(self.viewer)
        self.assertEqual(len(self.call("get",path+"tasks/").data["results"]),2)

    def test_wbs_phase_list_subtask_and_cycle(self):
        path=self.get_path(self.create())
        wbs=self.call("get",path+"wbs/")
        phase=self.call("post",path+"wbs/nodes/",{"kind":"PHASE","title":"Discovery"},etag=wbs["ETag"])
        self.assertEqual(phase.status_code,201,phase.data)
        child_list=self.call("post",path+"wbs/nodes/",{"kind":"LIST","title":"Findings","parent_id":str(phase.data["id"])},etag=phase["ETag"])
        self.assertEqual(child_list.status_code,201,child_list.data)
        parent=self.task(path,home_list_id=str(child_list.data["id"]))
        child=self.task(path,"Subtask",home_list_id=str(child_list.data["id"]),parent_task_id=str(parent.data["id"]))
        current=self.call("get",path+"wbs/")
        move=self.call("post",path+"wbs/move/",{"kind":"TASK","node_id":str(parent.data["id"]),"new_parent_id":str(child.data["id"])},etag=current["ETag"])
        self.assertEqual(move.status_code,400,move.data)
        page=self.call("get",path+f"wbs/?parent_kind=TASK&parent_id={parent.data['id']}")
        self.assertEqual([item["title"] for item in page.data["results"]],["Subtask"])
        move=self.call("post",path+"wbs/move/",{"kind":"TASK","node_id":str(child.data["id"]),"new_parent_id":str(child_list.data["id"])},etag=current["ETag"])
        self.assertEqual(move.status_code,200,move.data)
        self.assertIsNone(HomeTask.objects.get(pk=child.data["id"]).parent_id)

    def test_stale_edits_archive_restore_and_no_task_mutation(self):
        project=self.create()
        path=self.get_path(project)
        changed=self.call("patch",path,{"name":"Renamed", "target_end_date":"2026-12-18"},etag=project["ETag"])
        self.assertEqual(changed.status_code,200,changed.data)
        self.assertEqual(self.call("patch",path,{"name":"Stale edit"},etag=project["ETag"]).status_code,412)
        task=self.task(path)
        cur=self.call("get",path)
        archived=self.call("post",path+"archive/",{},etag=cur["ETag"])
        self.assertEqual(archived.status_code,200,archived.data)
        self.assertEqual(self.call("get",ROOT).data["results"],[])
        self.assertEqual(self.call("get",path+"tasks/").data["results"],[])
        self.assertEqual(self.call("get",f"/api/v1/home/tasks/{task.data['id']}/").status_code,404)
        self.assertIsNone(HomeTask.objects.get(pk=task.data["id"]).archived_at)
        restored=self.call("post",path+"restore/",{},etag=archived["ETag"])
        self.assertEqual(restored.status_code,200,restored.data)
        self.assertEqual(len(self.call("get",path+"tasks/").data["results"]),1)

    def test_same_space_isolation_bad_grant_and_cursor(self):
        path=self.get_path(self.create("Alpha"))
        self.create("Beta")
        self.grant(path,self.member_link,"MEMBER")
        foreign=WorkspaceMembership.objects.get(workspace=self.other_workspace,user=self.other)
        cur=self.call("get",path)
        self.assertEqual(self.call("put",path+f"grants/{foreign.pk}/",{"role":"VIEWER"},etag=cur["ETag"]).status_code,404)
        first=self.call("get",ROOT+"?limit=1")
        token=first.data["next_cursor"]
        self.assertTrue(token)
        self.assertEqual(self.call("get",ROOT+"?limit=1&cursor="+token).data["results"][0]["name"],"Beta")
        self.assertEqual(self.call("get",ROOT+"?limit=2&cursor="+token).status_code,400)
        self.client.force_authenticate(self.member)
        self.assertEqual([r["name"] for r in self.call("get",ROOT).data["results"]],["Alpha"])
        self.assertEqual(self.call("get",ROOT+"?limit=1&cursor="+token).status_code,400)

    def test_owner_transfer_and_cross_project_parent_refusal(self):
        path=self.get_path(self.create())
        self.grant(path,self.member_link,"MEMBER")
        second=self.get_path(self.create("Two"))
        other=self.task(second)
        rejected=self.call("post",path+"tasks/",{"home_list_id":str(self.lists(path)[0]["id"]),"title":"Invalid link","parent_task_id":str(other.data["id"])})
        self.assertEqual(rejected.status_code,404)
        result=self.call("post",path+"transfer-owner/",{"new_owner_membership_id":str(self.member_link.id)},etag=self.call("get",path)["ETag"])
        self.assertEqual(result.status_code,200,result.data)
        self.client.force_authenticate(self.member)
        self.assertEqual(self.call("get",path).data["effective_role"],"MANAGER")
