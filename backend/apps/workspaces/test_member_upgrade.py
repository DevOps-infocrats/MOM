from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from rest_framework.test import APITestCase

from .models import AuditEvent, WorkspaceMembership


class MemberUpgradeTests(APITestCase):
    def setUp(self):
        self.User = get_user_model()
        self.admin = self.User.objects.create_superuser("bulk-admin@example.test", "fixture-only-password")
        self.owner = self.User.objects.create_user("bulk-owner@example.test", "fixture-only-password")
        self.source = self.admin.owned_workspaces.get()
        self.destination = self.owner.owned_workspaces.get()

    def add_source(self, name, **kwargs):
        user = self.User.objects.create_user(f"{name}@example.test", "fixture-only-password")
        row = WorkspaceMembership.objects.create(workspace=self.source, user=user, **kwargs)
        return user, row

    def run_copy(self, *args):
        out = StringIO()
        call_command("member_upgrade", "--source", self.source.slug, "--destination", self.destination.slug,
                     *args, stdout=out)
        return out.getvalue()

    def apply_copy(self):
        return self.run_copy("--apply", "--actor", self.admin.email)

    def test_preview_does_not_write_and_apply_is_idempotent(self):
        user, row = self.add_source("bulk-incoming", role="ADMIN", phone_number="5550111")
        self.assertIn("WOULD ADD", self.run_copy())
        self.assertFalse(self.destination.memberships.filter(user=user).exists())
        self.apply_copy()
        self.apply_copy()
        member = self.destination.memberships.get(user=user)
        self.assertEqual(member.role, "MEMBER")
        self.assertEqual(member.phone_number, "")
        self.assertTrue(member.has_permission("use_teams"))
        self.assertFalse(member.has_permission("manage_members"))
        self.assertFalse(member.has_permission("use_tasks"))
        self.assertEqual(AuditEvent.objects.filter(workspace=self.destination, actor=self.admin,
            action="workspace.directory_member_granted").count(), 1)
        self.client.force_authenticate(self.owner)
        response = self.client.get(f"/api/v1/workspaces/{self.destination.pk}/members/")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIn(str(member.pk), {item["id"] for item in response.data})
        row.refresh_from_db()
        self.assertEqual(row.role, "ADMIN")

    def test_existing_destination_and_collisions_are_preserved(self):
        existing, _ = self.add_source("bulk-existing")
        preserved = WorkspaceMembership.objects.create(workspace=self.destination, user=existing,
            role="ADMIN", state="SUSPENDED", employee_id="emp-42")
        collision, _ = self.add_source("bulk-collision", employee_id="EMP-42")
        other, _ = self.add_source("bulk-email-collision", contact_email=existing.email.upper())
        self.assertIn("conflicts for review: 2", self.apply_copy())
        preserved.refresh_from_db()
        self.assertEqual((preserved.role, preserved.state, preserved.employee_id), ("ADMIN", "SUSPENDED", "emp-42"))
        self.assertFalse(self.destination.memberships.filter(user__in=(collision, other)).exists())

    def test_duplicate_source_alias_keeps_one_across_repeated_runs(self):
        first, _ = self.add_source("bulk-alpha", contact_email="shared@example.test")
        second, _ = self.add_source("bulk-beta", contact_email="SHARED@example.test")
        self.assertIn("conflicts for review: 1", self.apply_copy())
        self.assertIn("conflicts for review: 1", self.apply_copy())
        self.assertTrue(self.destination.memberships.filter(user=first).exists())
        self.assertFalse(self.destination.memberships.filter(user=second).exists())

    def test_restricted_members_are_skipped_and_apply_requires_portal_admin(self):
        inactive, _ = self.add_source("bulk-suspended", state="SUSPENDED")
        scoped, _ = self.add_source("bulk-scoped", access_scope="PORTFOLIO")
        with self.assertRaises(CommandError):
            self.run_copy("--apply", "--actor", self.owner.email)
        self.apply_copy()
        self.assertFalse(self.destination.memberships.filter(user__in=(inactive, scoped, self.admin)).exists())