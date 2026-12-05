import secrets
from urllib.parse import quote

from django.conf import settings
from apps.portal_settings.services import send_portal_email


def generate_temporary_password():
    # A URL-safe, high-entropy secret. It is stored only as a Django password hash.
    return secrets.token_urlsafe(18)


def send_member_setup_email(user, temporary_password, *, workspace_name=None, invitation_url=None):
    setup_url = f"{settings.FRONTEND_URL}/account-setup?email={quote(user.email)}"
    if invitation_url:
        subject = f"Your invitation to {workspace_name or 'Workboard'}"
        intro = f"You have been invited to join {workspace_name or 'a Workboard workspace'}."
    else:
        subject = "Set up your Workboard account"
        intro = "A Workboard account has been created for you."

    lines = [
        f"Hello {user.full_name},",
        "",
        intro,
        "",
        "Your temporary password is:",
        temporary_password,
        "",
        "This temporary password expires in 24 hours and can only be used to complete account setup.",
        "Set your name, phone number, and a new password here:",
        setup_url,
    ]
    if invitation_url:
        lines.extend([
            "",
            "After setting your password, sign in and accept the workspace invitation here:",
            invitation_url,
        ])
    else:
        lines.extend(["", "After setup, sign in with your email address and new password."])
    lines.extend(["", "If you were not expecting this message, contact your workspace administrator."])
    return send_portal_email(
        subject=subject,
        message="\n".join(lines),
        recipient_list=[user.email],
        fail_silently=False,
    )


def send_workspace_invitation_email(email, workspace_name, invitation_url):
    return send_portal_email(
        subject=f"You have been invited to {workspace_name}",
        message=(
            f"You have been invited to join {workspace_name} on Workboard.\n\n"
            "Open this link to sign in and accept the invitation:\n"
            f"{invitation_url}\n\n"
            "If you cannot sign in, use the Forgot password option on the sign-in page. This invitation expires in 7 days."
        ),
        recipient_list=[email],
        fail_silently=False,
    )
