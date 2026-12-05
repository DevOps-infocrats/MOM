# Generated manually for the provider-neutral OAuth connection layer.
import uuid

from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


def copy_existing_connections(apps, schema_editor):
    Connection = apps.get_model("home", "IntegrationConnection")
    Teams = apps.get_model("home", "MicrosoftTeamsConnection")
    Zoom = apps.get_model("home", "ZoomConnection")
    for row in Teams.objects.all().iterator():
        Connection.objects.update_or_create(
            workspace_id=row.workspace_id,
            user_id=row.user_id,
            provider="microsoft",
            defaults={
                "external_account_id": row.microsoft_user_id,
                "external_account_email": row.email,
                "display_name": row.display_name,
                "scopes": ["User.Read", "Calendars.ReadWrite"],
                "refresh_token_encrypted": row.refresh_token_encrypted,
                "status": "active",
            },
        )
    for row in Zoom.objects.all().iterator():
        Connection.objects.update_or_create(
            workspace_id=row.workspace_id,
            user_id=row.user_id,
            provider="zoom",
            defaults={
                "external_account_id": row.zoom_user_id,
                "external_account_email": row.email,
                "display_name": row.display_name,
                "scopes": ["user:read:user", "meeting:read:list_meetings"],
                "refresh_token_encrypted": row.refresh_token_encrypted,
                "status": "active",
            },
        )


class Migration(migrations.Migration):
    dependencies = [
        ("home", "0030_homepost_mention_all_homepost_mentioned_users"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ("workspaces", "0020_workspacemembership_permission_overrides_and_more"),
    ]

    operations = [
        migrations.CreateModel(
            name="IntegrationConnection",
            fields=[
                ("id", models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
                ("provider", models.CharField(max_length=48)),
                ("external_account_id", models.CharField(blank=True, max_length=256)),
                ("external_account_email", models.EmailField(blank=True, max_length=254)),
                ("display_name", models.CharField(blank=True, max_length=240)),
                ("scopes", models.JSONField(blank=True, default=list)),
                ("access_token_encrypted", models.TextField(blank=True)),
                ("refresh_token_encrypted", models.TextField()),
                ("expires_at", models.DateTimeField(blank=True, null=True)),
                ("token_type", models.CharField(default="Bearer", max_length=40)),
                ("status", models.CharField(choices=[("active", "Active"), ("expired", "Expired"), ("revoked", "Revoked"), ("error", "Error")], default="active", max_length=12)),
                ("connected_at", models.DateTimeField(auto_now_add=True)),
                ("last_refreshed_at", models.DateTimeField(blank=True, null=True)),
                ("last_error", models.CharField(blank=True, max_length=160)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("user", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="integration_connections", to=settings.AUTH_USER_MODEL)),
                ("workspace", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="integration_connections", to="workspaces.workspace")),
            ],
        ),
        migrations.CreateModel(
            name="IntegrationOAuthState",
            fields=[
                ("id", models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
                ("provider", models.CharField(max_length=48)),
                ("state_hash", models.CharField(max_length=64, unique=True)),
                ("code_verifier", models.CharField(blank=True, max_length=128)),
                ("expires_at", models.DateTimeField()),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("user", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="integration_oauth_states", to=settings.AUTH_USER_MODEL)),
                ("workspace", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="integration_oauth_states", to="workspaces.workspace")),
            ],
        ),
        migrations.AddConstraint(
            model_name="integrationconnection",
            constraint=models.UniqueConstraint(fields=("workspace", "user", "provider"), name="home_integration_user_provider_once"),
        ),
        migrations.AddIndex(
            model_name="integrationconnection",
            index=models.Index(fields=["workspace", "provider", "status"], name="home_integration_scope_idx"),
        ),
        migrations.RunPython(copy_existing_connections, migrations.RunPython.noop),
    ]
