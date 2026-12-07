from io import StringIO
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase

from apps.workspaces.models import WorkspaceMembership, WorkspaceRole


class SeedWorkboardTests(TestCase):
    email = "bootstrap@example.test"
    password = "Test-only-key-Not4LocalUse"

    def seed(self, email=None):
        stdout = StringIO()
        options = {"interactive": False, "stdout": stdout}
        if email is not None:
            options["email"] = email
        call_command("seed_workboard", **options)
        return stdout.getvalue()

    def test_creates_admin_workspace_and_role_presets_without_logging_password(self):
        with patch.dict("os.environ", {
            "WORKBOARD_SEED_ADMIN_EMAIL": "  BOOTSTRAP@example.test  ",
            "WORKBOARD_SEED_ADMIN_PASSWORD": self.password,
        }):
            output = self.seed()
        users = get_user_model()
        admin = users.objects.get(email=self.email)
        self.assertTrue(admin.is_superuser and admin.is_staff and admin.is_active)
        self.assertEqual(admin.role, users.Role.ADMIN)
        self.assertTrue(admin.check_password(self.password))
        self.assertNotIn(self.password, output)
        workspace = admin.owned_workspaces.get()
        member = workspace.memberships.get(user=admin)
        self.assertEqual(member.role, WorkspaceMembership.Role.OWNER)
        self.assertEqual(member.state, WorkspaceMembership.State.ACTIVE)
        self.assertEqual(set(workspace.roles.values_list("preset", flat=True)), set(WorkspaceRole.Preset.values))
        self.assertTrue(workspace.roles.get(preset="MANAGEMENT").permissions["manage_roles"])
        self.assertFalse(workspace.roles.get(preset="BUSINESS_ANALYST").permissions["manage_roles"])

    def test_rerunning_preserves_password_workspace_and_memberships(self):
        users = get_user_model()
        admin = users.objects.create_superuser(self.email, self.password, full_name="Existing Administrator")
        workspace = admin.owned_workspaces.get()
        workspace.roles.filter(preset="MANAGEMENT").delete()
        original_hash = admin.password
        with patch.dict("os.environ", {"WORKBOARD_SEED_ADMIN_PASSWORD": "Replacement-not-requested"}):
            self.seed(self.email)
        with patch.dict("os.environ", {"WORKBOARD_SEED_ADMIN_PASSWORD": ""}):
            self.seed(self.email)
        admin.refresh_from_db()
        self.assertEqual(admin.password, original_hash)
        self.assertEqual(admin.full_name, "Existing Administrator")
        self.assertEqual(admin.owned_workspaces.count(), 1)
        self.assertEqual(workspace.memberships.count(), 1)
        self.assertEqual(workspace.roles.count(), len(WorkspaceRole.Preset.values))

    def test_refuses_to_elevate_existing_non_admin(self):
        member = get_user_model().objects.create_user(self.email, self.password, full_name="Member")
        with patch.dict("os.environ", {"WORKBOARD_SEED_ADMIN_PASSWORD": self.password}):
            with self.assertRaisesMessage(CommandError, "not a ready portal administrator"):
                self.seed(self.email)
        member.refresh_from_db()
        self.assertFalse(member.is_superuser or member.is_staff)
        self.assertEqual(member.role, member.Role.MEMBER)

    def test_missing_email_missing_password_and_weak_password_do_not_create_accounts(self):
        with patch.dict("os.environ", {"WORKBOARD_SEED_ADMIN_EMAIL": "", "WORKBOARD_SEED_ADMIN_PASSWORD": ""}):
            with self.assertRaisesMessage(CommandError, "explicit admin email"):
                self.seed()
            with self.assertRaisesMessage(CommandError, "valid admin email"):
                self.seed("not-an-email")
            with self.assertRaisesMessage(CommandError, "hidden password prompt"):
                self.seed(self.email)
        with patch.dict("os.environ", {"WORKBOARD_SEED_ADMIN_PASSWORD": "123456"}):
            with self.assertRaisesMessage(CommandError, "password policy"):
                self.seed(self.email)
        self.assertFalse(get_user_model().objects.filter(email=self.email).exists())

    def test_refuses_to_reactivate_existing_suspended_owner_membership(self):
        admin = get_user_model().objects.create_superuser(self.email, self.password, full_name="Existing Administrator")
        member = admin.workspace_memberships.get()
        member.state = WorkspaceMembership.State.SUSPENDED
        member.save(update_fields=("state",))
        with self.assertRaisesMessage(CommandError, "inconsistent owner membership"):
            self.seed(self.email)
        member.refresh_from_db()
        self.assertEqual(member.state, WorkspaceMembership.State.SUSPENDED)
