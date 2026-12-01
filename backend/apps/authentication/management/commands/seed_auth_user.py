import secrets

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError


class Command(BaseCommand):
    help = "Create or update the local authentication demo administrator."

    def add_arguments(self, parser):
        parser.add_argument("--email", default=getattr(settings, "SEED_ADMIN_EMAIL", "admin@local.test"))
        parser.add_argument("--password", default=getattr(settings, "SEED_ADMIN_PASSWORD", ""))

    def handle(self, *args, **options):
        email = options["email"].strip().lower()
        password = options["password"]
        if password and len(password) < 10:
            raise CommandError("The seed password must contain at least 10 characters.")
        user_model = get_user_model()
        user, created = user_model.objects.get_or_create(
            email=email,
            defaults={"full_name": "Portal Admin", "role": user_model.Role.ADMIN, "is_staff": True, "is_superuser": True},
        )
        if not password and not created:
            self.stdout.write(self.style.SUCCESS(f"Admin account already exists: {email}"))
            self.stdout.write("No password was changed. Set SEED_ADMIN_PASSWORD to rotate it deliberately.")
            return
        if not password:
            password = secrets.token_urlsafe(18)
        user.full_name = user.full_name or "Portal Admin"
        user.role = user_model.Role.ADMIN
        user.is_staff = True
        user.is_superuser = True
        user.is_active = True
        user.set_password(password)
        user.save()
        action = "Created" if created else "Updated"
        self.stdout.write(self.style.SUCCESS(f"{action} local admin account: {email}"))
        if options["password"]:
            self.stdout.write("Password was read from the local environment file.")
        else:
            self.stdout.write(f"One-time generated password: {password}")
