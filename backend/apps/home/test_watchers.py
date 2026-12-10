from django.contrib.auth import get_user_model
from rest_framework.test import APIClient, APITestCase

from apps.hierarchy.models import Space, WorkList, TaskListMembership
from apps.workspaces.models import WorkspaceMembership, WorkspaceRole
from .models import HomeTask, HomeTaskWorkItem


class WatcherTests(APITestCase):
    def setUp(self):
        self.owner = get_user_model().objects.create_user(email="watch-owner@example.test")
        self.person = get_user_model().objects.create_user(email="watch-person@example.test")
        self.workspace = self.owner.owned_workspaces.get()
        role = WorkspaceRole.objects.get(workspace=self.workspace, preset="DEVELOPER")
        self.member = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.person, custom_role=role, manager=self.workspace.memberships.get(user=self.owner))
        self.base = f"/api/v1/workspaces/{self.workspace.pk}/"
        self.client.force_authenticate(self.owner)
        self.watcher = APIClient()
        self.watcher.force_authenticate(self.person)
        self.watcher.credentials(HTTP_X_WORKSPACE_ID=str(self.workspace.pk))
        self.space = Space.objects.create(workspace=self.workspace, name="Delivery")
        self.portfolio = WorkList.objects.create(space=self.space, name="Release")
        self.task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Release task", work_list=self.portfolio)
        self.child = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Child", parent=self.task, work_list=self.portfolio)
        self.task.assignees.add(self.owner, self.person)
        self.child.assignees.add(self.person)

    def detail(self, obj):
        return f"{self.base}watching/{obj.pk}/"

    def grant(self, obj, scope="TASK", mode="VIEW"):
        return self.client.post(self.base + "watchers/", {"member_id": self.member.pk, "target_id": obj.pk, "scope": scope, "mode": mode}, format="json")

    def test_direct_grant_manage_and_revoke(self):
        url = self.detail(self.task)
        self.assertEqual(self.watcher.get(url).status_code, 404)
        grant = self.grant(self.task)
        self.assertEqual(grant.status_code, 201, grant.data)
        self.assertEqual(self.grant(self.task).status_code, 400)
        self.assertEqual(self.watcher.get(url).status_code, 200)
        self.assertEqual(self.watcher.get(self.detail(self.child)).status_code, 404)
        self.assertEqual(self.watcher.patch(url, {"title": "Not allowed"}, format="json").status_code, 403)
        self.assertEqual(self.watcher.get(self.base + "watchers/").status_code, 403)
        grant_url = f"{self.base}watchers/{grant.data['id']}/"
        self.assertEqual(self.client.patch(grant_url, {"mode": "MANAGE"}, format="json").status_code, 200)
        self.assertEqual(self.watcher.patch(url, {"assignee_ids": []}, format="json").status_code, 400)
        response = self.watcher.patch(url, {"title": "Updated", "status": "IN_PROGRESS"}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["status"], "IN_PROGRESS")
        item = HomeTaskWorkItem.objects.create(task=self.task, title="Finish", sequence=1, weight_percent=100)
        checkpoint = url + f"checkpoints/{item.pk}/"
        result = self.watcher.patch(checkpoint, {"is_completed": True}, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data["progress_percent"], 100)
        self.assertEqual(self.client.delete(grant_url).status_code, 204)
        self.assertEqual(self.watcher.get(url).status_code, 404)
        self.assertEqual(self.watcher.patch(checkpoint, {"is_completed": False}, format="json").status_code, 404)
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{self.task.pk}/").status_code, 200)

    def test_portfolio_grant_ignores_mirrors_and_respects_privacy(self):
        sibling = WorkList.objects.create(space=self.space, name="Sibling")
        mirrored = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Mirrored", work_list=sibling)
        mirrored.assignees.add(self.person)
        TaskListMembership.objects.create(task=mirrored, list=self.portfolio)
        self.assertEqual(self.grant(self.portfolio, "PORTFOLIO").status_code, 201)
        response = self.watcher.get(self.base + "watching/")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual({str(r["id"]) for r in response.data["results"]}, {str(self.task.pk), str(self.child.pk)})
        self.portfolio.visibility = "PRIVATE"
        self.portfolio.save(update_fields=["visibility"])
        self.assertEqual(self.watcher.get(self.detail(self.task)).status_code, 404)
        self.assertEqual(self.grant(self.task).status_code, 400)

    def test_cross_workspace_and_suspended_are_denied(self):
        foreign = HomeTask.objects.create(workspace=self.person.owned_workspaces.get(), owner=self.person, title="Elsewhere")
        self.assertEqual(self.grant(foreign).status_code, 404)
        self.assertEqual(self.grant(self.task).status_code, 201)
        self.member.state = "SUSPENDED"
        self.member.save(update_fields=["state"])
        self.assertEqual(self.watcher.get(self.detail(self.task)).status_code, 403)

    def test_scoped_onboarding_cannot_use_watcher_routes(self):
        grant = self.grant(self.task)
        self.assertEqual(grant.status_code, 201)
        self.member.access_scope = "PORTFOLIO"
        self.member.access_scope_id = self.portfolio.pk
        self.member.save(update_fields=["access_scope", "access_scope_id"])
        self.assertEqual(self.watcher.get(self.detail(self.task)).status_code, 403)
        self.assertEqual(self.grant(self.child).status_code, 400)

    def test_workspace_scope_is_dynamic_but_never_reaches_private_work(self):
        from apps.hierarchy.models import Folder, ScopeAccessGrant
        private_folder = Folder.objects.create(space=self.space, name="Private folder", visibility="PRIVATE")
        private_list = WorkList.objects.create(space=self.space, folder=private_folder, name="Private list")
        # Even a member who has independent access to the folder does not receive
        # a second, broader watcher permission through the Workspace grant.
        ScopeAccessGrant.objects.create(folder=private_folder, user=self.person, role="VIEWER")
        private = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Private", work_list=private_list)
        private.assignees.add(self.person)
        targets = self.client.get(self.base + "watchers/targets/?scope=WORKSPACE")
        self.assertEqual(targets.status_code, 200, targets.data)
        self.assertEqual([str(row["id"]) for row in targets.data], [str(self.workspace.pk)])
        self.assertEqual(self.grant(self.person.owned_workspaces.get(), "WORKSPACE").status_code, 400)
        grant = self.grant(self.workspace, "WORKSPACE", "MANAGE")
        self.assertEqual(grant.status_code, 201, grant.data)
        self.assertEqual(grant.data["scope"], "WORKSPACE")
        self.assertEqual(self.grant(self.workspace, "WORKSPACE").status_code, 400)
        new = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="New standard task")
        self.assertEqual(self.watcher.get(self.detail(new)).status_code, 404)
        new.assignees.add(self.person)
        self.assertEqual(self.watcher.get(self.detail(new)).status_code, 200)
        self.assertEqual(self.watcher.get(self.detail(self.task)).status_code, 200)
        self.assertEqual(self.watcher.get(self.detail(private)).status_code, 404)
        self.assertEqual(self.watcher.patch(self.detail(private), {"title": "Denied"}, format="json").status_code, 404)
        self.assertEqual(self.watcher.patch(self.detail(new), {"title": "Renamed"}, format="json").status_code, 200)
        self.assertEqual(self.client.delete(f"{self.base}watchers/{grant.data['id']}/").status_code, 204)
        self.assertEqual(self.watcher.get(self.detail(new)).status_code, 404)

    def test_task_creation_previews_and_overrides_portfolio_watchers(self):
        grant = self.grant(self.portfolio, "PORTFOLIO", "MANAGE")
        self.assertEqual(grant.status_code, 201, grant.data)
        options = self.client.get(f"{self.base}watchers/task-options/?portfolio={self.portfolio.pk}")
        self.assertEqual(options.status_code, 200, options.data)
        choice = next(row for row in options.data["options"] if row["member_id"] == self.member.pk)
        self.assertEqual((choice["mode"], choice["sources"]), ("MANAGE", ["Portfolio"]))
        work = "/api/v1/home/tasks/"
        owner_api = self.client
        owner_api.credentials(HTTP_X_WORKSPACE_ID=str(self.workspace.pk))
        for mode, expected in [("VIEW", 200), ("EXCLUDE", 404)]:
            created = owner_api.post(work, dict(title="Task " + mode, work_list=self.portfolio.pk, assignee_ids=[str(self.person.pk)],
                                     watcher_overrides={str(self.member.pk): mode}), format="json")
            self.assertEqual(created.status_code, 201, created.data)
            url = f"{self.base}watching/{created.data['id']}/"
            self.assertEqual(self.watcher.get(url).status_code, expected)
            self.assertEqual(self.watcher.patch(url, {"title": "Disallowed"}, format="json").status_code, 403 if mode == "VIEW" else 404)
        self.assertTrue(self.watcher.get(self.detail(self.task)).data["can_manage"])
        bad = owner_api.post(work, dict(title="Must roll back", work_list=self.portfolio.pk,
                             watcher_overrides={str(WorkspaceMembership.objects.get(user=self.person, workspace=self.person.owned_workspaces.get()).pk): "VIEW"}), format="json")
        self.assertEqual(bad.status_code, 400)
        self.assertFalse(HomeTask.objects.filter(title="Must roll back").exists())

    def test_task_creation_can_add_a_direct_watcher(self):
        self.client.credentials(HTTP_X_WORKSPACE_ID=str(self.workspace.pk))
        created = self.client.post("/api/v1/home/tasks/", {"title": "Direct watcher", "assignee_ids": [str(self.person.pk)],
                                   "watcher_overrides": {str(self.member.pk): "VIEW"}}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        url = f"{self.base}watching/{created.data['id']}/"
        self.assertEqual(self.watcher.get(url).status_code, 200)
        self.assertFalse(self.watcher.get(url).data["can_manage"])
        self.assertEqual(self.watcher.get(self.base + "watchers/task-options/").status_code, 403)

    def test_subtask_options_surface_parent_grant_without_inheriting_it(self):
        self.assertEqual(self.grant(self.task, "TASK", "MANAGE").status_code, 201)
        endpoint = f"{self.base}watchers/task-options/?parent={self.task.pk}"
        options = self.client.get(endpoint)
        self.assertEqual(options.status_code, 200, options.data)
        member = next(row for row in options.data["options"] if row["member_id"] == self.member.pk)
        self.assertEqual((member["parent_mode"], member["mode"]), ("MANAGE", None))
        self.client.credentials(HTTP_X_WORKSPACE_ID=str(self.workspace.pk))
        create = f"/api/v1/home/tasks/{self.task.pk}/subtasks/"
        plain = self.client.post(create, {"title": "No copied grant"}, format="json")
        self.assertEqual(plain.status_code, 201, plain.data)
        self.assertEqual(self.watcher.get(f"{self.base}watching/{plain.data['id']}/").status_code, 404)
        shared = self.client.post(create, {"title": "Explicit subtask watcher", "assignee_ids": [str(self.person.pk)], "watcher_overrides": {str(self.member.pk): "VIEW"}}, format="json")
        self.assertEqual(shared.status_code, 201, shared.data)
        result = self.watcher.get(f"{self.base}watching/{shared.data['id']}/")
        self.assertEqual(result.status_code, 200, result.data)
        self.assertFalse(result.data["can_manage"])
        self.assertTrue(self.watcher.get(self.detail(self.task)).data["can_manage"])
        foreign = HomeTask.objects.create(workspace=self.person.owned_workspaces.get(), owner=self.person, title="Foreign")
        self.assertEqual(self.client.get(f"{self.base}watchers/task-options/?parent={foreign.pk}").status_code, 404)
