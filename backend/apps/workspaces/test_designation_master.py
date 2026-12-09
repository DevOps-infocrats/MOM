from django.contrib.auth import get_user_model
from django.core import mail
from django.core.cache import cache
from django.test import override_settings
from rest_framework.test import APITestCase

from .models import WorkspaceDesignation, WorkspaceMembership


@override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend", FRONTEND_URL="https://portal.example.test")
class DesignationMasterTests(APITestCase):
    def setUp(self):
        User = get_user_model()
        self.owner = User.objects.create_user("master-owner@example.test", "Pass-Word-21189", full_name="Owner")
        self.member = User.objects.create_user("master-member@example.test", "Pass-Word-21189", full_name="Member")
        self.workspace = self.owner.owned_workspaces.get()
        self.membership = WorkspaceMembership.objects.create(workspace=self.workspace,user=self.member,job_title="Legacy Specialist")
        self.path = f"/api/v1/workspaces/{self.workspace.id}"
        self.url = f"{self.path}/designations/"
        self.client.force_authenticate(self.owner)
        cache.clear()

    def test_owner_creates_renames_archives_and_restores_case_insensitive_titles(self):
        response = self.client.post(self.url, {"name": " Senior   Developer "}, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["name"], "Senior Developer")
        duplicate = self.client.post(self.url, {"name": "senior developer"}, format="json")
        self.assertEqual(duplicate.status_code, 400, duplicate.data)
        row_url = f"{self.url}{response.data['id']}/"
        renamed = self.client.patch(row_url, {"name": "Principal Developer"}, format="json")
        self.assertEqual(renamed.data["name"], "Principal Developer")
        archived = self.client.patch(row_url, {"is_active": False}, format="json")
        self.assertFalse(archived.data["is_active"])
        self.assertEqual(self.client.get(self.url).data, [])
        self.assertEqual(len(self.client.get(self.url+"?include_archived=1").data), 1)
        restored = self.client.patch(row_url, {"is_active": True}, format="json")
        self.assertTrue(restored.data["is_active"])

    def test_members_read_active_choices_but_cannot_manage_and_other_workspace_isolated(self):
        active = WorkspaceDesignation.objects.create(workspace=self.workspace,name="Developer")
        WorkspaceDesignation.objects.create(workspace=self.workspace,name="Old role",is_active=False)
        external = WorkspaceDesignation.objects.create(workspace=self.member.owned_workspaces.get(),name="Private title")
        self.assertEqual(self.client.patch(f"{self.url}{external.id}/",{"name":"Mutated"},format="json").status_code,404)
        self.client.force_authenticate(self.member)
        self.assertEqual([row["name"] for row in self.client.get(self.url).data],["Developer"])
        self.assertEqual(self.client.get(self.url+"?include_archived=1").status_code,403)
        self.assertEqual(self.client.post(self.url,{"name":"Unauthorized"},format="json").status_code,403)
        self.assertEqual(self.client.patch(f"{self.url}{active.id}/",{"is_active":False},format="json").status_code,403)

    def test_assigning_designation_preserves_access_and_rename_keeps_title(self):
        row=WorkspaceDesignation.objects.create(workspace=self.workspace,name="Developer")
        member_url=f"{self.path}/members/{self.membership.id}/"
        foreign=WorkspaceDesignation.objects.create(workspace=self.member.owned_workspaces.get(),name="External")
        self.assertEqual(self.client.patch(member_url,{"designation_id":str(foreign.id)},format="json").status_code,400)
        saved=self.client.patch(member_url,{"designation_id":str(row.id)},format="json")
        self.assertEqual(saved.status_code,200,saved.data)
        self.client.patch(f"{self.url}{row.id}/",{"name":"Renamed","is_active":False},format="json")
        self.membership.refresh_from_db()
        self.assertEqual(self.membership.job_title,"Developer")
        self.assertEqual(self.membership.role,"MEMBER")
        self.assertIsNone(self.membership.custom_role_id)
        self.assertEqual(self.client.patch(member_url,{"designation_id":str(row.id)},format="json").status_code,400)
        self.assertEqual(self.client.patch(member_url,{"designation_id":None},format="json").status_code,200)
        self.membership.refresh_from_db()
        self.assertEqual(self.membership.job_title,"")

    def test_invitation_checks_active_catalog_and_snapshots_canonical_label(self):
        row=WorkspaceDesignation.objects.create(workspace=self.workspace,name="Canonical Title")
        profile={"full_name":"Recipient Name","mobile":"+91 98765 00004","designation":"Ignored",
                 "designation_id":str(row.id)}
        invited=self.client.post(f"{self.path}/member-invitations/",{"email":"catalog-user@example.test","role":"MEMBER","profile":profile},format="json")
        self.assertEqual(invited.status_code,201,invited.data)
        token=mail.outbox[-1].body.partition("#invite=")[2].splitlines()[0]
        row.is_active=False
        row.save(update_fields=["is_active"])
        bad=self.client.post(f"{self.path}/member-invitations/",{"email":"catalog-bad@example.test","role":"MEMBER","profile":profile},format="json")
        self.assertEqual(bad.status_code,400,bad.data)
        result=self.client.post("/api/v1/workspaces/join/",{"token":token,"password":"Secure-Setup-41918!","password_confirm":"Secure-Setup-41918!"},format="json")
        self.assertEqual(result.status_code,201,result.data)
        self.assertEqual(self.workspace.memberships.get(user__email="catalog-user@example.test").job_title,"Canonical Title")
