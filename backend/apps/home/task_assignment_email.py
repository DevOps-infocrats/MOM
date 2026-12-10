import logging
from types import SimpleNamespace
from urllib.parse import urlencode, urlsplit

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.mail import EmailMultiAlternatives
from django.core.validators import validate_email
from django.db import transaction
from django.utils.html import format_html

from apps.workspaces.models import WorkspaceMembership

from .access import visible_task_filter
from .models import HomeTask


logger = logging.getLogger(__name__)
SENDER = "Workday Support <workday.Support@infocrats.tech>"


def _base_url():
    root = settings.TASK_ASSIGNMENT_EMAIL_URL.strip().rstrip("/")
    try:
        parsed = urlsplit(root)
        if (parsed.scheme == "https" and parsed.hostname
                and parsed.hostname not in {"localhost", "127.0.0.1", "::1", "0.0.0.0"}
                and not (parsed.username or parsed.password or parsed.query or parsed.fragment)):
            return root
    except ValueError:
        pass
    return None


def notify_new_assignees(task, user_ids):
    """Do not send anything for rolled-back assignment changes or local-only URLs."""
    if not user_ids or not settings.TASK_ASSIGNMENT_EMAIL_ENABLED:
        return
    base = _base_url()
    if not base:
        logger.warning("Workday assignment email skipped: a shared HTTPS app URL is required.")
        return
    task_id, recipients = task.pk, frozenset(user_ids)

    def send_assignment_emails():
        _deliver(task_id, recipients, base)

    transaction.on_commit(send_assignment_emails, robust=True)


def _deliver(task_id, user_ids, base):
    task = HomeTask.objects.filter(pk=task_id, archived_at__isnull=True).select_related("workspace").first()
    if not task:
        return
    members = WorkspaceMembership.objects.filter(
        workspace=task.workspace,
        state=WorkspaceMembership.State.ACTIVE,
        access_scope="",
        user__is_active=True,
        user_id__in=task.assignees.filter(pk__in=user_ids).values("pk"),
    ).select_related("user")
    url = base + "/workspace/inbox?" + urlencode({
        "state": "PRIMARY", "task": task.pk, "workspace": task.workspace_id,
    })
    subject = "Workday: A task was assigned to you"
    body = f"You have a new task in {task.workspace.name}.\n\n{task.title}\n{url}\n\nSign in to Workday to view the task."
    html = format_html(
        '<p>You have a new task in <strong>{}</strong>.</p>'
        '<p><a href="{}">{}</a></p><p>Sign in to Workday to view the task.</p>',
        task.workspace.name, url, task.title,
    )
    for member in members:
        try:
            validate_email(member.user.email)
        except ValidationError:
            continue
        access = visible_task_filter(SimpleNamespace(user=member.user), workspace=task.workspace)
        if not HomeTask.objects.filter(access, pk=task.pk, archived_at__isnull=True).exists():
            continue
        message = EmailMultiAlternatives(subject, body, SENDER, [member.user.email])
        message.attach_alternative(html, "text/html")
        try:
            if message.send() != 1:
                logger.warning("Workday assignment email was not accepted by the mail backend.")
        except Exception as exc:
            logger.warning("Workday assignment email could not be sent (%s).", type(exc).__name__)
