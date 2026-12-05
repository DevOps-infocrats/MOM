import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True

    dependencies = [migrations.swappable_dependency(settings.AUTH_USER_MODEL)]

    operations = [
        migrations.CreateModel(
            name="OAuthApplicationConfiguration",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("provider", models.CharField(choices=[("microsoft", "Microsoft Teams"), ("google-calendar", "Google Calendar"), ("zoom", "Zoom")], max_length=24, unique=True)),
                ("client_id", models.CharField(blank=True, max_length=255)),
                ("client_secret_ciphertext", models.TextField(blank=True)),
                ("tenant_id", models.CharField(blank=True, max_length=255)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("updated_by", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="updated_oauth_application_configurations", to=settings.AUTH_USER_MODEL)),
            ],
            options={"ordering": ("provider",)},
        ),
        migrations.CreateModel(
            name="PortalEmailConfiguration",
            fields=[
                ("id", models.PositiveSmallIntegerField(default=1, editable=False, primary_key=True, serialize=False)),
                ("host", models.CharField(max_length=255)),
                ("port", models.PositiveSmallIntegerField(default=587)),
                ("username", models.CharField(blank=True, max_length=255)),
                ("password_ciphertext", models.TextField(blank=True)),
                ("use_tls", models.BooleanField(default=True)),
                ("use_ssl", models.BooleanField(default=False)),
                ("from_email", models.CharField(max_length=255)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("updated_by", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="updated_portal_email_configurations", to=settings.AUTH_USER_MODEL)),
            ],
            options={"verbose_name": "Portal email configuration"},
        ),
        migrations.CreateModel(
            name="PortalSettingsAuditEvent",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("category", models.CharField(max_length=32)),
                ("action", models.CharField(max_length=32)),
                ("changed_fields", models.JSONField(blank=True, default=list)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("actor", models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="portal_settings_audit_events", to=settings.AUTH_USER_MODEL)),
            ],
            options={"ordering": ("-created_at",)},
        ),
        migrations.AddIndex(
            model_name="portalsettingsauditevent",
            index=models.Index(fields=["category", "-created_at"], name="portal_settings_audit_idx"),
        ),
    ]
