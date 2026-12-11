from unittest.mock import patch

from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from .models import WorkspaceMembership


class WorkspaceOwnershipTests(APITestCase):
    def setUp(self):
        self.users = get_user_model().objects
        self.portal = self.users.create_user("ownership-portal@example.test", role="ADMIN")
        self.primary = self.users.create_user("ownership-primary@example.test")
        self.member = self.users.create_user("ownership-member@example.test")
        self.admin = self.users.create_user("ownership-admin@example.test")
        self.workspace = self.primary.owned_workspaces.get()
        self.other = self.admin.owned_workspaces.get()
        self.row = self.workspace.memberships.create(user=self.member)
        self.workspace.memberships.create(user=self.admin, role="ADMIN")
        self.path = f"/api/v1/workspaces/{self.workspace.pk}/"

    def grant(self, role="OWNER", member=None):
        return self.client.patch(f"{self.path}members/{(member or self.row).pk}/ownership/", {"role": role}, format="json")

    def test_only_portal_admin_can_grant_owner_and_primary_is_protected(self):
        for user in (self.primary, self.admin, self.member):
            self.client.force_authenticate(user)
            self.assertEqual(self.grant().status_code, 403)
        self.client.force_authenticate(self.portal)
        primary = self.workspace.memberships.get(user=self.primary)
        self.assertEqual(self.grant("MEMBER", primary).status_code, 403)
        other = self.other.memberships.get(user=self.admin)
        self.assertEqual(self.grant(member=other).status_code, 404)

    def test_owner_can_manage_only_this_workspace_and_global_admin_is_not_listed(self):
        self.client.force_authenticate(self.portal)
        response = self.grant()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["role"], "OWNER")
        detail = self.client.get(self.path)
        self.assertEqual(str(detail.data["primary_owner_id"]), str(self.primary.pk))
        self.assertTrue(detail.data["portal_admin"])
        self.assertNotIn(str(self.portal.pk), {str(row["user_id"]) for row in self.client.get(self.path+"members/").data})

        self.client.force_authenticate(self.member)
        self.assertFalse(self.client.get(self.path).data["portal_admin"])
        self.assertEqual(self.client.patch(self.path, {"name": "Co-owned workspace"}, format="json").status_code, 200)
        self.assertEqual(self.client.get(f"/api/v1/workspaces/{self.other.pk}/").status_code, 404)
        self.assertEqual(self.grant("MEMBER").status_code, 403)

        self.client.force_authenticate(self.portal)
        self.assertEqual(self.grant("MEMBER").status_code, 200)
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.patch(self.path, {"name":"Denied"}, format="json").status_code, 403)
        self.workspace.refresh_from_db()
        self.assertEqual(self.workspace.owner_id, self.primary.pk)

    def test_reject_suspended_and_scoped_members_and_regular_edit_cannot_grant_owner(self):
        self.client.force_authenticate(self.portal)
        general = self.client.patch(f"{self.path}members/{self.row.pk}/", {"role":"OWNER"}, format="json")
        self.assertEqual(general.status_code, 400)
        self.row.state = "SUSPENDED"
        self.row.save(update_fields=["state"])
        self.assertEqual(self.grant().status_code, 400)
        self.row.state = "ACTIVE"
        self.row.access_scope = "PORTFOLIO"
        self.row.save(update_fields=["state","access_scope"])
        self.assertEqual(self.grant().status_code, 400)

    @patch("apps.workspaces.views.send_member_setup_email", return_value=True)
    def test_manual_add_owner_is_portal_only(self, send):
        payload = {"full_name":"Additional Owner", "email":"ownership-new@example.test", "employee_id":"OWN-1",
                   "phone_number":"+1 202 555 0199", "role":"OWNER"}
        self.client.force_authenticate(self.primary)
        self.assertEqual(self.client.post(self.path+"members/manual/", payload, format="json").status_code, 403)
        send.assert_not_called()
        self.client.force_authenticate(self.portal)
        result = self.client.post(self.path+"members/manual/", payload, format="json")
        self.assertEqual(result.status_code, 201, result.data)
        row = self.workspace.memberships.get(user__email=payload["email"])
        self.assertEqual((row.role, row.user.role), ("OWNER", "MEMBER"))
        send.assert_called_once()
