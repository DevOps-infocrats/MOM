"""Add missing directory memberships without changing existing records.

Install as backend/apps/authentication/management/commands/member_upgrade.py.
Run with --help for usage. Preview is the default; --apply also requires --actor.
"""
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.db.models import Q

from apps.workspaces.audit import record_audit
from apps.workspaces.models import WORKSPACE_PERMISSION_KEYS, Workspace, WorkspaceMembership
from apps.workspaces.portal_access import is_portal_admin_user


DIRECTORY_PERMISSIONS = {"use_teams", "show_teams", "show_members"}


def workspace_for(value):
    try:
        return Workspace.objects.get(Q(slug__iexact=value.strip()) | Q(name__iexact=value.strip()))
    except (Workspace.DoesNotExist, Workspace.MultipleObjectsReturned):
        raise CommandError("Use a unique workspace slug or exact workspace name.") from None


def normalized(value):
    return (value or "").strip().casefold()


class Command(BaseCommand):
    help = "Copy eligible members to another workspace for directory access. Preview by default."

    def add_arguments(self, parser):
        parser.add_argument("--source", required=True, help="Source workspace slug or exact name")
        parser.add_argument("--destination", required=True, help="Destination workspace slug or exact name")
        parser.add_argument("--apply", action="store_true", help="Save additions; otherwise preview only")
        parser.add_argument("--actor", help="Authorizing Portal Admin's sign-in email (required with --apply)")

    @transaction.atomic
    def handle(self, *args, **options):
        source = workspace_for(options["source"])
        destination = workspace_for(options["destination"])
        if source.pk == destination.pk:
            raise CommandError("Source and destination must be different workspaces.")
        apply = options["apply"]
        actor = None
        if apply:
            if not options["actor"]:
                raise CommandError("--apply requires --actor for audit attribution.")
            User = get_user_model()
            try:
                actor = User.objects.get(email__iexact=options["actor"].strip(), is_active=True)
            except (User.DoesNotExist, User.MultipleObjectsReturned):
                raise CommandError("Use a unique active Portal Admin sign-in email.") from None
            if not is_portal_admin_user(actor):
                raise CommandError("The audit actor must be a Portal Admin.")
            list(Workspace.objects.select_for_update().filter(pk__in=(source.pk, destination.pk)).order_by("pk"))

        source_rows = list(source.memberships.select_related("user").order_by("user__email", "pk"))
        dest_rows = destination.memberships.select_related("user")
        if apply:
            dest_rows = dest_rows.select_for_update(of=("self",))
        dest_users = set()
        dest_emails = set()
        dest_employee_ids = set()
        for row in dest_rows:
            dest_users.add(row.user_id)
            dest_emails.update(filter(None, (normalized(row.user.email), normalized(row.contact_email))))
            if employee_id := normalized(row.employee_id):
                dest_employee_ids.add(employee_id)

        # Reserve the source aliases for accounts already represented in the destination.
        # This also makes a repeat run keep the same winner for collisions within the source.
        for row in source_rows:
            if row.user_id in dest_users:
                if alias := normalized(row.contact_email):
                    dest_emails.add(alias)
                if employee_id := normalized(row.employee_id):
                    dest_employee_ids.add(employee_id)

        additions = unchanged = skipped = conflicts = 0
        permissions = {key: key in DIRECTORY_PERMISSIONS for key in WORKSPACE_PERMISSION_KEYS}
        self.stdout.write(f"{source.name} [{source.slug}] -> {destination.name} [{destination.slug}]")
        for row in source_rows:
            user = row.user
            if user.pk in dest_users:
                unchanged += 1
                self.stdout.write(f"KEEP {user.email}: existing destination membership unchanged.")
                continue
            if (row.state != WorkspaceMembership.State.ACTIVE or row.portal_admin_anchor
                    or row.access_scope or row.access_scope_id or not user.is_active
                    or user.is_staff or is_portal_admin_user(user)):
                skipped += 1
                continue
            emails = {normalized(user.email), normalized(row.contact_email)} - {""}
            employee_id = normalized(row.employee_id)
            if emails & dest_emails or (employee_id and employee_id in dest_employee_ids):
                conflicts += 1
                self.stdout.write(f"REVIEW {user.email}: email or employee ID collision; kept existing record.")
                continue
            if apply:
                member, created = WorkspaceMembership.objects.get_or_create(
                    workspace=destination, user=user, defaults={
                        "role": WorkspaceMembership.Role.MEMBER,
                        "state": WorkspaceMembership.State.ACTIVE,
                        "permission_overrides": permissions,
                    },
                )
                if not created:
                    raise CommandError("Destination changed during the operation. No additions saved; rerun preview.")
                record_audit(None, destination, "workspace.directory_member_granted", "membership", member.pk, {
                    "user_id": str(user.pk),
                    "role": member.role,
                    "source": "member_upgrade",
                    "source_workspace_id": str(source.pk),
                }, actor=actor)
            additions += 1
            dest_users.add(user.pk)
            dest_emails.update(emails)
            if employee_id:
                dest_employee_ids.add(employee_id)
            self.stdout.write(f"{'ADD' if apply else 'WOULD ADD'} {user.email}: Member with Teams directory access.")

        self.stdout.write(
            f"{'Added' if apply else 'Would add'}: {additions}; existing kept: {unchanged}; "
            f"conflicts for review: {conflicts}; ineligible skipped: {skipped}."
        )
        if not apply:
            self.stdout.write("Preview only: no changes made.")