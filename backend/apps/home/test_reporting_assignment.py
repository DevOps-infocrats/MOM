from unittest.mock import patch

from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from apps.workspaces.models import WorkspaceMembership
from .models import HomeTask


class ReportingAssignmentTests(APITestCase):
    def setUp(self):
        user = get_user_model()
        self.actor = user.objects.create_user("reporting-actor@example.test")
        self.workspace = self.actor.owned_workspaces.get()
        self.actor_member = self.workspace.memberships.get(user=self.actor)
        self.direct, self.skip, self.report = [
            WorkspaceMembership.objects.create(workspace=self.workspace, user=user.objects.create_user(f"reporting-{role}@example.test"))
            for role in ("direct", "skip", "report")
        ]
        self.actor_member.manager = self.direct
        self.actor_member.save(update_fields=("manager",))
        self.direct.manager = self.skip
        self.direct.save(update_fields=("manager",))
        self.report.manager = self.actor_member
        self.report.save(update_fields=("manager",))
        self.client.force_authenticate(self.actor)
        self.client.defaults["HTTP_X_WORKSPACE_ID"] = str(self.workspace.pk)
        notifier = patch("apps.home.task_assignment_email.notify_new_assignees")
        notifier.start()
        self.addCleanup(notifier.stop)
        self.url = "/api/v1/home/tasks/"

    def create(self, target):
        return self.client.post(self.url, {"title": "Test assignment", "assignee_ids": [str(target.user_id)]}, format="json")

    def test_rejects_direct_and_indirect_managers_but_allows_own_report(self):
        for manager in (self.direct, self.skip):
            result = self.create(manager)
            self.assertEqual(result.status_code, 400, result.data)
            self.assertIn("reporting line", str(result.data["assignee_ids"]))
        result = self.create(self.report)
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual(str(result.data["accountable_person_id"]), str(self.actor.pk))

    def test_rejects_only_new_manager_assignments(self):
        task = HomeTask.objects.create(workspace=self.workspace, owner=self.actor, title="Existing", status="ASSIGNED")
        task.assignees.add(self.direct.user)
        url = self.url + str(task.pk) + "/"
        result = self.client.patch(url, {"description": "Unrelated change"}, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        result = self.client.patch(url, {"assignee_ids": [str(self.direct.user_id)]}, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        result = self.client.patch(url, {"assignee_ids": [str(self.skip.user_id)]}, format="json")
        self.assertEqual(result.status_code, 400, result.data)
        self.assertEqual(list(task.assignees.values_list("pk", flat=True)), [self.direct.user_id])

    def test_cycle_terminates_and_manager_can_be_accountable(self):
        self.skip.manager = self.actor_member
        self.skip.save(update_fields=("manager",))
        result = self.client.post(self.url, {"title": "Self assignment", "assignee_ids": [str(self.actor.pk)],
            "accountable_person_id": str(self.direct.user_id)}, format="json")
        self.assertEqual(result.status_code, 201, result.data)

    def test_workspace_boundary(self):
        elsewhere = self.direct.user.owned_workspaces.get()
        WorkspaceMembership.objects.create(workspace=elsewhere, user=self.actor, role="ADMIN")
        self.client.defaults["HTTP_X_WORKSPACE_ID"] = str(elsewhere.pk)
        result = self.client.post(self.url, {"title": "Other workspace", "assignee_ids": [str(self.direct.user_id)],
            "accountable_person_id": str(self.direct.user_id)}, format="json")
        self.assertEqual(result.status_code, 201, result.data)
