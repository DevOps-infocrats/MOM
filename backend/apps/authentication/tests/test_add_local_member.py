from io import StringIO
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase

from apps.authentication.management.commands.add_local_member import Command
from apps.workspaces.models import Workspace, WorkspaceMembership


class AddLocalMemberTests(TestCase):
    def setUp(self):
        owner = get_user_model().objects.create_user("owner@example.test", full_name="Owner")
        self.workspace = Workspace.objects.get(owner=owner)
        guard = patch.object(Command, "require_local_restore")
        guard.start()
        self.addCleanup(guard.stop)

    def run_command(self, *args):
        return call_command(
            "add_local_member", "--workspace", self.workspace.name,
            "--email", "member@example.test", "--name", "Example Member",
            "--employee-id", "00901", "--phone", "8000000000", *args,
            stdout=StringIO(),
        )

    @patch.object(Command, "prompt_password", return_value="Local-Only-Test!")
    def test_create_and_repeat_keeps_password_by_default(self, prompt):
        self.run_command()
        self.run_command()
        user = get_user_model().objects.get(email="member@example.test")
        member = WorkspaceMembership.objects.get(workspace=self.workspace, user=user)
        self.assertEqual((member.role, member.employee_id, member.phone_number),
                         ("MEMBER", "00901", "8000000000"))
        self.assertEqual(member.contact_email, user.email)
        self.assertTrue(user.check_password("Local-Only-Test!"))
        prompt.assert_called_once()

    @patch.object(Command, "prompt_password", return_value="Local-Only-Test!")
    def test_directory_conflict_does_not_create_account(self, _prompt):
        other = get_user_model().objects.create_user("other@example.test", full_name="Other")
        WorkspaceMembership.objects.create(workspace=self.workspace, user=other, employee_id="00901")
        with self.assertRaisesMessage(CommandError, "belongs to another login"):
            self.run_command()
        self.assertFalse(get_user_model().objects.filter(email="member@example.test").exists())

    @patch.object(Command, "prompt_password", return_value="Local-Only-Test!")
    def test_explicit_password_reset_keeps_existing_workspace_role(self, _prompt):
        user = get_user_model().objects.create_user(
            "member@example.test", full_name="Example Member", password="Old-Local-Test!"
        )
        member = WorkspaceMembership.objects.create(workspace=self.workspace, user=user, role="ADMIN")
        self.run_command("--reset-existing-password")
        user.refresh_from_db()
        member.refresh_from_db()
        self.assertTrue(user.check_password("Local-Only-Test!"))
        self.assertEqual(member.role, "ADMIN")
