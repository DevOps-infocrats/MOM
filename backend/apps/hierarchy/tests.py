from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase
from apps.home.models import HomeTask
from apps.workspaces.models import WorkspaceMembership

from .models import Folder, ListGroup, Space, TaskListMembership, WorkList


class HierarchyApiTests(APITestCase):
    def setUp(self):
        User = get_user_model()
        self.owner = User.objects.create_user(email="hierarchy-owner@example.test", full_name="Owner", password="Safe-Password-654!23")
        self.other = User.objects.create_user(email="hierarchy-other@example.test", full_name="Other", password="Safe-Password-654!23")
        self.workspace = self.owner.owned_workspaces.get()
        self.other_workspace = self.other.owned_workspaces.get()
        self.client.force_authenticate(self.owner)
        self.header = {"HTTP_X_WORKSPACE_ID": str(self.workspace.id)}

    def test_create_hierarchy_and_connect_task(self):
        space = self.client.post("/api/v1/hierarchy/spaces/", {"name": "Engineering"}, format="json", **self.header)
        self.assertEqual(space.status_code, 201, space.data)
        folder = self.client.post("/api/v1/hierarchy/folders/", {"name": "Platform", "space": space.data["id"]}, format="json", **self.header)
        self.assertEqual(folder.status_code, 201, folder.data)
        work_list = self.client.post("/api/v1/hierarchy/lists/", {"name": "API", "space": space.data["id"], "folder": folder.data["id"]}, format="json", **self.header)
        self.assertEqual(work_list.status_code, 201, work_list.data)
        group = self.client.post("/api/v1/hierarchy/groups/", {"name": "Sprint 1", "list": work_list.data["id"]}, format="json", **self.header)
        self.assertEqual(group.status_code, 201, group.data)
        task = self.client.post("/api/v1/home/tasks/", {"title": "Build API", "work_list": work_list.data["id"], "work_group": group.data["id"]}, format="json", **self.header)
        self.assertEqual(task.status_code, 201, task.data)
        self.assertEqual(str(task.data["work_list"]), work_list.data["id"])
        self.assertEqual(str(task.data["work_group"]), group.data["id"])

    def test_cross_workspace_parent_and_task_links_are_rejected(self):
        foreign_space = Space.objects.create(workspace=self.other_workspace, name="Private")
        foreign_list = WorkList.objects.create(space=foreign_space, name="Private list")
        foreign_group = ListGroup.objects.create(list=foreign_list, name="Private group")
        self.assertEqual(self.client.get(f"/api/v1/hierarchy/spaces/{foreign_space.id}/", **self.header).status_code, 404)
        folder = self.client.post("/api/v1/hierarchy/folders/", {"name": "Leak", "space": str(foreign_space.id)}, format="json", **self.header)
        self.assertEqual(folder.status_code, 400)
        task = self.client.post("/api/v1/home/tasks/", {"title": "Leak", "work_list": str(foreign_list.id), "work_group": str(foreign_group.id)}, format="json", **self.header)
        self.assertEqual(task.status_code, 400)
        self.assertEqual(self.client.get("/api/v1/hierarchy/spaces/", HTTP_X_WORKSPACE_ID=str(self.other_workspace.id)).status_code, 403)

    def test_nested_folder_cannot_form_a_cycle(self):
        space = Space.objects.create(workspace=self.workspace, name="Product")
        parent = Folder.objects.create(space=space, name="Parent")
        child = Folder.objects.create(space=space, parent=parent, name="Child")
        response = self.client.patch(f"/api/v1/hierarchy/folders/{parent.id}/", {"parent": str(child.id)}, format="json", **self.header)
        self.assertEqual(response.status_code, 400)
        parent.refresh_from_db()
        self.assertIsNone(parent.parent_id)

    def test_archive_restore_and_position(self):
        space = self.client.post("/api/v1/hierarchy/spaces/", {"name": "Planning", "position": 3}, format="json", **self.header)
        self.assertEqual(space.status_code, 201, space.data)
        archived = self.client.delete(f"/api/v1/hierarchy/spaces/{space.data['id']}/", **self.header)
        self.assertEqual(archived.status_code, 204)
        listing = self.client.get("/api/v1/hierarchy/spaces/", **self.header)
        self.assertNotIn(space.data["id"], [row["id"] for row in listing.data])
        restored = self.client.post(f"/api/v1/hierarchy/spaces/{space.data['id']}/restore/", **self.header)
        self.assertEqual(restored.status_code, 200, restored.data)
        self.assertEqual(restored.data["position"], 3)
        moved = self.client.patch(f"/api/v1/hierarchy/spaces/{space.data['id']}/", {"position": 1}, format="json", **self.header)
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(moved.data["position"], 1)

    def test_archiving_parent_hides_nested_hierarchy_and_tasks_until_restored(self):
        space = Space.objects.create(workspace=self.workspace, name="Product")
        parent = Folder.objects.create(space=space, name="Parent")
        child = Folder.objects.create(space=space, parent=parent, name="Child")
        work_list = WorkList.objects.create(space=space, folder=child, name="Backlog")
        group = ListGroup.objects.create(list=work_list, name="First")
        task = self.client.post("/api/v1/home/tasks/", {"title": "Nested task", "work_list": str(work_list.id), "work_group": str(group.id)}, format="json", **self.header)
        self.assertEqual(task.status_code, 201, task.data)

        self.assertEqual(self.client.delete(f"/api/v1/hierarchy/folders/{parent.id}/", **self.header).status_code, 204)
        child.refresh_from_db(); work_list.refresh_from_db(); group.refresh_from_db()
        self.assertIsNotNone(child.archived_at)
        self.assertEqual(child.archived_at, work_list.archived_at)
        self.assertEqual(work_list.archived_at, group.archived_at)
        self.assertEqual(self.client.get("/api/v1/hierarchy/lists/", **self.header).data, [])
        self.assertEqual(self.client.get("/api/v1/hierarchy/groups/", **self.header).data, [])
        self.assertEqual(self.client.get("/api/v1/home/tasks/", **self.header).data, [])
        self.assertEqual(self.client.get("/api/v1/home/overview/", **self.header).data["counts"]["open_tasks"], 0)

        restored = self.client.post(f"/api/v1/hierarchy/folders/{parent.id}/restore/", **self.header)
        self.assertEqual(restored.status_code, 200, restored.data)
        self.assertEqual(len(self.client.get("/api/v1/hierarchy/lists/", **self.header).data), 1)
        self.assertEqual(len(self.client.get("/api/v1/home/tasks/", **self.header).data), 1)

    def test_reorder_requires_every_active_sibling_under_the_same_parent(self):
        space = Space.objects.create(workspace=self.workspace, name="Engineering")
        first = WorkList.objects.create(space=space, name="First", position=0)
        second = WorkList.objects.create(space=space, name="Second", position=1)
        folder = Folder.objects.create(space=space, name="Other parent")
        elsewhere = WorkList.objects.create(space=space, folder=folder, name="Elsewhere")
        endpoint = "/api/v1/hierarchy/lists/reorder/"
        mixed = self.client.post(endpoint, {"ids": [str(first.id), str(elsewhere.id)]}, format="json", **self.header)
        self.assertEqual(mixed.status_code, 400)
        incomplete = self.client.post(endpoint, {"ids": [str(first.id)]}, format="json", **self.header)
        self.assertEqual(incomplete.status_code, 400)
        duplicate = self.client.post(endpoint, {"ids": [str(first.id), str(first.id)]}, format="json", **self.header)
        self.assertEqual(duplicate.status_code, 400)
        reordered = self.client.post(endpoint, {"ids": [str(second.id), str(first.id)]}, format="json", **self.header)
        self.assertEqual(reordered.status_code, 200, reordered.data)
        root_lists = [row for row in self.client.get("/api/v1/hierarchy/lists/", **self.header).data if row["folder"] is None]
        self.assertEqual([row["name"] for row in root_lists], ["Second", "First"])
        first.refresh_from_db(); second.refresh_from_db()
        self.assertEqual((second.position, first.position), (0, 1))

    def test_task_can_appear_in_multiple_lists_with_one_home_list(self):
        space = Space.objects.create(workspace=self.workspace, name="Engineering")
        home = WorkList.objects.create(space=space, name="Home")
        additional = WorkList.objects.create(space=space, name="Shared")
        foreign_space = Space.objects.create(workspace=self.other_workspace, name="Private")
        foreign = WorkList.objects.create(space=foreign_space, name="Private")
        task = self.client.post("/api/v1/home/tasks/", {"title": "Shared task", "work_list": str(home.id)}, format="json", **self.header)
        self.assertEqual(task.status_code, 201, task.data)
        path = f"/api/v1/home/tasks/{task.data['id']}/"
        added = self.client.post(f"{path}add-to-list/", {"list_id": str(additional.id)}, format="json", **self.header)
        self.assertEqual(added.status_code, 200, added.data)
        self.assertEqual(set(added.data["list_ids"]), {str(home.id), str(additional.id)})
        self.assertEqual(self.client.post(f"{path}add-to-list/", {"list_id": str(additional.id)}, format="json", **self.header).status_code, 200)
        self.assertEqual(TaskListMembership.objects.filter(task_id=task.data["id"]).count(), 1)
        self.assertEqual(self.client.post(f"{path}add-to-list/", {"list_id": str(foreign.id)}, format="json", **self.header).status_code, 404)
        self.assertEqual(self.client.post(f"{path}remove-from-list/", {"list_id": str(home.id)}, format="json", **self.header).status_code, 400)
        removed = self.client.post(f"{path}remove-from-list/", {"list_id": str(additional.id)}, format="json", **self.header)
        self.assertEqual(removed.status_code, 200, removed.data)
        self.assertEqual(removed.data["list_ids"], [str(home.id)])
        self.assertEqual(TaskListMembership.objects.filter(task_id=task.data["id"]).count(), 0)
        self.assertEqual(self.client.post(f"{path}add-to-list/", {"list_id": str(additional.id)}, format="json", **self.header).status_code, 200)

        self.client.delete(f"/api/v1/hierarchy/lists/{home.id}/", **self.header)
        self.assertEqual(len(self.client.get("/api/v1/home/tasks/", **self.header).data), 1)
        moved = self.client.patch(path, {"work_list": str(additional.id), "work_group": None}, format="json", **self.header)
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(moved.data["list_ids"], [str(additional.id)])
        self.assertEqual(TaskListMembership.objects.filter(task_id=task.data["id"]).count(), 0)

    def test_list_status_override_inheritance_and_move_mapping(self):
        space = Space.objects.create(workspace=self.workspace, name="Engineering")
        source = WorkList.objects.create(space=space, name="Source")
        destination = WorkList.objects.create(space=space, name="Destination")
        space_options = [
            {"code": "BACKLOG", "name": "Backlog", "category": "NOT_STARTED", "color": "#777777"},
            {"code": "MAKING", "name": "Making", "category": "ACTIVE", "color": "#2288CC"},
            {"code": "COMPLETE", "name": "Complete", "category": "DONE", "color": "#22AA66"},
        ]
        list_options = [
            {"code": "READY", "name": "Ready", "category": "NOT_STARTED", "color": "#777777"},
            {"code": "BUILDING", "name": "Building", "category": "ACTIVE", "color": "#2288CC"},
            {"code": "SHIPPED", "name": "Shipped", "category": "DONE", "color": "#22AA66"},
        ]
        space_url = f"/api/v1/hierarchy/spaces/{space.id}/statuses/"
        list_url = f"/api/v1/hierarchy/lists/{destination.id}/statuses/"
        self.assertEqual(self.client.put(space_url, {"statuses": space_options}, format="json", **self.header).status_code, 200)
        self.assertEqual(self.client.get(list_url, **self.header).data["statuses"][0]["code"], "BACKLOG")
        default_task = self.client.post("/api/v1/home/tasks/", {"title": "Unstarted", "work_list": str(source.id)}, format="json", **self.header)
        self.assertEqual(default_task.status_code, 201, default_task.data)
        self.assertEqual(default_task.data["status"], "BACKLOG")
        self.assertEqual(self.client.put(list_url, {"statuses": list_options}, format="json", **self.header).status_code, 200)
        task = self.client.post("/api/v1/home/tasks/", {"title": "Build feature", "work_list": str(source.id), "status": "MAKING"}, format="json", **self.header)
        self.assertEqual(task.status_code, 201, task.data)
        task_url = f"/api/v1/home/tasks/{task.data['id']}/"
        invalid = self.client.patch(task_url, {"work_list": str(destination.id), "status": "MAKING"}, format="json", **self.header)
        self.assertEqual(invalid.status_code, 400)
        moved = self.client.patch(task_url, {"work_list": str(destination.id)}, format="json", **self.header)
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(moved.data["status"], "BUILDING")
        inherited = self.client.put(list_url, {"inherit": True}, format="json", **self.header)
        self.assertEqual(inherited.status_code, 200, inherited.data)
        self.assertTrue(inherited.data["inherited"])
        self.assertEqual(self.client.get(task_url, **self.header).data["status"], "MAKING")
        self.assertEqual(self.client.get(f"/api/v1/hierarchy/lists/{destination.id}/statuses/", **self.header).data["statuses"][1]["code"], "MAKING")
        updated_space_options = [space_options[0], {**space_options[1], "code": "DOING", "name": "Doing"}, space_options[2]]
        self.assertEqual(self.client.put(space_url, {"statuses": updated_space_options}, format="json", **self.header).status_code, 200)
        self.assertEqual(self.client.get(task_url, **self.header).data["status"], "DOING")
        done = self.client.patch(task_url, {"status": "COMPLETE"}, format="json", **self.header)
        self.assertEqual(done.status_code, 200, done.data)
        completed_at = HomeTask.objects.get(pk=task.data["id"]).completed_at
        self.assertIsNotNone(completed_at)
        self.assertEqual(self.client.patch(task_url, {"title": "Renamed feature"}, format="json", **self.header).status_code, 200)
        self.assertEqual(HomeTask.objects.get(pk=task.data["id"]).completed_at, completed_at)
        self.assertEqual(self.client.get("/api/v1/home/overview/", **self.header).data["counts"]["completed_tasks"], 1)
        recategorized = [updated_space_options[0], updated_space_options[1], {**updated_space_options[2], "category": "ACTIVE"}]
        self.assertEqual(self.client.put(space_url, {"statuses": recategorized}, format="json", **self.header).status_code, 200)
        self.assertIsNone(HomeTask.objects.get(pk=task.data["id"]).completed_at)
        self.assertEqual(self.client.get("/api/v1/home/overview/", **self.header).data["counts"]["completed_tasks"], 0)
        self.assertEqual(self.client.put(space_url, {"inherit": True}, format="json", **self.header).status_code, 400)
        foreign_space = Space.objects.create(workspace=self.other_workspace, name="Private")
        self.assertEqual(self.client.put(f"/api/v1/hierarchy/spaces/{foreign_space.id}/statuses/", {"statuses": space_options}, format="json", **self.header).status_code, 404)
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other, role=WorkspaceMembership.Role.MEMBER)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.put(space_url, {"statuses": space_options}, format="json", **self.header).status_code, 403)

    def test_private_space_permissions_inherit_to_hierarchy_tasks_and_comments(self):
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other, role=WorkspaceMembership.Role.MEMBER)
        private = Space.objects.create(workspace=self.workspace, created_by=self.owner, name="Secret", visibility=Space.Visibility.PRIVATE)
        public = Space.objects.create(workspace=self.workspace, created_by=self.owner, name="Public")
        folder = Folder.objects.create(space=private, name="Planning")
        secret_list = WorkList.objects.create(space=private, folder=folder, name="Roadmap")
        secret_group = ListGroup.objects.create(list=secret_list, name="Sprint")
        public_list = WorkList.objects.create(space=public, name="Open")
        secret_task = self.client.post("/api/v1/home/tasks/", {"title": "Secret task", "work_list": str(secret_list.id)}, format="json", **self.header)
        public_task = self.client.post("/api/v1/home/tasks/", {"title": "Public task", "work_list": str(public_list.id)}, format="json", **self.header)
        linked = self.client.patch(f"/api/v1/home/tasks/{public_task.data['id']}/", {"parent": secret_task.data["id"], "dependency_ids": [secret_task.data["id"]]}, format="json", **self.header)
        self.assertEqual(linked.status_code, 200, linked.data)
        public_parent = self.client.post("/api/v1/home/tasks/", {"title": "Public parent", "work_list": str(public_list.id)}, format="json", **self.header)
        private_child = self.client.post("/api/v1/home/tasks/", {"title": "Private child", "work_list": str(secret_list.id), "parent": public_parent.data["id"]}, format="json", **self.header)
        self.assertEqual(private_child.status_code, 201, private_child.data)
        comment = self.client.post("/api/v1/home/comments/", {"task": secret_task.data["id"], "body": "Secret note"}, format="json", **self.header)
        self.assertEqual(comment.status_code, 201, comment.data)
        self.client.force_authenticate(self.other)
        self.assertEqual([row["name"] for row in self.client.get("/api/v1/hierarchy/spaces/", **self.header).data], ["Public"])
        self.assertEqual(self.client.get(f"/api/v1/hierarchy/folders/{folder.id}/", **self.header).status_code, 404)
        self.assertEqual(self.client.get(f"/api/v1/hierarchy/lists/{secret_list.id}/", **self.header).status_code, 404)
        self.assertEqual(self.client.get(f"/api/v1/hierarchy/groups/{secret_group.id}/", **self.header).status_code, 404)
        visible_tasks = self.client.get("/api/v1/home/tasks/", **self.header).data
        self.assertEqual({row["title"] for row in visible_tasks}, {"Public task", "Public parent"})
        self.assertIsNone(next(row for row in visible_tasks if row["title"] == "Public task")["parent"])
        self.assertEqual(next(row for row in visible_tasks if row["title"] == "Public task")["dependency_ids"], [])
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{public_parent.data['id']}/", **self.header).data["subtasks"], [])
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{secret_task.data['id']}/", **self.header).status_code, 404)
        self.assertEqual(self.client.get(f"/api/v1/home/comments/{comment.data['id']}/", **self.header).status_code, 404)
        self.assertEqual(self.client.get("/api/v1/home/overview/", **self.header).data["counts"]["open_tasks"], 2)
        self.assertEqual(self.client.post("/api/v1/home/tasks/", {"title": "Intrusion", "work_list": str(secret_list.id)}, format="json", **self.header).status_code, 400)

        access_url = f"/api/v1/hierarchy/spaces/{private.id}/access/"
        self.assertEqual(self.client.post(access_url, {"user_id": str(self.other.id), "role": "EDITOR"}, format="json", **self.header).status_code, 404)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(access_url, {"user_id": str(self.other.id), "role": "VIEWER"}, format="json", **self.header).status_code, 200)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(f"/api/v1/hierarchy/lists/{secret_list.id}/", **self.header).status_code, 200)
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{secret_task.data['id']}/", **self.header).status_code, 200)
        self.assertEqual(self.client.patch(f"/api/v1/home/tasks/{secret_task.data['id']}/", {"title": "Changed"}, format="json", **self.header).status_code, 403)
        self.assertEqual(self.client.post("/api/v1/home/comments/", {"task": secret_task.data["id"], "body": "Viewer note"}, format="json", **self.header).status_code, 403)
        self.assertEqual(self.client.patch(f"/api/v1/home/comments/{comment.data['id']}/", {"body": "Viewer edit"}, format="json", **self.header).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/v1/home/comments/{comment.data['id']}/", **self.header).status_code, 403)
        self.assertEqual(self.client.post("/api/v1/hierarchy/lists/", {"space": str(private.id), "name": "Viewer list"}, format="json", **self.header).status_code, 403)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(access_url, {"user_id": str(self.other.id), "role": "EDITOR"}, format="json", **self.header).status_code, 200)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.patch(f"/api/v1/home/tasks/{secret_task.data['id']}/", {"title": "Changed"}, format="json", **self.header).status_code, 200)
        self.assertEqual(self.client.post("/api/v1/hierarchy/lists/", {"space": str(private.id), "name": "Editor list"}, format="json", **self.header).status_code, 201)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.delete(access_url, {"user_id": str(self.other.id)}, format="json", **self.header).status_code, 204)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(f"/api/v1/hierarchy/spaces/{private.id}/", **self.header).status_code, 404)

    def test_member_can_create_own_private_space_but_cannot_change_anothers_visibility(self):
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other, role=WorkspaceMembership.Role.MEMBER)
        existing = Space.objects.create(workspace=self.workspace, created_by=self.owner, name="Team")
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.patch(f"/api/v1/hierarchy/spaces/{existing.id}/", {"visibility": "PRIVATE"}, format="json", **self.header).status_code, 403)
        created = self.client.post("/api/v1/hierarchy/spaces/", {"name": "My private work", "visibility": "PRIVATE"}, format="json", **self.header)
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["visibility"], "PRIVATE")
        self.assertTrue(created.data["can_manage"])
        self.assertEqual(self.client.patch(f"/api/v1/hierarchy/spaces/{created.data['id']}/", {"visibility": "WORKSPACE"}, format="json", **self.header).status_code, 200)
        self.assertEqual(self.client.post("/api/v1/hierarchy/spaces/reorder/", {"ids": [str(existing.id), created.data["id"]]}, format="json", **self.header).status_code, 403)

    def test_private_folder_and_list_access_inherit_and_enforce_task_permissions(self):
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other, role=WorkspaceMembership.Role.MEMBER)
        space = Space.objects.create(workspace=self.workspace, created_by=self.owner, name="Shared")
        folder = Folder.objects.create(space=space, name="Restricted", visibility=Folder.Visibility.PRIVATE)
        work_list = WorkList.objects.create(space=space, folder=folder, name="Roadmap")
        public_space = Space.objects.create(workspace=self.workspace, created_by=self.owner, name="Public")
        public_list = WorkList.objects.create(space=public_space, name="Open work")
        task = self.client.post("/api/v1/home/tasks/", {"title": "Shared task", "work_list": str(work_list.id)}, format="json", **self.header)
        self.assertEqual(task.status_code, 201, task.data)
        self.assertEqual(self.client.post(f"/api/v1/home/tasks/{task.data['id']}/add-to-list/", {"list_id": str(public_list.id)}, format="json", **self.header).status_code, 200)
        folder_access = f"/api/v1/hierarchy/folders/{folder.id}/access/"
        list_access = f"/api/v1/hierarchy/lists/{work_list.id}/access/"

        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(f"/api/v1/hierarchy/folders/{folder.id}/", **self.header).status_code, 404)
        self.assertEqual(self.client.get(f"/api/v1/hierarchy/lists/{work_list.id}/", **self.header).status_code, 404)
        self.assertEqual(self.client.post("/api/v1/home/tasks/", {"title": "Blocked", "work_list": str(work_list.id)}, format="json", **self.header).status_code, 400)
        shared = self.client.get(f"/api/v1/home/tasks/{task.data['id']}/", **self.header)
        self.assertEqual(shared.status_code, 200, shared.data)
        self.assertIsNone(shared.data["work_list"])
        self.assertEqual(shared.data["list_ids"], [str(public_list.id)])

        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(folder_access, {"user_id": str(self.other.id), "role": "VIEWER"}, format="json", **self.header).status_code, 200)
        self.assertEqual(self.client.patch(f"/api/v1/hierarchy/lists/{work_list.id}/", {"visibility": "PRIVATE"}, format="json", **self.header).status_code, 200)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(f"/api/v1/hierarchy/lists/{work_list.id}/", **self.header).status_code, 404)

        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(list_access, {"user_id": str(self.other.id), "role": "VIEWER"}, format="json", **self.header).status_code, 200)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(f"/api/v1/hierarchy/lists/{work_list.id}/", **self.header).status_code, 200)
        self.assertEqual(self.client.post("/api/v1/home/tasks/", {"title": "Read only", "work_list": str(work_list.id)}, format="json", **self.header).status_code, 400)

        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.post(folder_access, {"user_id": str(self.other.id), "role": "EDITOR"}, format="json", **self.header).status_code, 200)
        self.assertEqual(self.client.post(list_access, {"user_id": str(self.other.id), "role": "EDITOR"}, format="json", **self.header).status_code, 200)
        self.client.force_authenticate(self.other)
        created = self.client.post("/api/v1/home/tasks/", {"title": "Allowed", "work_list": str(work_list.id)}, format="json", **self.header)
        self.assertEqual(created.status_code, 201, created.data)
