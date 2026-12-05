from django.conf import settings
from django.core.mail.backends.base import BaseEmailBackend
from django.utils.module_loading import import_string


class PortalManagedEmailBackend(BaseEmailBackend):
    """Resolve portal SMTP overrides per send, with the configured backend as fallback."""

    def send_messages(self, email_messages):
        messages = list(email_messages)
        if not messages:
            return 0
        from .services import email_configuration

        config = email_configuration()
        if config["source"] == "PORTAL" and config["host"]:
            from django.core.mail.backends.smtp import EmailBackend

            backend = EmailBackend(
                host=config["host"], port=config["port"], username=config["username"],
                password=config["password"], use_tls=config["use_tls"], use_ssl=config["use_ssl"],
                timeout=10, fail_silently=self.fail_silently,
            )
        else:
            backend = import_string(settings.PORTAL_EMAIL_FALLBACK_BACKEND)(fail_silently=self.fail_silently)
        return backend.send_messages(messages)
