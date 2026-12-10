from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from apps.hierarchy.models import Space, WorkList
from apps.workspaces.models import WorkspaceMembership

from .models import HomeTask, HomeTaskAttachment, WatcherGrant


class MemberTaskVisibilityTests(APITestCase):
    tasks = "/api/v1/home/tasks/"
    overview = "/api/v1/home/overview/all-tasks/"

    def setUp(self):
        users = get_user_model().objects
        self.owner = users.create_user(email="owner-visibility@example.test")
        self.user = users.create_user(email="member-visibility@example.test")
        self.other = users.create_user(email="other-visibility@example.test")
        self.workspace = self.owner.owned_workspaces.get()
        self.member = WorkspaceMembership.objects.create(user=self.user, workspace=self.workspace)
        self.client.force_authenticate(self.user)
        self.client.credentials(HTTP_X_WORKSPACE_ID=str(self.workspace.pk))
        space = Space.objects.create(name="Shared", workspace=self.workspace)
        self.shared = WorkList.objects.create(name="Shared List", space=space)
        self.private = WorkList.objects.create(name="Private List", space=space, visibility="PRIVATE")
        self.hidden_parent = self.task("Unassigned shared task", work_list=self.shared)
        self.mine = self.task("Assigned subtask", work_list=self.shared, parent=self.hidden_parent)
        self.mine.assignees.add(self.user, self.other)
        self.not_mine = self.task("Someone else's task", accountable_membership=self.member)
        self.not_mine.assignees.add(self.other)
        self.not_mine.reviewers.add(self.user)
        self.my_unassigned = self.task("Created but unassigned", owner=self.user)
        self.private_task = self.task("Assigned but private", work_list=self.private)
        self.private_task.assignees.add(self.user)

    def task(self, title, **kwargs):
        return HomeTask.objects.create(workspace=self.workspace, owner=kwargs.pop("owner", self.owner),
                                       title=title, **kwargs)

    def test_overview_and_task_list_return_only_visible_assignments(self):
        for endpoint in (self.tasks, self.overview):
            with self.subTest(endpoint=endpoint):
                response = self.client.get(endpoint)
                self.assertEqual(response.status_code, 200, response.data)
                rows = response.data["results"] if isinstance(response.data, dict) else response.data
                self.assertEqual([str(row["id"]) for row in rows], [str(self.mine.pk)])
                self.assertIsNone(rows[0]["parent"])
        response = self.client.get(self.overview, {"assignee": self.other.pk})
        self.assertEqual(response.data["task_count"], 1)

    def test_direct_links_and_task_docs_cannot_bypass_assignment(self):
        for task in (self.hidden_parent, self.not_mine, self.my_unassigned, self.private_task):
            with self.subTest(task=task.title):
                self.assertEqual(self.client.get(f"{self.tasks}{task.pk}/").status_code, 404)
        file = HomeTaskAttachment.objects.create(task=self.mine, name="assigned.txt", content=b"x", size=1)
        docs = "/api/v1/home/docs/"
        url = f"{docs}attachment/{file.pk}/download/"
        self.assertEqual(self.client.get(url).status_code, 200)
        self.mine.assignees.remove(self.user)
        self.assertEqual(self.client.get(f"{self.tasks}{self.mine.pk}/").status_code, 404)
        self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(self.client.get(docs).data["files"], [])

    def test_watcher_grant_does_not_bypass_assignment(self):
        WatcherGrant.objects.create(member=self.member, task=self.hidden_parent, mode="MANAGE",
                                    granted_by=self.owner)
        url = f"/api/v1/workspaces/{self.workspace.pk}/watching/{self.hidden_parent.pk}/"
        self.assertEqual(self.client.get(url).status_code, 404)
        self.hidden_parent.assignees.add(self.user)
        self.assertEqual(self.client.get(url).status_code, 200)

    def test_search_returns_only_visible_matches_and_respects_space(self):
        url = "/api/v1/home/search/"
        response = self.client.get(url, {"q": "assigned", "kind": "task", "space": self.shared.space_id})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([row["id"] for row in response.data["results"]], [self.mine.pk])
        self.assertEqual(self.client.get(url, {"q": "private", "kind": "portfolio"}).data["results"], [])
        self.assertEqual(self.client.get(url, {"kind": "space", "q": "shared"}).data["results"][0]["id"], self.shared.space_id)
        foreign = self.other.owned_workspaces.get()
        self.client.credentials(HTTP_X_WORKSPACE_ID=str(foreign.pk))
        self.assertEqual(self.client.get(url).status_code, 403)

    def test_task_conversation_disappears_after_unassignment(self):
        url = f"/api/v1/chat/tasks/{self.mine.pk}/messages/"
        self.assertEqual(self.client.get(url).status_code, 200)
        self.mine.assignees.remove(self.user)
        self.assertEqual(self.client.get(url).status_code, 404)

    def test_owner_retains_access(self):
        self.client.force_authenticate(self.owner)
        for task in (self.hidden_parent, self.mine, self.not_mine, self.my_unassigned):
            self.assertEqual(self.client.get(f"{self.tasks}{task.pk}/").status_code, 200)
