from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase
from apps.workspaces.models import WorkspaceMembership, WorkspaceRole
from apps.hierarchy.models import Space, WorkList
from .models import HomeTask


class PersonalAssignmentsTests(APITestCase):
    def setUp(self):
        users = get_user_model().objects
        self.admin = users.create_superuser(email="portal@example.test", password="Valid-Password-983!")
        self.worker = users.create_user(email="worker@example.test", password="Valid-Password-983!")
        self.manager = users.create_user(email="manager@example.test", password="Valid-Password-983!")
        self.other = users.create_user(email="unrelated@example.test", password="Valid-Password-983!")
        self.source = self.admin.owned_workspaces.get()
        self.personal = self.worker.owned_workspaces.get()
        self.management = self.manager.owned_workspaces.get()
        self.worker_link = WorkspaceMembership.objects.create(workspace=self.source, user=self.worker, custom_role=self.source.roles.get(preset=WorkspaceRole.Preset.DEVELOPER))
        self.manager_link = WorkspaceMembership.objects.create(workspace=self.source, user=self.manager, custom_role=self.source.roles.get(preset=WorkspaceRole.Preset.DEVELOPER))
        self.task = HomeTask.objects.create(workspace=self.source, owner=self.admin, title="Assigned work", status="ASSIGNED", accountable_membership=self.manager_link)
        self.task.assignees.add(self.worker)
        self.unrelated = HomeTask.objects.create(workspace=self.source, owner=self.admin, title="Other work", status="ASSIGNED")
        self.unrelated.assignees.add(self.other)
        self.list_url = "/api/v1/home/personal-assignments/"
        self.status_url = f"/api/v1/home/tasks/{self.task.pk}/assigned-status/"

    def rows(self, user, workspace):
        self.client.force_authenticate(user)
        response = self.client.get(self.list_url, HTTP_X_WORKSPACE_ID=str(workspace.pk))
        self.assertEqual(response.status_code, 200, response.data)
        return response.data["results"]

    def test_same_task_updates_for_assignee_manager_and_source_without_copy(self):
        employee, = self.rows(self.worker, self.personal)
        self.assertEqual((employee["id"], employee["relationship"], employee["can_update"]), (str(self.task.pk), "ASSIGNED", True))
        self.assertEqual(self.client.patch(self.status_url, {"status": "IN_PROGRESS"}, format="json", HTTP_X_WORKSPACE_ID=str(self.personal.pk)).status_code, 404)
        changed = self.client.patch(self.status_url, {"status": "IN_PROGRESS"}, format="json", HTTP_X_WORKSPACE_ID=str(self.source.pk))
        self.assertEqual(changed.status_code, 200, changed.data)
        self.assertEqual(self.rows(self.worker, self.personal)[0]["status"], "IN_PROGRESS")
        account, = self.rows(self.manager, self.management)
        self.assertEqual((account["status"], account["relationship"], account["can_update"]), ("IN_PROGRESS", "ACCOUNTABLE", False))
        self.assertEqual(self.client.patch(self.status_url, {"status": "DONE"}, format="json", HTTP_X_WORKSPACE_ID=str(self.source.pk)).status_code, 403)
        self.client.force_authenticate(self.admin)
        record = self.client.get(f"/api/v1/home/tasks/{self.task.pk}/", HTTP_X_WORKSPACE_ID=str(self.source.pk))
        self.assertEqual(record.data["status"], "IN_PROGRESS")
        self.assertFalse(HomeTask.objects.filter(workspace=self.personal).exists())

    def test_admin_can_edit_linked_status_only_with_source_management_permission(self):
        WorkspaceMembership.objects.create(workspace=self.personal, user=self.admin, role=WorkspaceMembership.Role.ADMIN)
        row, = self.rows(self.admin, self.personal)
        self.assertTrue(row["can_update"])
        self.assertTrue(row["update_as_source_manager"])
        updated = self.client.patch(f"/api/v1/home/tasks/{self.task.pk}/", {"status":"IN_PROGRESS"},
                                    format="json", HTTP_X_WORKSPACE_ID=str(self.source.pk))
        self.assertEqual(updated.status_code, 200, updated.data)
        self.assertEqual(self.rows(self.worker, self.personal)[0]["status"], "IN_PROGRESS")
        self.assertEqual(row["id"], str(self.task.pk))
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(self.list_url, HTTP_X_WORKSPACE_ID=str(self.personal.pk)).status_code, 403)

    def test_portal_admin_without_source_manage_tasks_cannot_edit_inline(self):
        inspector = get_user_model().objects.create_superuser(email="inspector@example.test", password="Valid-Password-983!")
        WorkspaceMembership.objects.create(workspace=self.personal, user=inspector, role=WorkspaceMembership.Role.ADMIN)
        WorkspaceMembership.objects.create(workspace=self.source, user=inspector, role=WorkspaceMembership.Role.ADMIN,
                                           permission_overrides={"manage_tasks":False})
        row, = self.rows(inspector, self.personal)
        self.assertFalse(row["can_update"])
        self.assertFalse(row["update_as_source_manager"])

    def test_revocation_private_scope_and_field_restrictions(self):
        self.rows(self.worker, self.personal)
        rejected = self.client.patch(self.status_url, {"status": "IN_PROGRESS", "title": "New title"}, format="json", HTTP_X_WORKSPACE_ID=str(self.source.pk))
        self.assertEqual(rejected.status_code, 400)
        private = Space.objects.create(name="Private", workspace=self.source, created_by=self.admin, visibility="PRIVATE")
        self.task.work_list = WorkList.objects.create(space=private, name="Private list")
        self.task.save(update_fields=("work_list",))
        self.assertEqual(self.rows(self.worker, self.personal), [])
        self.assertEqual(self.rows(self.manager, self.management), [])
        self.client.force_authenticate(self.worker)
        self.assertEqual(self.client.patch(self.status_url, {"status": "IN_PROGRESS"}, format="json", HTTP_X_WORKSPACE_ID=str(self.source.pk)).status_code, 404)
        self.worker_link.state = WorkspaceMembership.State.SUSPENDED
        self.worker_link.save(update_fields=("state",))
        self.assertEqual(self.rows(self.worker, self.personal), [])
