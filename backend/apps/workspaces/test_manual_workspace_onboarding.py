from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from .models import Team, TeamMembership, WorkspaceMembership, WorkspaceRole


class ManualWorkspaceOnboardingTests(APITestCase):
    def setUp(self):
        self.User = get_user_model()
        self.owner = self.User.objects.create_user("manual-owner@example.test", "Secure-Owner-954!", full_name="Owner")
        self.workspace = self.owner.owned_workspaces.get()
        self.team = Team.objects.create(workspace=self.workspace, name="Delivery")
        self.path = f"/api/v1/workspaces/{self.workspace.id}/members/manual/"
        self.client.force_authenticate(self.owner)

    def submit(self, **changes):
        data = {"email":"manual-member@example.test","full_name":"New Hire","employee_id":"emp-123","phone_number":"+91 98765 00004","role":"MEMBER","team_id":str(self.team.id)}
        data.update(changes)
        return self.client.post(self.path, data, format="json")

    @patch("apps.workspaces.views.send_member_setup_email")
    def test_missing_blank_or_duplicate_employee_id_is_rejected(self, send):
        data = {"full_name": "New Hire", "email": "manual-member@example.test", "phone_number": "+91 98765 00004"}
        for fields in ({}, {"employee_id": ""}, {"employee_id": "   "}):
            response = self.client.post(self.path, {**data, **fields}, format="json")
            self.assertEqual(response.status_code, 400, response.data)
            self.assertIn("employee_id", response.data)
        self.workspace.memberships.filter(user=self.owner).update(employee_id="EMP-123")
        duplicate = self.submit(employee_id=" emp-123 ")
        self.assertEqual(duplicate.status_code, 409, duplicate.data)
        self.assertFalse(self.User.objects.filter(email=data["email"]).exists())
        send.assert_not_called()

    @patch("apps.workspaces.views.send_member_setup_email")
    def test_requires_contact_fields_and_valid_mobile_before_creating_account(self, send):
        data = {"full_name": "New Hire", "email": "manual-member@example.test",
                "employee_id": "EMP-123", "phone_number": "+91 98765 00004"}
        for field in ("full_name", "email", "phone_number"):
            for payload in ({k: v for k, v in data.items() if k != field}, {**data, field: "   "}):
                response = self.client.post(self.path, payload, format="json")
                self.assertEqual(response.status_code, 400, response.data)
                self.assertIn(field, response.data)
        for invalid in ("123", "no mobile", "+91"):
            response = self.submit(phone_number=invalid)
            self.assertEqual(response.status_code, 400, response.data)
            self.assertIn("phone_number", response.data)
        self.assertFalse(self.User.objects.filter(email=data["email"]).exists())
        send.assert_not_called()

    @patch("apps.workspaces.views.send_member_setup_email", return_value=True)
    def test_manual_onboarding_assigns_custom_role_and_external_company_manager(self, send):
        role = WorkspaceRole.objects.create(workspace=self.workspace, name="Project Lead", permissions={"manage_projects":True})
        response = self.submit(custom_role_id=str(role.id), manager_user_id=str(self.owner.id))
        self.assertEqual(response.status_code,201,response.data)
        self.assertTrue(response.data["account_created"])
        self.assertTrue(response.data["password_setup_email_sent"])
        member=self.workspace.memberships.get(user__email="manual-member@example.test")
        self.assertEqual(member.employee_id, "EMP-123")
        self.assertEqual(member.custom_role_id,role.id)
        self.assertTrue(member.has_permission("manage_projects"))
        self.assertEqual(member.manager.user_id,self.owner.id)
        team_member=TeamMembership.objects.get(team=self.team,membership=member)
        self.assertIsNone(team_member.manager_id)
        self.assertTrue(member.user.password_setup_required)
        send.assert_called_once()

    @patch("apps.workspaces.views.send_member_setup_email", return_value=True)
    def test_existing_link_keeps_identity_and_pending_setup_credentials(self, send):
        person = self.User.objects.create_user("manual-member@example.test", "Existing-Secure-321!", full_name="Actual Identity", phone_number="+15550123456",password_setup_required=True,password_setup_expires_at=timezone.now()+timedelta(hours=3))
        password_hash, old_deadline = person.password, person.password_setup_expires_at
        manager=TeamMembership.objects.create(team=self.team,membership=self.workspace.memberships.get(user=self.owner))
        response=self.submit(manager_user_id=str(self.owner.id))
        self.assertEqual(response.status_code,201,response.data)
        self.assertFalse(response.data["account_created"])
        self.assertFalse(response.data["password_setup_email_sent"])
        send.assert_not_called()
        person.refresh_from_db()
        self.assertEqual((person.full_name,person.phone_number,person.password,person.password_setup_expires_at),("Actual Identity","+15550123456",password_hash,old_deadline))
        self.assertTrue(person.password_setup_required)
        member=self.workspace.memberships.get(user=person)
        self.assertEqual(member.phone_number,"+91 98765 00004")
        self.assertEqual(TeamMembership.objects.get(team=self.team,membership=member).manager_id,manager.id)

    @patch("apps.workspaces.views.send_member_setup_email")
    def test_invalid_or_unauthorized_role_does_not_create_account_or_send(self, send):
        other=self.User.objects.create_user("role-owner@example.test",full_name="Other")
        foreign=WorkspaceRole.objects.create(workspace=other.owned_workspaces.get(),name="Foreign")
        denied=self.submit(custom_role_id=str(foreign.id))
        self.assertEqual(denied.status_code,400,denied.data)
        role=WorkspaceRole.objects.create(workspace=self.workspace,name="Delegated",permissions={"manage_tasks":True})
        delegate=WorkspaceMembership.objects.create(workspace=self.workspace,user=other,permission_overrides={"manage_members":True,"manage_teams":True})
        self.client.force_authenticate(other)
        denied=self.submit(custom_role_id=str(role.id))
        self.assertEqual(denied.status_code,403,denied.data)
        delegate.permission_overrides={"manage_members":True}
        delegate.save(update_fields=["permission_overrides"])
        self.assertEqual(self.submit().status_code,403)
        self.assertFalse(self.User.objects.filter(email="manual-member@example.test").exists())
        send.assert_not_called()

    @override_settings(ENABLE_DEVELOPER_WORKSPACE_ROLE=True)
    @patch("apps.workspaces.views.send_member_setup_email")
    def test_manual_link_rejects_developer_preset_for_portal_admin(self, send):
        person=self.User.objects.create_user("manual-member@example.test",full_name="Portal Admin",is_staff=True)
        role=self.workspace.roles.filter(preset="DEVELOPER").first() or WorkspaceRole.objects.create(workspace=self.workspace,name="Developer",preset="DEVELOPER")
        response=self.submit(custom_role_id=str(role.id))
        self.assertEqual(response.status_code,400,response.data)
        self.assertFalse(self.workspace.memberships.filter(user=person).exists())
        send.assert_not_called()
