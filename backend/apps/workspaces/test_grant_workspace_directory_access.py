from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from rest_framework.test import APITestCase

from .models import AuditEvent, WorkspaceMembership


class GrantWorkspaceDirectoryAccessTests(APITestCase):
    def setUp(self):
        User = get_user_model()
        self.admin = User.objects.create_superuser(email="portal-admin@example.test", password="fixture-only-password")
        self.owner = User.objects.create_user(email="workspace-owner@example.test", password="fixture-only-password")
        self.target = User.objects.create_user(email="directory-reader@example.test", password="fixture-only-password")
        self.workspace = self.owner.owned_workspaces.get()
        self.members = WorkspaceMembership.objects.filter(workspace=self.workspace, user=self.target)

    def run_command(self, *args, email=None):
        out = StringIO()
        call_command("grant_workspace_directory_access", "--email", email or self.target.email, *args, stdout=out)
        return out.getvalue()

    def apply(self, *args):
        return self.run_command(*args, "--apply", "--actor", self.admin.email)

    def test_preview_requires_explicit_selection_and_does_not_write(self):
        self.assertIn("WOULD ADD", self.run_command("--workspace", self.workspace.slug))
        self.assertFalse(self.members.exists())

    def test_apply_is_idempotent_and_directory_is_visible_without_admin(self):
        self.apply("--workspace", self.workspace.slug)
        self.apply("--workspace", self.workspace.slug)
        member = self.members.get()
        self.assertEqual(member.role, WorkspaceMembership.Role.MEMBER)
        self.assertTrue(member.has_permission("use_teams"))
        for permission in ("manage_members", "manage_workspace", "manage_teams", "use_tasks"):
            self.assertFalse(member.has_permission(permission))
        self.assertEqual(AuditEvent.objects.filter(workspace=self.workspace, actor=self.admin,
            action="workspace.directory_member_granted").count(), 1)
        self.client.force_authenticate(self.target)
        response = self.client.get(f"/api/v1/workspaces/{self.workspace.pk}/members/")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(len(response.data), 2)
        response = self.client.post(f"/api/v1/workspaces/{self.workspace.pk}/members/manual/", {}, format="json")
        self.assertEqual(response.status_code, 403, response.data)

    def test_all_workspaces_preserves_suspension_and_existing_roles(self):
        member = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.target,
            state=WorkspaceMembership.State.SUSPENDED)
        own = self.target.owned_workspaces.get().memberships.get(user=self.target)
        self.assertIn(f"REVIEW {self.workspace.slug}", self.apply("--all-workspaces"))
        member.refresh_from_db()
        own.refresh_from_db()
        self.assertEqual(member.state, WorkspaceMembership.State.SUSPENDED)
        self.assertEqual(own.role, WorkspaceMembership.Role.OWNER)

    def test_unknown_workspace_and_non_admin_actor_are_rejected(self):
        with self.assertRaises(CommandError):
            self.apply("--workspace", self.workspace.slug, "--workspace", "nonexistent-slug")
        with self.assertRaises(CommandError):
            self.run_command("--workspace", self.workspace.slug, "--apply", "--actor", self.owner.email)
        self.assertFalse(self.members.exists())