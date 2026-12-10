from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from .models import AuditEvent, WorkspaceMembership


class WorkspaceDirectoryEditTests(APITestCase):
    def setUp(self):
        users = get_user_model()
        self.owner = users.objects.create_user(email="directory-owner@example.test", full_name="Owner")
        self.person = users.objects.create_user(email="directory-member@example.test", full_name="Member")
        self.workspace = self.owner.owned_workspaces.get()
        self.member = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.person)
        self.other = self.person.owned_workspaces.get().memberships.get(user=self.person)
        self.url = f"/api/v1/workspaces/{self.workspace.pk}/members/{self.member.pk}/"
        self.client.force_authenticate(self.owner)

    def test_updates_only_workspace_details_and_preserves_account(self):
        values = {"directory_name": "  New Name  ", "contact_email": "new@example.test",
                  "location": "Indore", "employment_type": "FULL_TIME", "start_date": "2026-12-01"}
        response = self.client.patch(self.url, values, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["directory_name"], "New Name")
        self.assertEqual(response.data["contact_email"], values["contact_email"])
        self.assertEqual(response.data["start_date"], values["start_date"])
        self.person.refresh_from_db()
        self.other.refresh_from_db()
        self.assertEqual(self.person.email, "directory-member@example.test")
        self.assertEqual(self.person.full_name, "Member")
        self.assertEqual(self.other.contact_email, "")
        self.assertEqual(self.other.directory_name, "")
        self.assertTrue(AuditEvent.objects.filter(workspace=self.workspace, action="workspace.member_updated").exists())
        response = self.client.patch(self.url, {"contact_email": "", "directory_name": "", "start_date": None}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["contact_email"], "")
        self.assertIsNone(response.data["start_date"])

    def test_invalid_contact_information_leaves_record_unchanged(self):
        response = self.client.patch(self.url, {"directory_name": "New Name", "contact_email": "bad"}, format="json")
        self.assertEqual(response.status_code, 400, response.data)
        self.member.refresh_from_db()
        self.assertEqual(self.member.directory_name, "")

    def test_member_cannot_edit_without_manage_permission(self):
        self.client.force_authenticate(self.person)
        response = self.client.patch(self.url, {"contact_email": "new@example.test"}, format="json")
        self.assertEqual(response.status_code, 403, response.data)
