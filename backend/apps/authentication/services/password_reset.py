import logging

from django.conf import settings
from django.contrib.auth.tokens import PasswordResetTokenGenerator
from django.utils.encoding import force_bytes
from django.utils.http import urlsafe_base64_encode

from apps.portal_settings.services import send_portal_email


logger = logging.getLogger(__name__)
token_generator = PasswordResetTokenGenerator()


def send_password_reset_email(user):
    uid = urlsafe_base64_encode(force_bytes(user.pk))
    token = token_generator.make_token(user)
    link = f"{settings.FRONTEND_URL}/reset-password/confirm?uid={uid}&token={token}"
    return send_portal_email(
        subject="Reset your Workday password",
        message=(
            f"Hello {user.full_name},\n\n"
            f"Use this link to choose a new password for your Workday account:\n\n{link}\n\n"
            "The link expires and can only be used once. If you did not request this, "
            "ignore the email. Your password will not change unless you complete the reset."
        ),
        recipient_list=[user.email],
        fail_silently=False,
    )


def request_password_reset_email(user):
    # Keep the public response generic, and never log recipient or token data.
    try:
        if send_password_reset_email(user):
            return
    except (OSError, ValueError):
        pass
    logger.warning("Workday password reset email could not be handed to the mail server.")
