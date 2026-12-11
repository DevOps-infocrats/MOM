from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.workspaces.audit import record_audit
from apps.workspaces.models import WORKSPACE_PERMISSION_KEYS, Workspace, WorkspaceMembership
from apps.workspaces.portal_access import is_portal_admin_user


DIRECTORY_PERMISSIONS = {"use_teams", "show_teams", "show_members"}


class Command(BaseCommand):
    help = (
        "Preview or add an existing account to selected workspaces as a Member "
        "with Teams directory access. Existing memberships are never modified."
    )

    def add_arguments(self, parser):
        parser.add_argument("--email", required=True, help="Existing user's sign-in email")
        scope = parser.add_mutually_exclusive_group(required=True)
        scope.add_argument("--workspace", action="append", metavar="SLUG", help="Workspace slug; repeat as needed")
        scope.add_argument("--all-workspaces", action="store_true", help="Include every currently existing workspace")
        parser.add_argument("--apply", action="store_true", help="Write changes (default: preview only)")
        parser.add_argument("--actor", help="Existing Portal Admin sign-in email for audit attribution; required with --apply")

    @staticmethod
    def account(email, *, lock=False):
        users = get_user_model().objects
        if lock:
            users = users.select_for_update()
        try:
            return users.get(email__iexact=email.strip(), is_active=True)
        except (users.model.DoesNotExist, users.model.MultipleObjectsReturned):
            raise CommandError("Enter the sign-in email of exactly one active account.") from None

    @transaction.atomic
    def handle(self, *args, **options):
        apply = options["apply"]
        if apply and not options["actor"]:
            raise CommandError("--apply requires --actor with the authorizing Portal Admin's sign-in email.")
        actor = self.account(options["actor"]) if apply else None
        if apply and not is_portal_admin_user(actor):
            raise CommandError("The audit actor must be an active Portal Admin.")

        target = self.account(options["email"], lock=apply)
        if is_portal_admin_user(target) or target.is_staff:
            raise CommandError("This command is for ordinary accounts, not Portal Admins or staff.")

        workspaces = Workspace.objects.order_by("slug")
        requested = set(options["workspace"] or [])
        if requested:
            workspaces = workspaces.filter(slug__in=requested)
        workspaces = list(workspaces)
        if requested.difference(row.slug for row in workspaces):
            raise CommandError("Unknown workspace slug; no changes made.")
        if not workspaces:
            raise CommandError("No workspaces matched; no changes made.")

        current = {
            m.workspace_id: m
            for m in WorkspaceMembership.objects.filter(user=target, workspace__in=workspaces)
            .select_related("custom_role")
        }
        overrides = {key: key in DIRECTORY_PERMISSIONS for key in WORKSPACE_PERMISSION_KEYS}
        created = unchanged = restricted = 0
        for workspace in workspaces:
            member = current.get(workspace.pk)
            if member:
                if (member.state != WorkspaceMembership.State.ACTIVE or member.portal_admin_anchor
                        or member.access_scope or member.access_scope_id
                        or member.work_role == "DEVELOPER"
                        or not all(member.has_permission(key) for key in DIRECTORY_PERMISSIONS)):
                    restricted += 1
                    self.stdout.write(f"REVIEW {workspace.slug}: existing restricted membership left unchanged.")
                else:
                    unchanged += 1
                    self.stdout.write(f"KEEP {workspace.slug}: existing {member.role} membership left unchanged.")
                continue
            if apply:
                member, was_created = WorkspaceMembership.objects.get_or_create(
                    user=target, workspace=workspace, defaults={
                        "role": WorkspaceMembership.Role.MEMBER,
                        "state": WorkspaceMembership.State.ACTIVE,
                        "permission_overrides": overrides,
                    },
                )
                if not was_created:
                    raise CommandError("A membership changed concurrently. No grants were saved; run a new preview.")
                record_audit(None, workspace, "workspace.directory_member_granted", "membership", member.pk, {
                    "user_id": str(target.pk),
                    "role": member.role,
                    "source": "grant_workspace_directory_access",
                }, actor=actor)
            created += 1
            self.stdout.write(f"{'ADDED' if apply else 'WOULD ADD'} {workspace.slug}: Member with Teams directory access.")

        action = "added" if apply else "would add"
        self.stdout.write(f"{action}: {created}; unchanged: {unchanged}; review: {restricted}.")
        if not apply:
            self.stdout.write("Preview only. No changes were made.")