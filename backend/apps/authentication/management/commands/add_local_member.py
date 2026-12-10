import sys
from getpass import getpass

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from django.core.validators import validate_email
from django.db import connection, transaction
from django.db.models import Q

from apps.workspaces.models import Workspace, WorkspaceMembership


class Command(BaseCommand):
    help = "Add or update a member in the restored local Workday database. No email is sent."

    def add_arguments(self, parser):
        parser.add_argument("--workspace", required=True, help="Exact workspace name")
        parser.add_argument("--email", required=True, help="Account sign-in email")
        parser.add_argument("--name", required=True, help="Member's full name")
        parser.add_argument("--employee-id")
        parser.add_argument("--phone")
        parser.add_argument("--password", help="Temporary local sign-in password")
        parser.add_argument("--reset-existing-password", action="store_true",
                            help="Change an existing non-admin account’s local sign-in password")

    def require_local_restore(self):
        if connection.settings_dict["HOST"] not in {"127.0.0.1", "localhost", "::1", "db"}:
            raise CommandError("This command only runs against local/Docker PostgreSQL.")
        if connection.settings_dict["NAME"] not in {"workday_seed_20261210", "workboard"}:
            raise CommandError(f"Unexpected database: {connection.settings_dict['NAME']}")

    def get_password(self, cli_password):
        if cli_password is not None:
            if len(cli_password) < 8:
                raise CommandError("Use at least eight characters for the password.")
            return cli_password
        if not sys.stdin.isatty():
            raise CommandError("Run in an interactive terminal or pass --password.")
        password = getpass("Temporary local login password: ")
        if len(password) < 8 or password != getpass("Confirm password: "):
            raise CommandError("Use at least eight characters and enter the same password twice.")
        return password

    def handle(self, *args, **options):
        self.require_local_restore()
        email = options["email"].strip().lower()
        name = options["name"].strip()
        try:
            validate_email(email)
        except ValidationError:
            raise CommandError("Enter a valid sign-in email.") from None
        if not name or len(name) > WorkspaceMembership._meta.get_field("directory_name").max_length:
            raise CommandError("Enter a valid full name.")

        User = get_user_model()
        accounts = User.objects.filter(email__iexact=email)
        if accounts.count() > 1:
            raise CommandError("Multiple accounts match this email; no changes made.")
        initial_user = accounts.first()
        reset = options["reset_existing_password"]
        if initial_user and reset and (
            initial_user.is_staff or initial_user.is_superuser or initial_user.role == "ADMIN"
        ):
            raise CommandError("This member command cannot reset a portal administrator’s password.")
        password = self.get_password(options["password"]) if reset or initial_user is None else None

        with transaction.atomic():
            try:
                workspace = Workspace.objects.select_for_update().get(name=options["workspace"])
            except (Workspace.DoesNotExist, Workspace.MultipleObjectsReturned):
                raise CommandError("Provide the exact name of one workspace.") from None

            user = accounts.select_for_update().first()
            if (user.pk if user else None) != (initial_user.pk if initial_user else None):
                raise CommandError("The account changed while preparing the update. Run the command again.")
            if user and not user.is_active:
                raise CommandError("The matching account is inactive; no changes made.")

            members = WorkspaceMembership.objects.filter(workspace=workspace)
            details = Q(contact_email__iexact=email)
            employee_id = options["employee_id"]
            if employee_id:
                details |= Q(employee_id=employee_id.strip())
            conflicts = members.filter(details)
            if user:
                conflicts = conflicts.exclude(user=user)
            if conflicts.exists():
                raise CommandError("The employee ID or directory email belongs to another login.")

            created = user is None
            if created:
                user = User.objects.create_user(email=email, full_name=name, password=password)
            member, _ = WorkspaceMembership.objects.get_or_create(workspace=workspace, user=user, defaults={"role": "MEMBER"})
            if member.state != "ACTIVE":
                raise CommandError("The workspace membership is inactive; no changes made.")
            if not created and reset:
                if user.is_staff or user.is_superuser or user.role == "ADMIN":
                    raise CommandError("This member command cannot reset a portal administrator’s password.")
                user.set_password(password)
                user.password_setup_required = False
                user.password_setup_expires_at = None
                user.save(update_fields=["password", "password_setup_required", "password_setup_expires_at"])

            member.directory_name = name
            member.contact_email = email
            for arg, field in (("employee_id", "employee_id"), ("phone", "phone_number")):
                if options[arg] is not None:
                    setattr(member, field, options[arg].strip())
            try:
                member.full_clean()
            except ValidationError as exc:
                raise CommandError("; ".join(exc.messages)) from None
            member.save()

        result = "Password set." if password is not None else "Existing password unchanged."
        self.stdout.write(self.style.SUCCESS(f"Local workspace member ready: {user.email}. {result}"))
