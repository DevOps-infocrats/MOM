from django.conf import settings
from django.contrib.auth.tokens import PasswordResetTokenGenerator
from django.core.mail import send_mail
from django.utils.encoding import force_bytes
from django.utils.http import urlsafe_base64_encode


token_generator = PasswordResetTokenGenerator()


def send_password_reset_email(user):
    uid = urlsafe_base64_encode(force_bytes(user.pk))
    token = token_generator.make_token(user)
    link = f"{settings.FRONTEND_URL}/reset-password/confirm?uid={uid}&token={token}"
    send_mail(
        subject="Reset your Workboard password",
        message=(
            f"Hello {user.full_name},\n\nUse this link to set a new password. "
            f"It expires when used or after Django's password-reset token changes:\n\n{link}\n\n"
            "If you did not request this, you can ignore this email."
        ),
        from_email=settings.DEFAULT_FROM_EMAIL,
        recipient_list=[user.email],
        fail_silently=False,
    )
