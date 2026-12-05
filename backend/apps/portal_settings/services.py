from django.conf import settings
from django.core.mail import EmailMessage
from django.core.mail.backends.smtp import EmailBackend as SMTPEmailBackend
from django.db.utils import DatabaseError

from .models import OAuthApplicationConfiguration, PortalEmailConfiguration
from .security import PortalSettingsEncryptionError, decrypt_secret


OAUTH_ENVIRONMENT = {
    "microsoft": ("MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET", "MICROSOFT_TENANT_ID", "MICROSOFT_REDIRECT_URI"),
    "google-calendar": ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", None, "GOOGLE_REDIRECT_URI"),
    "zoom": ("ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET", None, "ZOOM_REDIRECT_URI"),
    "gmail": ("GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", None, "GMAIL_REDIRECT_URI"),
    "github": ("GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", None, "GITHUB_REDIRECT_URI"),
    "figma": ("FIGMA_CLIENT_ID", "FIGMA_CLIENT_SECRET", None, "FIGMA_REDIRECT_URI"),
    "outlook-calendar": ("OUTLOOK_CALENDAR_CLIENT_ID", "OUTLOOK_CALENDAR_CLIENT_SECRET", "OUTLOOK_CALENDAR_TENANT_ID", "OUTLOOK_CALENDAR_REDIRECT_URI"),
    "outlook-mail": ("OUTLOOK_MAIL_CLIENT_ID", "OUTLOOK_MAIL_CLIENT_SECRET", "OUTLOOK_MAIL_TENANT_ID", "OUTLOOK_MAIL_REDIRECT_URI"),
}


def _environment_email_configuration():
    return {
        "host": settings.EMAIL_HOST,
        "port": settings.EMAIL_PORT,
        "username": settings.EMAIL_HOST_USER,
        "password": settings.EMAIL_HOST_PASSWORD,
        "use_tls": settings.EMAIL_USE_TLS,
        "use_ssl": settings.EMAIL_USE_SSL,
        "from_email": settings.DEFAULT_FROM_EMAIL,
        "source": "ENVIRONMENT",
    }


def email_configuration():
    config = _environment_email_configuration()
    try:
        saved = PortalEmailConfiguration.objects.filter(pk=1).first()
    except DatabaseError:
        return config
    if not saved:
        return config
    config.update({
        "host": saved.host,
        "port": saved.port,
        "username": saved.username,
        "password": decrypt_secret(saved.password_ciphertext) if saved.password_ciphertext else config["password"],
        "use_tls": saved.use_tls,
        "use_ssl": saved.use_ssl,
        "from_email": saved.from_email,
        "source": "PORTAL",
    })
    return config


def oauth_application_configuration(provider):
    if provider not in OAUTH_ENVIRONMENT:
        raise ValueError("Unsupported OAuth provider.")
    client_id_key, secret_key, tenant_key, redirect_key = OAUTH_ENVIRONMENT[provider]
    config = {
        "client_id": getattr(settings, client_id_key, ""),
        "client_secret": getattr(settings, secret_key, ""),
        "tenant_id": getattr(settings, tenant_key, "") if tenant_key else "",
        "redirect_uri": getattr(settings, redirect_key, ""),
        "source": "ENVIRONMENT",
    }
    try:
        saved = OAuthApplicationConfiguration.objects.filter(provider=provider).first()
    except DatabaseError:
        return config
    if not saved:
        return config
    if saved.client_id:
        config["client_id"] = saved.client_id
    if saved.client_secret_ciphertext:
        config["client_secret"] = decrypt_secret(saved.client_secret_ciphertext)
    if saved.tenant_id:
        config["tenant_id"] = saved.tenant_id
    config["source"] = "PORTAL"
    return config


def send_portal_email(subject, message, recipient_list, *, fail_silently=False):
    config = email_configuration()
    if config["source"] == "PORTAL" and config["host"]:
        connection = SMTPEmailBackend(
            host=config["host"], port=config["port"], username=config["username"],
            password=config["password"], use_tls=config["use_tls"], use_ssl=config["use_ssl"],
            timeout=10, fail_silently=fail_silently,
        )
        return EmailMessage(subject, message, config["from_email"], recipient_list, connection=connection).send(fail_silently=fail_silently)
    # The managed backend handles environment fallback for normal send_mail callers.
    from django.core.mail import send_mail
    return send_mail(subject, message, config["from_email"], recipient_list, fail_silently=fail_silently)


def send_smtp_test(configuration, recipient):
    connection = SMTPEmailBackend(
        host=configuration["host"], port=configuration["port"],
        username=configuration.get("username", ""), password=configuration.get("password", ""),
        use_tls=configuration.get("use_tls", False), use_ssl=configuration.get("use_ssl", False),
        timeout=10, fail_silently=False,
    )
    message = EmailMessage(
        "Portal SMTP test message",
        "This test confirms that the portal can send mail using the current SMTP configuration.",
        configuration["from_email"], [recipient], connection=connection,
    )
    return message.send(fail_silently=False)


def safe_email_payload():
    config = email_configuration()
    return {
        "host": config["host"], "port": config["port"], "username": config["username"],
        "use_tls": config["use_tls"], "use_ssl": config["use_ssl"],
        "from_email": config["from_email"], "source": config["source"],
        "configured": bool(config["host"]), "has_password": bool(config["password"]),
        "encryption_ready": bool(getattr(settings, "PORTAL_SETTINGS_ENCRYPTION_KEYS", "")),
    }


def safe_oauth_payload(provider):
    config = oauth_application_configuration(provider)
    return {
        "provider": provider,
        "client_id": config["client_id"],
        "tenant_id": config["tenant_id"],
        "redirect_uri": config["redirect_uri"],
        "source": config["source"],
        "configured": bool(config["client_id"] and config["client_secret"]),
        "has_secret": bool(config["client_secret"]),
        "encryption_ready": bool(getattr(settings, "PORTAL_SETTINGS_ENCRYPTION_KEYS", "")),
    }


def effective_smtp_configuration(overrides=None):
    config = email_configuration()
    if overrides:
        for field in ("host", "port", "username", "use_tls", "use_ssl", "from_email"):
            if field in overrides:
                config[field] = overrides[field]
        if overrides.get("password"):
            config["password"] = overrides["password"]
    if config["use_tls"] and config["use_ssl"]:
        raise ValueError("Choose either TLS or SSL, not both.")
    return config
