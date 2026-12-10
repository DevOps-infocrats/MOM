from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core import mail
from django.db import transaction
from django.test import override_settings
from urllib.parse import parse_qs, urlsplit
from django.utils import timezone
from rest_framework.test import APITestCase

from apps.workspaces.models import WorkspaceMembership, WorkspaceRole
from .models import HomeInboxItem, HomeTask


class TaskCreationInboxTests(APITestCase):
    def setUp(self):
        users = get_user_model()
        self.owner = users.objects.create_user("task-notify-owner@example.test", full_name="Owner")
        self.assignee = users.objects.create_user("task-notify-assignee@example.test", full_name="Assignee")
        self.reviewer = users.objects.create_user("task-notify-reviewer@example.test", full_name="Reviewer")
        self.other = users.objects.create_user("task-notify-unrelated@example.test", full_name="Visitor")
        self.workspace = self.owner.owned_workspaces.get()
        self.client.defaults["HTTP_X_WORKSPACE_ID"] = str(self.workspace.pk)
        self.client.force_authenticate(self.owner)
        self.member = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.assignee)
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.reviewer)
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other)

    def inbox(self, user):
        self.client.force_authenticate(user)
        response = self.client.get("/api/v1/home/inbox/?state=PRIMARY")
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    @patch("apps.task_push.service.enqueue_task_push")
    def test_creation_notifies_only_people_involved_and_primary_deduplicates_roles(self, enqueue):
        result = self.client.post("/api/v1/home/tasks/", {
            "title": "Review the new task", "assignee_ids": [str(self.assignee.pk)],
            "reviewer_ids": [str(self.reviewer.pk)], "accountable_person_id": str(self.owner.pk),
            "accountability_source": "MANUAL",
        }, format="json")
        self.assertEqual(result.status_code, 201, result.data)
        task_id = result.data["id"]
        for user in (self.owner, self.assignee):
            [row] = self.inbox(user)
            self.assertEqual(row["task_id"], task_id)
            self.assertEqual(row["state"], HomeInboxItem.State.PRIMARY)
            self.assertEqual(row["kind"], HomeInboxItem.Kind.TASK_CREATED)
            self.assertFalse(row["is_read"])
        self.assertEqual(self.inbox(self.reviewer), [])
        self.assertEqual(self.inbox(self.other), [])
        self.assertEqual(enqueue.call_count, 2)
        HomeTask.objects.filter(pk=task_id).update(archived_at=timezone.now())
        self.assertEqual(self.inbox(self.assignee), [])

    @patch("apps.task_push.service.enqueue_task_push")
    def test_unassigned_task_and_subtask_reach_the_creator(self, enqueue):
        parent = self.client.post("/api/v1/home/tasks/", {"title": "Unassigned parent"}, format="json")
        self.assertEqual(parent.status_code, 201, parent.data)
        child = self.client.post(f"/api/v1/home/tasks/{parent.data['id']}/subtasks/", {"title": "Unassigned child"}, format="json")
        self.assertEqual(child.status_code, 201, child.data)
        self.assertEqual({row["task_id"] for row in self.inbox(self.owner)}, {parent.data["id"], child.data["id"]})
        self.assertEqual(enqueue.call_count, 2)

    @patch("apps.task_push.service.enqueue_task_push")
    def test_developer_can_open_personal_task_alert_but_not_general_inbox_entries(self, enqueue):
        self.member.custom_role = self.workspace.roles.get(preset=WorkspaceRole.Preset.DEVELOPER)
        self.member.save(update_fields=["custom_role"])
        task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Developer task")
        task.assignees.add(self.assignee)
        item = HomeInboxItem.objects.create(user=self.assignee, workspace=self.workspace, task=task,
                                            kind=HomeInboxItem.Kind.TASK_CREATED, title="Assigned")
        other = HomeInboxItem.objects.create(user=self.assignee, workspace=self.workspace, title="General")
        [row] = self.inbox(self.assignee)
        self.assertEqual(row["id"], str(item.pk))
        self.assertEqual(self.client.post(f"/api/v1/home/inbox/{item.pk}/read/", {"is_read": True}, format="json").status_code, 200)
        self.assertEqual(self.client.post(f"/api/v1/home/inbox/{other.pk}/read/", {"is_read": True}, format="json").status_code, 404)

    @override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
                       TASK_ASSIGNMENT_EMAIL_ENABLED=True, TASK_ASSIGNMENT_EMAIL_URL="https://workday.example.test")
    def test_assignment_email_contains_a_safe_task_link_and_only_notifies_new_people(self):
        with self.captureOnCommitCallbacks(execute=True):
            result = self.client.post("/api/v1/home/tasks/", {
                "title": "Review <Q4>", "assignee_ids": [str(self.assignee.pk)],
                "reviewer_ids": [str(self.reviewer.pk)], "accountable_person_id": str(self.owner.pk),
                "accountability_source": "MANUAL",
            }, format="json")
        self.assertEqual(result.status_code, 201, result.data)
        [message] = mail.outbox
        self.assertEqual(message.from_email, "Workday Support <workday.Support@infocrats.tech>")
        self.assertEqual(message.to, [self.assignee.email])
        text_url = next(line for line in message.body.splitlines() if line.startswith("https://"))
        self.assertEqual(urlsplit(text_url).path, "/workspace/inbox")
        self.assertEqual(parse_qs(urlsplit(text_url).query), {
            "state": ["PRIMARY"], "task": [result.data["id"]], "workspace": [str(self.workspace.pk)],
        })
        self.assertRegex(message.alternatives[0].content, r'<a href="[^"]+">Review &lt;Q4&gt;</a>')
        endpoint = f"/api/v1/home/tasks/{result.data['id']}/"
        with self.captureOnCommitCallbacks(execute=True):
            renamed = self.client.patch(endpoint, {"title": "New name"}, format="json")
            same = self.client.patch(endpoint, {"assignee_ids": [str(self.assignee.pk)]}, format="json")
            reassigned = self.client.patch(endpoint, {"assignee_ids": [str(self.other.pk)]}, format="json")
        for response in (renamed, same, reassigned):
            self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([entry.to for entry in mail.outbox], [[self.assignee.email], [self.other.email]])

    @override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
                       TASK_ASSIGNMENT_EMAIL_ENABLED=True, TASK_ASSIGNMENT_EMAIL_URL="https://workday.example.test")
    def test_rolled_back_assignment_never_sends_mail(self):
        with self.captureOnCommitCallbacks(execute=True) as callbacks:
            with transaction.atomic():
                result = self.client.post("/api/v1/home/tasks/", {
                    "title": "Rolled back", "assignee_ids": [str(self.assignee.pk)],
                    "accountable_person_id": str(self.owner.pk), "accountability_source": "MANUAL",
                }, format="json")
                self.assertEqual(result.status_code, 201, result.data)
                transaction.set_rollback(True)
        self.assertEqual(callbacks, [])
        self.assertEqual(getattr(mail, "outbox", []), [])

    @override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
                       TASK_ASSIGNMENT_EMAIL_ENABLED=True, TASK_ASSIGNMENT_EMAIL_URL="http://localhost:5173")
    def test_unsafe_local_link_never_sends_mail(self):
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post("/api/v1/home/tasks/", {
                "title": "Only visible locally", "assignee_ids": [str(self.assignee.pk)],
                "accountable_person_id": str(self.owner.pk), "accountability_source": "MANUAL",
            }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(getattr(mail, "outbox", []), [])
