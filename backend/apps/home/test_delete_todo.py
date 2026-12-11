from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from apps.home.models import HomeTask
from apps.workspaces.models import AuditEvent, WorkspaceMembership


class DeleteTodoTests(APITestCase):
    def setUp(self):
        self.owner = get_user_model().objects.create_user("todo-owner@example.test", "fixture-only-password")
        self.workspace = self.owner.owned_workspaces.get()
        self.task = HomeTask.objects.create(owner=self.owner, workspace=self.workspace, title="Draft")
        self.path = f"/api/v1/home/tasks/{self.task.pk}/delete-todo/"
        self.headers = {"HTTP_X_WORKSPACE_ID":str(self.workspace.pk)}
        self.client.force_authenticate(self.owner)

    def test_delete_is_audited_and_soft(self):
        self.assertEqual(self.client.get(self.path, **self.headers).data, {"can_delete":True})
        response = self.client.delete(self.path, **self.headers)
        self.assertEqual(response.status_code, 204, response.data)
        self.task.refresh_from_db()
        self.assertIsNotNone(self.task.archived_at)
        self.assertTrue(AuditEvent.objects.filter(entity_id=str(self.task.pk), action="task.archived").exists())
        self.assertEqual(self.client.get(self.path, **self.headers).status_code, 404)

    def test_server_rechecks_status_after_preview(self):
        self.assertTrue(self.client.get(self.path, **self.headers).data["can_delete"])
        HomeTask.objects.filter(pk=self.task.pk).update(status="IN_PROGRESS")
        self.assertEqual(self.client.delete(self.path, **self.headers).status_code, 400)
        self.task.refresh_from_db()
        self.assertIsNone(self.task.archived_at)

    def test_parent_with_active_subtask_is_not_deleted(self):
        HomeTask.objects.create(owner=self.owner, workspace=self.workspace, title="Child", parent=self.task)
        self.assertFalse(self.client.get(self.path, **self.headers).data["can_delete"])
        self.assertEqual(self.client.delete(self.path, **self.headers).status_code, 400)

    def test_member_without_delete_permission_cannot_delete(self):
        member = get_user_model().objects.create_user("todo-member@example.test", "fixture-only-password")
        WorkspaceMembership.objects.create(workspace=self.workspace,user=member,permission_overrides={"delete_tasks":False})
        self.task.assignees.add(member)
        self.client.force_authenticate(member)
        self.assertEqual(self.client.get(self.path, **self.headers).status_code,403)
        self.assertEqual(self.client.delete(self.path, **self.headers).status_code,403)
