import os
import sys
from getpass import getpass

from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.utils.text import slugify

from apps.workspaces.models import Workspace, WorkspaceMembership
from apps.workspaces.role_presets import ensure_preset_roles


class Command(BaseCommand):
    help = "Safely initialize a portal administrator workspace and its operational role presets."
    requires_migrations_checks = True

    def add_arguments(self, parser):
        parser.add_argument("--email", help="Required unless WORKBOARD_SEED_ADMIN_EMAIL is set.")
        parser.add_argument("--no-input", "--noinput", action="store_false", dest="interactive", default=True)

    def handle(self, *args, **options):
        email = (options["email"] or os.environ.get("WORKBOARD_SEED_ADMIN_EMAIL", "")).strip().lower()
        if not email:
            raise CommandError("Provide an explicit admin email with --email or WORKBOARD_SEED_ADMIN_EMAIL.")
        try:
            validate_email(email)
        except ValidationError:
            raise CommandError("Provide a valid admin email address.") from None

        try:
            admin_created, workspace_count = self.seed(email, options["interactive"])
        except IntegrityError:
            raise CommandError("Setup conflicted with an existing record. No changes were applied. Review the account and run again.") from None

        action = "Created portal admin" if admin_created else "Kept existing portal admin and password"
        self.stdout.write(self.style.SUCCESS(
            f"{action}. Confirmed owner access and role presets in {workspace_count} owned workspace(s)."
        ))

    @transaction.atomic
    def seed(self, email, interactive):
        users = get_user_model()
        matches = list(users.objects.select_for_update().filter(email__iexact=email)[:2])
        if len(matches) > 1:
            raise CommandError("Multiple accounts use this email. Resolve the ambiguity before seeding.")

        created = not matches
        if created:
            full_name = "Portal Admin"
            password = self.read_password(interactive)
            try:
                validate_password(password, users(email=email, full_name=full_name))
            except ValidationError as error:
                raise CommandError("Admin password did not meet the password policy: " + " ".join(error.messages)) from None
            admin = users.objects.create_superuser(email=email, password=password, full_name=full_name)
        else:
            admin = matches[0]
            if not (
                admin.is_active
                and admin.is_staff
                and admin.is_superuser
                and admin.role == users.Role.ADMIN
                and not admin.password_setup_required
                and admin.has_usable_password()
            ):
                raise CommandError("An existing account at that email is not a ready portal administrator. No account changes were made.")

        workspaces = list(Workspace.objects.select_for_update().filter(owner=admin))
        if not workspaces:
            # The user-created signal normally provisions this automatically.
            base = slugify(email.split("@", 1)[0])[:120] or "workspace"
            slug = base
            suffix = 2
            while Workspace.objects.filter(slug=slug).exists():
                slug = f"{base}-{suffix}"
                suffix += 1
            workspaces = [Workspace.objects.create(
                name=f"{admin.full_name[:105] or 'Portal Admin'}'s Workspace",
                slug=slug,
                owner=admin,
            )]

        for workspace in workspaces:
            membership, _ = WorkspaceMembership.objects.get_or_create(
                workspace=workspace, user=admin,
                defaults={"role": WorkspaceMembership.Role.OWNER},
            )
            if membership.role != WorkspaceMembership.Role.OWNER or membership.state != WorkspaceMembership.State.ACTIVE:
                raise CommandError("The portal admin has inconsistent owner membership. No access was changed; review the membership before rerunning.")
            ensure_preset_roles(workspace.pk, using=workspace._state.db)
        return created, len(workspaces)

    @staticmethod
    def read_password(interactive):
        password = os.environ.get("WORKBOARD_SEED_ADMIN_PASSWORD")
        if password:
            return password
        if not interactive or not sys.stdin.isatty():
            raise CommandError("Set WORKBOARD_SEED_ADMIN_PASSWORD securely or run interactively for a hidden password prompt.")
        password = getpass("New portal admin password: ")
        confirmation = getpass("Confirm portal admin password: ")
        if not password or password != confirmation:
            raise CommandError("Passwords were empty or did not match.")
        return password
