from django.conf import settings
from django.db import models


class PortalEmailConfiguration(models.Model):
    """Optional portal-wide SMTP override; secrets are stored only as ciphertext."""

    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    host = models.CharField(max_length=255)
    port = models.PositiveSmallIntegerField(default=587)
    username = models.CharField(max_length=255, blank=True)
    password_ciphertext = models.TextField(blank=True)
    use_tls = models.BooleanField(default=True)
    use_ssl = models.BooleanField(default=False)
    from_email = models.CharField(max_length=255)
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="updated_portal_email_configurations")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Portal email configuration"


class OAuthApplicationConfiguration(models.Model):
    class Provider(models.TextChoices):
        MICROSOFT = "microsoft", "Microsoft Teams"
        GOOGLE = "google-calendar", "Google Calendar"
        ZOOM = "zoom", "Zoom"

    provider = models.CharField(max_length=24, choices=Provider.choices, unique=True)
    client_id = models.CharField(max_length=255, blank=True)
    client_secret_ciphertext = models.TextField(blank=True)
    tenant_id = models.CharField(max_length=255, blank=True)
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="updated_oauth_application_configurations")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("provider",)


class PortalSettingsAuditEvent(models.Model):
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="portal_settings_audit_events")
    category = models.CharField(max_length=32)
    action = models.CharField(max_length=32)
    changed_fields = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-created_at",)
        indexes = [models.Index(fields=("category", "-created_at"), name="portal_settings_audit_idx")]
