from datetime import date, timedelta
from unittest.mock import patch
from uuid import UUID

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase
from apps.workspaces.models import Team, TeamAgentMembership, TeamMembership, Workspace, WorkspaceAgent, WorkspaceMembership

from .models import HomeInboxItem, HomeMeeting, HomeOverviewPreference, HomePost, HomeTask, HomeTaskAccountabilityHistory, HomeTaskAgentAssignment, HomeTaskStatus, HomeTaskTimer, HomeTaskViewPreference


class HomeApiTests(APITestCase):
    def setUp(self):
        User = get_user_model()
        self.user = User.objects.create_user(email="home@example.test", full_name="Home User", password="Valid-Password-983!")
        self.other = User.objects.create_user(email="other@example.test", full_name="Other User", password="Valid-Password-983!")
        self.workspace = self.user.owned_workspaces.get()
        self.client.force_authenticate(self.user)

    def test_checkpoint_comments_are_scoped_and_allowed_before_and_after_completion(self):
        base = "/api/v1/home/tasks/"
        task = self.client.post(base, {"title": "Checkpoint discussion", "checkpoint_titles": ["Prepare", "Review"]}, format="json")
        self.assertEqual(task.status_code, 201, task.data)
        detail = f"{base}{task.data['id']}/"
        plan = detail + "work-items/"
        first, second = self.client.get(plan).data["results"]
        comments = f"{plan}{first['id']}/comments/"
        no_comment = self.client.post(comments, {"body": "   "}, format="json")
        self.assertEqual(no_comment.status_code, 400)
        before = self.client.post(comments, {"body": "Before completion"}, format="json")
        self.assertEqual(before.status_code, 201, before.data)
        self.assertEqual(self.client.get(detail).data["progress_percent"], 0)
        self.assertEqual(self.client.patch(plan, {"work_item_id": first["id"], "is_completed": True}, format="json").data["progress_percent"], 50)
        after = self.client.post(comments, {"body": "After completion"}, format="json")
        self.assertEqual(after.status_code, 201, after.data)
        history = self.client.get(comments).data["results"]
        self.assertEqual([row["body"] for row in history], ["Before completion", "After completion"])
        self.assertEqual(history[0]["author_name"], self.user.full_name)
        self.assertEqual(self.client.get(f"{plan}{second['id']}/comments/").data["results"], [])
        self.assertEqual(self.client.get(detail).data["progress_percent"], 50)
        other_task = HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Separate task")
        self.assertEqual(self.client.get(f"{base}{other_task.pk}/work-items/{first['id']}/comments/").status_code, 404)
        self.client.force_authenticate(self.other)
        self.assertNotEqual(self.client.get(comments).status_code, 200)
        self.assertNotEqual(self.client.post(comments, {"body": "Unauthorized"}, format="json").status_code, 201)

    def test_creation_checkpoints_share_progress_and_persist_on_reopen(self):
        url = "/api/v1/home/tasks/"
        created = self.client.post(url, {"title": "Checkpoint plan", "checkpoint_titles": [
            "Confirm scope", "Build", "Test", "Release",
        ]}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        detail = f"{url}{created.data['id']}/"
        plan_url = detail + "work-items/"
        items = self.client.get(plan_url).data["results"]
        self.assertEqual([row["weight_percent"] for row in items], [25, 25, 25, 25])
        self.assertEqual(created.data["progress_percent"], 0)
        for row, expected in zip(items, (25, 50, 75, 100)):
            result = self.client.patch(plan_url, {"work_item_id": row["id"], "is_completed": True}, format="json")
            self.assertEqual(result.status_code, 200, result.data)
            self.assertEqual(result.data["progress_percent"], expected)
        self.assertEqual(self.client.get(detail).data["progress_percent"], 100)
        result = self.client.patch(plan_url, {"work_item_id": items[0]["id"], "is_completed": False}, format="json")
        self.assertEqual(result.data["progress_percent"], 75)
        self.assertEqual(self.client.get(detail).data["progress_percent"], 75)
        child = self.client.post(detail + "subtasks/", {"title": "Plan subtasks", "checkpoint_titles": ["One", "Two", "Three"]}, format="json")
        self.assertEqual(child.status_code, 201, child.data)
        child_plan = self.client.get(f"{url}{child.data['id']}/work-items/").data
        self.assertEqual([row["weight_percent"] for row in child_plan["results"]], [34, 33, 33])
        self.assertEqual(child_plan["planned_percent"], 100)
        bad = self.client.post(url, {"title": "Invalid checkpoints", "checkpoint_titles": ["   "]}, format="json")
        self.assertEqual(bad.status_code, 400)
        self.assertFalse(HomeTask.objects.filter(title="Invalid checkpoints").exists())

    def test_task_progress_rolls_up_visible_nested_tasks_and_own_checkpoints(self):
        base = "/api/v1/home/tasks/"
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other, manager=WorkspaceMembership.objects.get(workspace=self.workspace, user=self.user))

        def new_task(title, parent=None, checkpoints=None):
            path = f"{base}{parent}/subtasks/" if parent else base
            response = self.client.post(path, {
                "title": title, "checkpoint_titles": checkpoints or [], "assignee_ids": [str(self.other.pk)],
            }, format="json")
            self.assertEqual(response.status_code, 201, response.data)
            return response.data["id"]

        def toggle(task_id, index):
            path = f"{base}{task_id}/work-items/"
            row = self.client.get(path).data["results"][index]
            response = self.client.patch(path, {"work_item_id": row["id"], "is_completed": True}, format="json")
            self.assertEqual(response.status_code, 200, response.data)

        def task_status(task_id, status):
            response = self.client.patch(f"{base}{task_id}/", {"status": status}, format="json")
            self.assertEqual(response.status_code, 200, response.data)

        def progress(task_id):
            response = self.client.get(f"{base}{task_id}/")
            self.assertEqual(response.status_code, 200, response.data)
            return response.data["progress_percent"]

        root = new_task("Portfolio work", checkpoints=["Kickoff"])
        middle = new_task("Work stream", parent=root)
        leaf = new_task("Implement", parent=middle, checkpoints=["First", "Second", "Third"])
        empty = new_task("Test independently", parent=root)
        task_status(empty, "IN_PROGRESS")
        self.assertEqual(progress(root), 0)

        toggle(leaf, 1)
        self.assertEqual(progress(leaf), 33)
        self.assertEqual(progress(middle), 33)
        self.assertEqual(progress(root), 11)

        toggle(root, 0)
        self.assertEqual(progress(root), 44)
        task_status(empty, "DONE")
        self.assertEqual(progress(root), 78)
        task_status(empty, "IN_PROGRESS")
        self.assertEqual(progress(root), 44)

        # Archiving a child removes it from the denominator without overwriting history.
        HomeTask.objects.filter(pk=empty).update(archived_at=timezone.now())
        self.assertEqual(progress(root), 67)
        self.assertEqual(HomeTask.objects.get(pk=root).progress_percent, 100)
        listing = self.client.get(base)
        self.assertEqual(listing.status_code, 200)
        self.assertEqual(next(item for item in listing.data if item["id"] == root)["progress_percent"], 67)

    def test_starting_status_follows_person_assignment(self):
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other, manager=WorkspaceMembership.objects.get(workspace=self.workspace, user=self.user))
        url = "/api/v1/home/tasks/"
        created = self.client.post(url, {"title": "Unstaffed", "status": "ASSIGNED"}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["status"], "TODO")
        self.assertEqual(next(s["name"] for s in created.data["available_statuses"] if s["code"] == "TODO"), "To do")
        task_url = f"{url}{created.data['id']}/"
        assigned = self.client.patch(task_url, {"assignee_ids": [str(self.other.id)]}, format="json")
        self.assertEqual(assigned.status_code, 200, assigned.data)
        self.assertEqual(assigned.data["status"], "ASSIGNED")
        removed = self.client.patch(task_url, {"assignee_ids": []}, format="json")
        self.assertEqual(removed.status_code, 200, removed.data)
        self.assertEqual(removed.data["status"], "TODO")
        refused = self.client.patch(task_url, {"status": "IN_PROGRESS"}, format="json")
        self.assertEqual(refused.status_code, 400)
        self.assertIn("Assign a person", str(refused.data["status"]))
        self.assertEqual(self.client.patch(task_url, {"title": "Still editable", "status": "TODO"}, format="json").status_code, 200)
        started = self.client.patch(task_url, {"assignee_ids": [str(self.other.id)], "status": "IN_PROGRESS"}, format="json")
        self.assertEqual(started.status_code, 200, started.data)
        removed_after_start = self.client.patch(task_url, {"assignee_ids": []}, format="json")
        self.assertEqual(removed_after_start.status_code, 200, removed_after_start.data)
        self.assertEqual(removed_after_start.data["status"], "IN_PROGRESS")
        refused = self.client.patch(task_url, {"status": "DONE"}, format="json")
        self.assertEqual(refused.status_code, 400)
        self.assertIn("Assign a person", str(refused.data["status"]))
        self.assertEqual(HomeTask.objects.get(pk=created.data["id"]).status, "IN_PROGRESS")
        assigned_at_creation = self.client.post(url, {"title": "Staffed", "assignee_ids": [str(self.other.id)]}, format="json")
        self.assertEqual(assigned_at_creation.status_code, 201, assigned_at_creation.data)
        self.assertEqual(assigned_at_creation.data["status"], "ASSIGNED")

    def test_overview_is_authenticated_and_returns_counts(self):
        HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Open task")
        HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Overdue task", due_at=timezone.now() - timedelta(days=1))
        HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Done task", status=HomeTask.Status.DONE, due_at=timezone.now() - timedelta(days=1))
        HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Completed from workflow", status=HomeTask.Status.IN_PROGRESS, completed_at=timezone.now())
        HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Archived task", due_at=timezone.now() - timedelta(days=2), archived_at=timezone.now())
        HomeInboxItem.objects.create(user=self.user, workspace=self.workspace, title="Update")
        HomeInboxItem.objects.create(user=self.user, workspace=self.workspace, title="Read update", is_read=True)
        starts = timezone.now() + timedelta(days=1)
        upcoming = HomeMeeting.objects.create(owner=self.user, workspace=self.workspace, title="Upcoming review", starts_at=starts, ends_at=starts + timedelta(hours=1))
        HomeMeeting.objects.create(owner=self.user, workspace=self.workspace, title="Past review", starts_at=timezone.now() - timedelta(days=1), ends_at=timezone.now() - timedelta(days=1) + timedelta(hours=1))
        response = self.client.get("/api/v1/home/overview/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["counts"]["open_tasks"], 2)
        self.assertEqual(response.data["counts"]["completed_tasks"], 2)
        self.assertEqual(response.data["counts"]["overdue_tasks"], 1)
        self.assertEqual(response.data["counts"]["unread_inbox"], 1)
        self.assertEqual([item["id"] for item in response.data["upcoming_meetings"]], [str(upcoming.id)])
        self.assertEqual(response.data["task_statuses"], [])

    def test_overview_requires_authentication(self):
        self.client.force_authenticate(user=None)
        self.assertEqual(self.client.get("/api/v1/home/overview/").status_code, 401)

    def test_overview_all_tasks_only_returns_selected_workspace_for_multi_workspace_admin(self):
        second_workspace = self.other.owned_workspaces.get()
        WorkspaceMembership.objects.create(workspace=second_workspace, user=self.user, role=WorkspaceMembership.Role.ADMIN)
        local = self.client.post("/api/v1/home/tasks/", {"title": "Only in first workspace"}, format="json", HTTP_X_WORKSPACE_ID=str(self.workspace.id))
        self.assertEqual(local.status_code, 201, local.data)
        root = HomeTask.objects.create(owner=self.other, workspace=second_workspace, title="Cross workspace parent")
        child = HomeTask.objects.create(owner=self.other, workspace=second_workspace, parent=root, title="Cross workspace child")
        private_workspace = Workspace.objects.create(name="Not joined", slug="not-joined-home-test", owner=self.other)
        HomeTask.objects.create(owner=self.other, workspace=private_workspace, title="Must stay hidden")

        starts = timezone.now() + timedelta(days=1)
        for workspace, title in ((self.workspace, "Local meeting"), (second_workspace, "Second meeting")):
            HomeMeeting.objects.create(owner=self.user, workspace=workspace, title=title,
                                       starts_at=starts, ends_at=starts+timedelta(hours=1))
        url = "/api/v1/home/overview/all-tasks/"
        initial = self.client.get(url, HTTP_X_WORKSPACE_ID=str(self.workspace.id))
        self.assertEqual(initial.status_code, 200, initial.data)
        self.assertEqual([row["title"] for row in initial.data["results"]], ["Only in first workspace"])
        self.assertEqual([row["title"] for row in initial.data["upcoming_meetings"]], ["Local meeting"])
        self.assertEqual(self.client.get(url, {"workspace": str(second_workspace.id)}, HTTP_X_WORKSPACE_ID=str(self.workspace.id)).status_code, 403)
        response = self.client.get(url, {"limit":20}, HTTP_X_WORKSPACE_ID=str(second_workspace.id))
        self.assertEqual([row["title"] for row in response.data["upcoming_meetings"]], ["Second meeting"])
        self.assertEqual([row["id"] for row in response.data["workspaces"]], [str(second_workspace.id)])
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{local.data['id']}/", HTTP_X_WORKSPACE_ID=str(second_workspace.id)).status_code, 404)

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["task_count"], 2)
        self.assertEqual([row["id"] for row in response.data["results"]], [str(root.id)])
        returned = response.data["results"][0]
        self.assertEqual(returned["workspace_id"], str(second_workspace.id))
        self.assertEqual(returned["workspace_name"], second_workspace.name)
        self.assertEqual(returned["subtasks"][0]["id"], str(child.id))
        self.assertNotIn("Must stay hidden", str(response.data))

    def test_overview_all_tasks_rejects_workspace_without_active_membership(self):
        response = self.client.get(f"/api/v1/home/overview/all-tasks/?workspace={self.other.owned_workspaces.get().id}")
        self.assertEqual(response.status_code, 403)

    def test_overview_range_includes_start_only_tasks(self):
        matching = HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Start only", planned_start_date=date(2026, 12, 18))
        HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Unscheduled")
        HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Outside range", planned_start_date=date(2027, 1, 2))
        response = self.client.get("/api/v1/home/overview/all-tasks/", {"date_from": "2026-12-01", "date_to": "2026-12-31"})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([row["id"] for row in response.data["results"]], [str(matching.id)])

    def test_overview_task_view_preferences_can_restore_kanban(self):
        url = "/api/v1/home/overview/task-view-preferences/"
        configuration = {"view": "KANBAN", "workspace_filter": "ALL"}
        saved = self.client.put(url, {"configuration": configuration}, format="json")
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertEqual(self.client.get(url).data["configuration"], configuration)

    def test_overview_task_view_preferences_are_separate_by_scope(self):
        url = "/api/v1/home/overview/task-view-preferences/"
        all_config = {"view": "CALENDAR", "workspace_filter": "ALL", "calendar_date": "2026-12-01"}
        workspace_config = {"view": "GANTT", "workspace_filter": str(self.workspace.id), "gantt_scale": "MONTH"}
        initial = self.client.get(f"{url}?scope=WORKSPACE")
        self.assertEqual(initial.status_code, 200, initial.data)
        self.assertEqual(initial.data["configuration"], {})
        self.assertEqual(self.client.put(f"{url}?scope=ALL_WORKSPACES", {"configuration": all_config}, format="json").status_code, 200)
        self.assertEqual(self.client.put(f"{url}?scope=WORKSPACE", {"configuration": workspace_config}, format="json").status_code, 200)
        self.assertEqual(self.client.get(f"{url}?scope=ALL_WORKSPACES").data["configuration"], all_config)
        self.assertEqual(self.client.get(f"{url}?scope=WORKSPACE").data["configuration"], workspace_config)

    def test_overview_task_view_preferences_validate_priority_color_palette(self):
        url = "/api/v1/home/overview/task-view-preferences/?scope=WORKSPACE"
        config = {"priority_colors": {"URGENT": "#d9364f", "HIGH": "#f29e38", "NORMAL": "#5c78df", "LOW": "#8791a2"}}
        saved = self.client.put(url, {"configuration": config}, format="json")
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.data["configuration"]["priority_colors"], config["priority_colors"])

        invalid = self.client.put(url, {"configuration": {"priority_colors": {"URGENT": "red"}}}, format="json")
        self.assertEqual(invalid.status_code, 400)

    def test_overview_widget_layout_is_saved_per_user_and_workspace(self):
        url = "/api/v1/home/overview/preferences/"
        initial = self.client.get(url)
        self.assertEqual(initial.status_code, 200)
        self.assertEqual(initial.data["widgets"], [])
        widgets = [
            {"key": "summary-1", "type": "overview_metrics", "settings": {}},
            {"key": "chart-1", "type": "custom_chart", "settings": {"dimension": "priority"}},
        ]
        saved = self.client.put(url, {"widgets": widgets}, format="json")
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.data["widgets"], widgets)
        self.assertEqual(HomeOverviewPreference.objects.filter(workspace=self.workspace, user=self.user).count(), 1)
        self.client.force_authenticate(self.other)
        other_layout = self.client.get(url)
        self.assertEqual(other_layout.status_code, 200)
        self.assertEqual(other_layout.data["widgets"], [])

    def test_overview_widget_layout_rejects_unknown_cards_and_unsafe_links(self):
        url = "/api/v1/home/overview/preferences/"
        unsupported = self.client.put(url, {"widgets": [{"key": "fake-ai", "type": "ai_brain", "settings": {}}]}, format="json")
        self.assertEqual(unsupported.status_code, 400)
        unsafe = self.client.put(url, {"widgets": [{"key": "link-1", "type": "external_links", "settings": {"items": [{"title": "Unsafe", "url": "javascript:alert(1)"}]}}]}, format="json")
        self.assertEqual(unsafe.status_code, 400)

    def test_task_crud_and_soft_delete_are_owner_scoped(self):
        created = self.client.post("/api/v1/home/tasks/", {"title": "Plan launch", "status": "TODO", "priority": "HIGH"}, format="json")
        self.assertEqual(created.status_code, 201)
        task_id = created.data["id"]
        self.assertTrue(self.workspace.audit_events.filter(action="task.created", entity_id=task_id).exists())
        changed = self.client.patch(f"/api/v1/home/tasks/{task_id}/", {"status": "DONE"}, format="json")
        self.assertEqual(changed.status_code, 200)
        task = HomeTask.objects.get(pk=task_id)
        self.assertIsNotNone(task.completed_at)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{task_id}/").status_code, 404)
        self.client.force_authenticate(self.user)
        self.assertEqual(self.client.delete(f"/api/v1/home/tasks/{task_id}/").status_code, 204)
        self.assertIsNotNone(HomeTask.objects.get(pk=task_id).archived_at)

    def test_task_accountability_defaults_to_manager_and_requires_manual_resolution_when_missing(self):
        employee = get_user_model().objects.create_user(email="employee@example.test", full_name="Employee", password="Valid-Password-983!")
        unmanaged = get_user_model().objects.create_user(email="unmanaged@example.test", full_name="Unmanaged Employee", password="Valid-Password-983!")
        manager = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other)
        employee_link = WorkspaceMembership.objects.create(workspace=self.workspace, user=employee, manager=manager)
        unmanaged_link = WorkspaceMembership.objects.create(workspace=self.workspace, user=unmanaged)
        url = "/api/v1/home/tasks/"

        automatic = self.client.post(url, {"title": "Automatic accountability", "assignee_ids": [str(employee.id)]}, format="json")
        self.assertEqual(automatic.status_code, 201, automatic.data)
        self.assertEqual(str(automatic.data["accountable_person_id"]), str(self.other.id))
        self.assertEqual(automatic.data["accountability_source"], "MANAGER")
        self.assertEqual(HomeTask.objects.get(pk=automatic.data["id"]).accountable_membership, manager)

        missing_manager = self.client.post(url, {"title": "Needs accountability", "assignee_ids": [str(unmanaged.id)]}, format="json")
        self.assertEqual(missing_manager.status_code, 400, missing_manager.data)
        self.assertIn("accountable_person_id", missing_manager.data)

        manual = self.client.post(url, {
            "title": "Manual accountability", "assignee_ids": [str(unmanaged.id)],
            "accountable_person_id": str(self.user.id),
        }, format="json")
        self.assertEqual(manual.status_code, 201, manual.data)
        self.assertEqual(str(manual.data["accountable_person_id"]), str(self.user.id))
        self.assertEqual(manual.data["accountability_source"], "MANUAL")
        self.assertTrue(HomeTaskAccountabilityHistory.objects.filter(task_id=manual.data["id"], reason="TASK_CREATED").exists())
        self.assertTrue(self.workspace.audit_events.filter(action="task.accountability_changed", entity_id=manual.data["id"]).exists())

        reassigned = self.client.patch(f"{url}{manual.data['id']}/", {"assignee_ids": [str(employee.id)]}, format="json")
        self.assertEqual(reassigned.status_code, 200, reassigned.data)
        self.assertEqual(str(reassigned.data["accountable_person_id"]), str(self.user.id))
        self.assertEqual(reassigned.data["accountability_source"], "MANUAL")

    def test_task_agent_assignment_is_separate_workspace_scoped_and_allocated(self):
        agent = WorkspaceAgent.objects.create(workspace=self.workspace, name="Planner agent", created_by=self.user)
        url = "/api/v1/home/tasks/"
        created = self.client.post(url, {
            "title": "Agent work", "agent_assignee_ids": [str(agent.id)],
            "agent_assignee_allocations": [{"agent_id": str(agent.id), "allocation_percent": 100}],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["assigned_agents"][0]["name"], "Planner agent")
        self.assertEqual(created.data["assigned_agents"][0]["allocation_percent"], 100)
        self.assertEqual(HomeTaskAgentAssignment.objects.filter(task_id=created.data["id"], agent=agent).count(), 1)
        assignment_events = self.workspace.audit_events.filter(action="task.assignments_changed", entity_id=created.data["id"])
        self.assertEqual(assignment_events.count(), 1)
        self.assertEqual(assignment_events.first().metadata["after"]["agents"][0]["agent_id"], str(agent.id))
        history = self.client.get(f"{url}{created.data['id']}/assignment-history/")
        self.assertEqual(history.status_code, 200, history.data)
        self.assertEqual(history.data[0]["metadata"]["after"]["agents"][0]["name"], agent.name)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(f"{url}{created.data['id']}/assignment-history/").status_code, 404)
        self.client.force_authenticate(self.user)

        paused = WorkspaceAgent.objects.create(workspace=self.workspace, name="Paused agent", state=WorkspaceAgent.State.PAUSED)
        rejected = self.client.patch(f"{url}{created.data['id']}/", {"agent_assignee_ids": [str(paused.id)]}, format="json")
        self.assertEqual(rejected.status_code, 400)
        replacement = WorkspaceAgent.objects.create(workspace=self.workspace, name="Replacement agent")
        reassigned = self.client.patch(f"{url}{created.data['id']}/", {"agent_assignee_ids": [str(replacement.id)]}, format="json")
        self.assertEqual(reassigned.status_code, 200, reassigned.data)
        self.assertEqual(assignment_events.count(), 2)
        self.assertEqual(assignment_events.first().metadata["before"]["agents"][0]["agent_id"], str(agent.id))
        self.assertEqual(assignment_events.first().metadata["after"]["agents"][0]["agent_id"], str(replacement.id))
        self.assertEqual(len(self.client.get(f"{url}{created.data['id']}/assignment-history/").data), 2)

    def test_team_task_agent_assignment_requires_team_roster(self):
        team = Team.objects.create(workspace=self.workspace, name="Automation")
        agent = WorkspaceAgent.objects.create(workspace=self.workspace, name="Team agent")
        payload = {"title": "Team agent work", "team_id": str(team.id), "agent_assignee_ids": [str(agent.id)],
                   "agent_assignee_allocations": [{"agent_id": str(agent.id), "allocation_percent": 100}]}
        response = self.client.post("/api/v1/home/tasks/", payload, format="json")
        self.assertEqual(response.status_code, 400)
        TeamAgentMembership.objects.create(team=team, agent=agent)
        response = self.client.post("/api/v1/home/tasks/", payload, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        TeamMembership.objects.create(team=team, membership=WorkspaceMembership.objects.get(workspace=self.workspace, user=self.user))
        mixed = self.client.post("/api/v1/home/tasks/", {
            **payload, "title": "Mixed allocation", "assignee_ids": [str(self.user.id)],
            "accountable_person_id": str(self.user.id),
            "assignee_allocations": [{"user_id": str(self.user.id), "allocation_percent": 60}],
            "agent_assignee_allocations": [{"agent_id": str(agent.id), "allocation_percent": 40}],
        }, format="json")
        self.assertEqual(mixed.status_code, 201, mixed.data)
        self.assertEqual(mixed.data["assignee_allocations"][0]["allocation_percent"], 60)
        self.assertEqual(mixed.data["assigned_agents"][0]["allocation_percent"], 40)
        invalid_split = self.client.patch(f"/api/v1/home/tasks/{mixed.data['id']}/", {
            "agent_assignee_allocations": [{"agent_id": str(agent.id), "allocation_percent": 30}],
        }, format="json")
        self.assertEqual(invalid_split.status_code, 400)

    def test_tasks_login_assignment_and_updates_across_accounts(self):
        password = "Valid-Password-983!"
        third = get_user_model().objects.create_user(email="external-task@example.test", full_name="External Task User", password=password)
        lead_membership = WorkspaceMembership.objects.get(workspace=self.workspace, user=self.user)
        member = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other)
        team = Team.objects.create(workspace=self.workspace, name="Isolated Delivery")
        TeamMembership.objects.create(team=team, membership=lead_membership)
        TeamMembership.objects.create(team=team, membership=member)

        def login(user):
            client = APIClient()
            result = client.post("/api/v1/auth/login/", {"email": user.email, "password": password}, format="json")
            self.assertEqual(result.status_code, 200, result.data)
            self.assertEqual(str(result.data["user"]["id"]), str(user.id))
            client.credentials(HTTP_AUTHORIZATION=f"Bearer {result.data['access']}", HTTP_X_WORKSPACE_ID=str(self.workspace.id))
            return client

        lead, assignee, external = login(self.user), login(self.other), login(third)
        workspace_url = f"/api/v1/workspaces/{self.workspace.id}/"
        member_url = f"{workspace_url}members/{member.id}/"
        manager = lead.patch(member_url, {"manager_id": str(self.user.id)}, format="json")
        self.assertEqual(manager.status_code, 200, manager.data)
        self.assertEqual(manager.data["manager_id"], str(self.user.id))

        parent = lead.post(f"{workspace_url}roles/", {"name": "Team operations", "permissions": {"manage_teams": True}}, format="json")
        self.assertEqual(parent.status_code, 201, parent.data)
        child = lead.post(f"{workspace_url}roles/", {"name": "Delivery coordinator", "parent": parent.data["id"], "permissions": {}}, format="json")
        self.assertEqual(child.status_code, 201, child.data)
        access = lead.patch(member_url, {"custom_role_id": child.data["id"]}, format="json")
        self.assertEqual(access.status_code, 200, access.data)
        self.assertEqual(assignee.post(f"{workspace_url}teams/", {"name": "Inherited team"}, format="json").status_code, 201)
        self.assertEqual(assignee.post(f"{workspace_url}roles/", {"name": "Restricted role"}, format="json").status_code, 403)
        self.assertEqual(assignee.patch(member_url, {"manager_id": None}, format="json").status_code, 403)
        override = lead.patch(member_url, {"permission_overrides": {"manage_teams": False}}, format="json")
        self.assertEqual(override.status_code, 200, override.data)
        self.assertEqual(assignee.post(f"{workspace_url}teams/", {"name": "Denied team"}, format="json").status_code, 403)

        url = "/api/v1/home/tasks/"
        created = lead.post(url, {"title": "Isolated assignment check", "team_id": str(team.id), "assignee_ids": [str(self.other.id)]}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(str(created.data["accountable_person_id"]), str(self.user.id))
        self.assertEqual(created.data["accountability_source"], "MANAGER")
        detail = f"{url}{created.data['id']}/"
        visible = assignee.get(detail)
        self.assertEqual(visible.status_code, 200, visible.data)
        self.assertEqual([str(user_id) for user_id in visible.data["assignee_ids"]], [str(self.other.id)])
        self.assertEqual(HomeInboxItem.objects.filter(user=self.other, title="A task was assigned to you", summary="Isolated assignment check").count(), 1)
        updated = assignee.patch(detail, {"description": "Updated by the signed-in assignee."}, format="json")
        self.assertEqual(updated.status_code, 200, updated.data)
        self.assertEqual(lead.get(detail).data["description"], "Updated by the signed-in assignee.")
        moved = assignee.patch(detail, {"status": "IN_PROGRESS"}, format="json")
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(lead.get(detail).data["status"], "IN_PROGRESS")
        subtask = lead.post(f"{detail}subtasks/", {"title": "Prepare handoff"}, format="json")
        self.assertEqual(subtask.status_code, 201, subtask.data)
        activity = assignee.get(f"{detail}activity/")
        self.assertEqual(activity.status_code, 200, activity.data)
        self.assertEqual([row["label"] for row in activity.data].count("Status changed"), 1)
        self.assertTrue(next(row for row in activity.data if row["label"] == "Status changed")["details"])
        self.assertIn("Assignment updated", [row["label"] for row in activity.data])
        self.assertEqual([row["label"] for row in activity.data].count("Subtask created"), 1)
        self.assertEqual(next(row for row in activity.data if row["label"] == "Subtask created")["details"], "")
        self.assertEqual(external.get(f"{detail}activity/").status_code, 403)
        assignee.patch(detail, {"status": "IN_PROGRESS"}, format="json")
        self.assertEqual(HomeInboxItem.objects.filter(user=self.user, title="Task status changed").count(), 1)
        self.assertFalse(HomeInboxItem.objects.filter(user__in=[self.other, third], title="Task status changed").exists())
        self.assertEqual(external.get(detail).status_code, 403)
        self.assertEqual(external.patch(detail, {"title": "Not authorized"}, format="json").status_code, 403)
        self.assertEqual(lead.get(detail).data["title"], "Isolated assignment check")

    def test_team_task_create_and_update_require_active_team_assignees_and_reviewers(self):
        membership = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other)
        team = Team.objects.create(workspace=self.workspace, name="Delivery")
        TeamMembership.objects.create(
            team=team,
            membership=WorkspaceMembership.objects.get(workspace=self.workspace, user=self.user),
        )
        task_url = "/api/v1/home/tasks/"

        invalid_assignee = self.client.post(task_url, {
            "title": "Invalid assignment", "team_id": str(team.id),
            "assignee_ids": [str(self.other.id)],
        }, format="json")
        self.assertEqual(invalid_assignee.status_code, 400, invalid_assignee.data)

        invalid_reviewer = self.client.post(task_url, {
            "title": "Invalid review", "team_id": str(team.id),
            "reviewer_ids": [str(self.other.id)],
        }, format="json")
        self.assertEqual(invalid_reviewer.status_code, 400, invalid_reviewer.data)

        TeamMembership.objects.create(team=team, membership=membership)
        created = self.client.post(task_url, {
            "title": "Valid team task", "team_id": str(team.id),
            "assignee_ids": [str(self.user.id)], "reviewer_ids": [str(self.other.id)],
            "accountable_person_id": str(self.user.id),
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)

        changed_assignee = self.client.patch(f"{task_url}{created.data['id']}/", {
            "assignee_ids": [str(self.other.id)],
        }, format="json")
        self.assertEqual(changed_assignee.status_code, 200, changed_assignee.data)
        TeamMembership.objects.filter(team=team, membership=membership).delete()

        rejected_assignment = self.client.patch(f"{task_url}{created.data['id']}/", {
            "assignee_ids": [str(self.user.id)],
        }, format="json")
        self.assertEqual(rejected_assignment.status_code, 400, rejected_assignment.data)
        reassigned = self.client.patch(f"{task_url}{created.data['id']}/", {
            "assignee_ids": [str(self.user.id)], "reviewer_ids": [],
        }, format="json")
        self.assertEqual(reassigned.status_code, 200, reassigned.data)
        rejected_reviewer = self.client.patch(f"{task_url}{created.data['id']}/", {
            "reviewer_ids": [str(self.other.id)],
        }, format="json")
        self.assertEqual(rejected_reviewer.status_code, 400, rejected_reviewer.data)
        metadata_update = self.client.patch(f"{task_url}{created.data['id']}/", {
            "title": "Metadata stays editable",
        }, format="json")
        self.assertEqual(metadata_update.status_code, 200, metadata_update.data)

    def test_workspace_header_scopes_tasks_and_rejects_non_members(self):
        created = self.client.post("/api/v1/home/tasks/", {"title": "Private to first workspace"}, format="json")
        first_workspace_id = str(HomeTask.objects.get(pk=created.data["id"]).workspace_id)
        comment_task = created.data["id"]
        self.assertEqual(self.client.post("/api/v1/home/task-statuses/", {"name": "Workspace-only"}, format="json").status_code, 201)
        self.assertEqual(self.client.post("/api/v1/home/posts/", {"title": "Private post", "body": "Workspace post"}, format="json").status_code, 201)
        starts = timezone.now() + timedelta(days=1)
        self.assertEqual(self.client.post("/api/v1/home/meetings/", {"title": "Workspace event", "starts_at": starts.isoformat(), "ends_at": (starts + timedelta(hours=1)).isoformat()}, format="json").status_code, 201)
        self.assertEqual(self.client.post("/api/v1/home/comments/", {"task": comment_task, "body": "Workspace comment"}, format="json").status_code, 201)
        second = self.client.post("/api/v1/workspaces/", {"name": "Second workspace"}, format="json")
        self.assertEqual(second.status_code, 201)
        second_workspace_id = second.data["id"]
        self.assertEqual(len(self.client.get("/api/v1/home/tasks/", HTTP_X_WORKSPACE_ID=second_workspace_id).data), 0)
        for endpoint in ("task-statuses/", "posts/", "meetings/", "comments/"):
            self.assertEqual(len(self.client.get(f"/api/v1/home/{endpoint}", HTTP_X_WORKSPACE_ID=second_workspace_id).data), 0, endpoint)
        self.assertEqual(len(self.client.get("/api/v1/home/tasks/", HTTP_X_WORKSPACE_ID=first_workspace_id).data), 1)
        denied = self.client.get("/api/v1/home/tasks/", HTTP_X_WORKSPACE_ID=str(self.other.owned_workspaces.get().id))
        self.assertEqual(denied.status_code, 403)
        malformed = self.client.get("/api/v1/home/tasks/", HTTP_X_WORKSPACE_ID="not-a-uuid")
        self.assertEqual(malformed.status_code, 403)

    def test_custom_statuses_and_self_assignment(self):
        status = self.client.post("/api/v1/home/task-statuses/", {"name": "Ready for review", "color": "#6655DD"}, format="json")
        self.assertEqual(status.status_code, 201)
        task = self.client.post("/api/v1/home/tasks/", {"title": "Review schema", "status": "Ready for review", "assignee_ids": [str(self.user.id)], "accountable_person_id": str(self.user.id)}, format="json")
        self.assertEqual(task.status_code, 201)
        self.assertEqual(task.data["status"], "Ready for review")
        self.assertEqual(task.data["assignee_ids"], [self.user.id])
        status_id = status.data["id"]
        self.assertEqual(self.client.patch(f"/api/v1/home/task-statuses/{status_id}/", {"category": "DONE"}, format="json").status_code, 400)
        renamed = self.client.patch(f"/api/v1/home/task-statuses/{status_id}/", {"name": "Reviewing"}, format="json")
        self.assertEqual(renamed.status_code, 200, renamed.data)
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{task.data['id']}/").data["status"], "Reviewing")
        self.assertEqual(self.client.post("/api/v1/home/task-statuses/", {"name": "DONE"}, format="json").status_code, 400)
        completed_status = self.client.post("/api/v1/home/task-statuses/", {"name": "Accepted", "category": "DONE"}, format="json")
        self.assertEqual(completed_status.status_code, 201, completed_status.data)
        closed_task = self.client.patch(f"/api/v1/home/tasks/{task.data['id']}/", {"status": "Accepted"}, format="json")
        self.assertEqual(closed_task.status_code, 200, closed_task.data)
        self.assertIsNotNone(closed_task.data["completed_at"])
        self.assertEqual(next(item for item in closed_task.data["available_statuses"] if item["code"] == "Accepted")["category"], "DONE")
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get("/api/v1/home/task-statuses/").data, [])

    def test_status_reorder_is_atomic_and_workspace_scoped(self):
        first = self.client.post("/api/v1/home/task-statuses/", {"name": "Reviewing", "category": "ACTIVE", "position": 0}, format="json")
        second = self.client.post("/api/v1/home/task-statuses/", {"name": "Quality Check", "category": "ACTIVE", "position": 1}, format="json")
        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 201)
        ids = [second.data["id"], first.data["id"]]
        reordered = self.client.post("/api/v1/home/task-statuses/reorder/", {"ids": ids}, format="json")
        self.assertEqual(reordered.status_code, 200, reordered.data)
        self.assertEqual(list(HomeTaskStatus.objects.filter(workspace=self.workspace).values_list("name", flat=True)), ["Quality Check", "Reviewing"])
        foreign = HomeTaskStatus.objects.create(workspace=self.other.owned_workspaces.get(), owner=self.other, name="Private status")
        invalid = self.client.post("/api/v1/home/task-statuses/reorder/", {"ids": [str(first.data["id"]), str(foreign.id)]}, format="json")
        self.assertEqual(invalid.status_code, 400)
        self.assertEqual(list(HomeTaskStatus.objects.filter(workspace=self.workspace).values_list("name", flat=True)), ["Quality Check", "Reviewing"])

    def test_subtask_creation_and_nested_listing(self):
        parent = self.client.post("/api/v1/home/tasks/", {"title": "Parent"}, format="json")
        child = self.client.post(f"/api/v1/home/tasks/{parent.data['id']}/subtasks/", {"title": "Child"}, format="json")
        self.assertEqual(child.status_code, 201)
        self.assertEqual(child.data["parent"], UUID(parent.data["id"]))
        detail = self.client.get(f"/api/v1/home/tasks/{parent.data['id']}/")
        self.assertEqual(len(detail.data["subtasks"]), 1)

    def test_task_composer_fields_and_dependencies_are_persisted_without_cycles(self):
        prerequisite = self.client.post("/api/v1/home/tasks/", {"title": "Prerequisite"}, format="json")
        created = self.client.post("/api/v1/home/tasks/", {
            "title": "Release", "task_type": "MILESTONE", "time_estimate_minutes": 90,
            "tags": ["launch", "launch"], "checklist": [{"text": "Review", "done": False}],
            "dependency_ids": [prerequisite.data["id"]],
            "assignee_ids": [str(self.user.id)], "reviewer_ids": [str(self.user.id)],
            "accountable_person_id": str(self.user.id),
            "dependency_buffer_minutes": 45,
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["task_type"], "MILESTONE")
        self.assertEqual(created.data["time_estimate_minutes"], 90)
        self.assertEqual(created.data["tags"], ["launch"])
        self.assertEqual(created.data["dependency_ids"], [UUID(prerequisite.data["id"])])
        self.assertEqual(created.data["assignee_ids"], [self.user.id])
        self.assertEqual(created.data["reviewer_ids"], [self.user.id])
        self.assertEqual(created.data["dependency_buffer_minutes"], 45)
        self.assertTrue(created.data["is_blocked"])
        self.assertIsNone(created.data["ready_at"])
        blocked_start = self.client.patch(f"/api/v1/home/tasks/{created.data['id']}/", {"status": "IN_PROGRESS"}, format="json")
        self.assertEqual(blocked_start.status_code, 409)
        self.assertIn("blocked", str(blocked_start.data).lower())
        mark_waiting = self.client.patch(f"/api/v1/home/tasks/{created.data['id']}/", {"status": "BLOCKED"}, format="json")
        self.assertEqual(mark_waiting.status_code, 200, mark_waiting.data)
        complete = self.client.patch(f"/api/v1/home/tasks/{prerequisite.data['id']}/", {"status": "DONE"}, format="json")
        self.assertEqual(complete.status_code, 200)
        ready = self.client.get(f"/api/v1/home/tasks/{created.data['id']}/")
        self.assertFalse(ready.data["is_blocked"])
        with_buffer = self.client.patch(f"/api/v1/home/tasks/{created.data['id']}/", {"dependency_buffer_minutes": 120}, format="json")
        self.assertEqual(with_buffer.status_code, 200)
        self.assertEqual(with_buffer.data["dependency_buffer_minutes"], 120)
        self.assertIsNotNone(with_buffer.data["ready_at"])
        cycle = self.client.patch(f"/api/v1/home/tasks/{prerequisite.data['id']}/", {"dependency_ids": [created.data["id"]]}, format="json")
        self.assertEqual(cycle.status_code, 400)

    def test_deploy_release_condition_and_edge_buffer_control_task_readiness(self):
        predecessor = self.client.post("/api/v1/home/tasks/", {"title": "Build"}, format="json")
        successor = self.client.post("/api/v1/home/tasks/", {"title": "Deploy", "dependency_ids": [predecessor.data["id"]]}, format="json")
        successor_id = successor.data["id"]
        predecessor_id = predecessor.data["id"]
        edge = self.client.post(f"/api/v1/home/tasks/{successor_id}/dependency-edges/", {
            "predecessor_id": predecessor_id, "relation_type": "FS", "release_condition": "DEPLOYED", "buffer_override_minutes": 60,
        }, format="json")
        self.assertEqual(edge.status_code, 201, edge.data)
        self.assertEqual(edge.data["release_condition"], "DEPLOYED")
        self.assertEqual(self.client.patch(f"/api/v1/home/tasks/{successor_id}/", {"status": "IN_PROGRESS"}, format="json").status_code, 409)
        self.client.patch(f"/api/v1/home/tasks/{predecessor_id}/", {"status": "DONE"}, format="json")
        still_waiting = self.client.get(f"/api/v1/home/tasks/{successor_id}/")
        self.assertEqual(still_waiting.data["readiness_state"], "WAITING_DEPENDENCY")
        failed = self.client.post(f"/api/v1/home/tasks/{predecessor_id}/deployments/", {"outcome": "FAILED", "environment": "staging", "version": "build-1"}, format="json")
        self.assertEqual(failed.status_code, 201, failed.data)
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{successor_id}/").data["readiness_state"], "WAITING_DEPENDENCY")
        deployed = self.client.post(f"/api/v1/home/tasks/{predecessor_id}/deployments/", {"outcome": "SUCCEEDED", "environment": "staging", "version": "build-2"}, format="json")
        self.assertEqual(deployed.status_code, 201, deployed.data)
        waiting_buffer = self.client.get(f"/api/v1/home/tasks/{successor_id}/")
        self.assertEqual(waiting_buffer.data["readiness_state"], "WAITING_BUFFER")
        self.assertIsNotNone(waiting_buffer.data["ready_at"])
        buffer_conflict = self.client.patch(f"/api/v1/home/tasks/{successor_id}/", {"status": "IN_PROGRESS"}, format="json")
        self.assertEqual(buffer_conflict.status_code, 409)
        self.assertEqual(buffer_conflict.data["detail"].code, "TASK_BUFFER_NOT_ELAPSED")
        self.client.post(f"/api/v1/home/tasks/{successor_id}/dependency-edges/", {
            "predecessor_id": predecessor_id, "relation_type": "FS", "release_condition": "DEPLOYED", "buffer_override_minutes": 0,
        }, format="json")
        ready = self.client.get(f"/api/v1/home/tasks/{successor_id}/")
        self.assertEqual(ready.data["readiness_state"], "READY")
        started = self.client.patch(f"/api/v1/home/tasks/{successor_id}/", {"status": "IN_PROGRESS"}, format="json")
        self.assertEqual(started.status_code, 200, started.data)
        revoked = self.client.post(f"/api/v1/home/tasks/{predecessor_id}/deployments/", {"outcome": "FAILED"}, format="json")
        self.assertEqual(revoked.status_code, 201)
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{successor_id}/").data["readiness_state"], "CONFLICT")

    def test_task_schedule_checkpoints_and_time_entries_are_scoped_and_validated(self):
        task = self.client.post("/api/v1/home/tasks/", {"title": "Ten day plan", "planned_duration_minutes": 4800, "planned_start_date": "2026-12-01", "time_estimate_minutes": 2880}, format="json")
        self.assertEqual(task.status_code, 201, task.data)
        self.assertEqual(task.data["planned_duration_minutes"], 4800)
        self.assertEqual(task.data["time_estimate_minutes"], 2880)
        self.assertIsNotNone(task.data["forecast_end_at"])
        task_id = task.data["id"]
        progress = self.client.post(f"/api/v1/home/tasks/{task_id}/progress-updates/", {"progress_percent": 25, "note": "First implementation slice completed"}, format="json")
        self.assertEqual(progress.status_code, 201, progress.data)
        self.assertEqual(progress.data["author_id"], str(self.user.id))
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{task_id}/").data["progress_percent"], 25)
        self.assertEqual(self.client.post(f"/api/v1/home/tasks/{task_id}/progress-updates/", {"progress_percent": 40, "note": "  "}, format="json").status_code, 400)
        self.assertEqual(len(self.client.get(f"/api/v1/home/tasks/{task_id}/progress-updates/").data), 1)
        checkpoint = self.client.post(f"/api/v1/home/tasks/{task_id}/checkpoints/", {"sequence": 1, "target_percent": 25, "title": "First delivery"}, format="json")
        self.assertEqual(checkpoint.status_code, 201, checkpoint.data)
        target_date = (timezone.now() + timedelta(days=2)).isoformat()
        checkpoint_update = self.client.patch(f"/api/v1/home/tasks/{task_id}/checkpoints/", {"checkpoint_id": checkpoint.data["id"], "target_at": target_date}, format="json")
        self.assertEqual(checkpoint_update.status_code, 200, checkpoint_update.data)
        self.assertIsNotNone(checkpoint_update.data["target_at"])
        duplicate = self.client.post(f"/api/v1/home/tasks/{task_id}/checkpoints/", {"sequence": 2, "target_percent": 25, "title": "Duplicate"}, format="json")
        self.assertEqual(duplicate.status_code, 400)
        entry = self.client.post(f"/api/v1/home/tasks/{task_id}/time-entries/", {"duration_minutes": 90, "note": "Planning"}, format="json")
        self.assertEqual(entry.status_code, 201, entry.data)
        self.assertEqual(entry.data["user_id"], str(self.user.id))
        self.assertEqual(self.client.post(f"/api/v1/home/tasks/{task_id}/time-entries/", {"duration_minutes": 0}, format="json").status_code, 400)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{task_id}/checkpoints/").status_code, 404)
        self.assertEqual(self.client.post(f"/api/v1/home/tasks/{task_id}/time-entries/", {"duration_minutes": 60}, format="json").status_code, 404)

    def test_work_plan_generator_splits_percentages_and_spreads_sprint_targets(self):
        created = self.client.post("/api/v1/home/tasks/", {
            "title": "Ten day sprint task", "planned_start_date": "2026-12-01", "planned_duration_minutes": 4800,
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        task_id = created.data["id"]
        path = f"/api/v1/home/tasks/{task_id}/work-plan/generate/"
        generated = self.client.post(path, {"slice_percent": 25, "start_date": "2026-12-01", "end_date": "2026-12-14"}, format="json")
        self.assertEqual(generated.status_code, 201, generated.data)
        self.assertEqual([item["weight_percent"] for item in generated.data["results"]], [25, 25, 25, 25])
        self.assertEqual([item["title"] for item in generated.data["results"]], ["Work slice 1", "Work slice 2", "Work slice 3", "Work slice 4"])
        self.assertEqual(generated.data["planned_percent"], 100)
        self.assertEqual(generated.data["results"][0]["target_at"][:10], "2026-12-03")
        self.assertEqual(generated.data["results"][-1]["target_at"][:10], "2026-12-14")
        duplicate = self.client.post(path, {"slice_percent": 30}, format="json")
        self.assertEqual(duplicate.status_code, 400)
        self.assertEqual(len(self.client.get(f"/api/v1/home/tasks/{task_id}/work-items/").data["results"]), 4)

    def test_work_plan_generator_rejects_manual_progress_and_invalid_date_ranges(self):
        task = self.client.post("/api/v1/home/tasks/", {"title": "Started task"}, format="json")
        task_id = task.data["id"]
        self.client.post(f"/api/v1/home/tasks/{task_id}/progress-updates/", {"progress_percent": 10, "note": "Started"}, format="json")
        path = f"/api/v1/home/tasks/{task_id}/work-plan/generate/"
        progress_conflict = self.client.post(path, {"slice_percent": 25}, format="json")
        self.assertEqual(progress_conflict.status_code, 400)
        self.assertIn("work_items", progress_conflict.data)
        invalid_range = self.client.post(path, {"slice_percent": 25, "start_date": "2026-12-10", "end_date": "2026-12-01"}, format="json")
        self.assertEqual(invalid_range.status_code, 400)

    def test_task_timer_is_exclusive_and_stop_records_time(self):
        task = self.client.post("/api/v1/home/tasks/", {"title": "Timed task"}, format="json")
        other_task = self.client.post("/api/v1/home/tasks/", {"title": "Second task"}, format="json")
        task_id = task.data["id"]
        started = self.client.post(f"/api/v1/home/tasks/{task_id}/timer/", {"note": "Build feature"}, format="json")
        self.assertEqual(started.status_code, 201, started.data)
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{task_id}/timer/").data["id"], started.data["id"])
        conflict = self.client.post(f"/api/v1/home/tasks/{other_task.data['id']}/timer/", {}, format="json")
        self.assertEqual(conflict.status_code, 400)
        HomeTaskTimer.objects.filter(pk=started.data["id"]).update(started_at=timezone.now() - timedelta(seconds=121))
        stopped = self.client.delete(f"/api/v1/home/tasks/{task_id}/timer/")
        self.assertEqual(stopped.status_code, 200, stopped.data)
        self.assertEqual(stopped.data["duration_minutes"], 3)
        self.assertEqual(stopped.data["note"], "Build feature")
        self.assertIsNone(self.client.get(f"/api/v1/home/tasks/{task_id}/timer/").data)

    def test_custom_task_fields_are_workspace_scoped_and_type_checked(self):
        task = self.client.post("/api/v1/home/tasks/", {"title": "Field task"}, format="json")
        definition = self.client.post("/api/v1/home/task-fields/", {"name": "Story points", "field_type": "NUMBER", "options": []}, format="json")
        self.assertEqual(definition.status_code, 201, definition.data)
        task_id = task.data["id"]
        field_id = definition.data["id"]
        listed = self.client.get(f"/api/v1/home/tasks/{task_id}/custom-fields/")
        self.assertEqual(listed.status_code, 200)
        self.assertEqual(listed.data[0]["name"], "Story points")
        self.assertIsNone(listed.data[0]["value"])
        saved = self.client.post(f"/api/v1/home/tasks/{task_id}/custom-fields/", {"field_id": field_id, "value": 8}, format="json")
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertEqual(saved.data["value"], 8)
        invalid = self.client.post(f"/api/v1/home/tasks/{task_id}/custom-fields/", {"field_id": field_id, "value": "eight"}, format="json")
        self.assertEqual(invalid.status_code, 400)

    def test_task_review_cycles_snapshot_reviewers_enforce_all_and_gate_completion(self):
        third = get_user_model().objects.create_user(email="reviewer3@example.test", full_name="Reviewer Three", password="Valid-Password-983!")
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other, role=WorkspaceMembership.Role.MEMBER)
        WorkspaceMembership.objects.create(workspace=self.workspace, user=third, role=WorkspaceMembership.Role.MEMBER)
        self.client.defaults["HTTP_X_WORKSPACE_ID"] = str(self.workspace.id)
        task = self.client.post("/api/v1/home/tasks/", {
            "title": "Reviewable task", "reviewer_ids": [str(self.other.id), str(third.id)],
            "review_policy": "ALL", "review_quorum": 2,
        }, format="json")
        self.assertEqual(task.status_code, 201, task.data)
        task_id = task.data["id"]
        self.assertEqual(set(task.data["reviewer_ids"]), {self.other.id, third.id})
        self.assertEqual(self.client.patch(f"/api/v1/home/tasks/{task_id}/", {"status": "DONE"}, format="json").status_code, 400)
        cycle = self.client.post(f"/api/v1/home/tasks/{task_id}/reviews/", {}, format="json")
        self.assertEqual(cycle.status_code, 201, cycle.data)
        cycle_id = cycle.data["id"]
        self.assertEqual(cycle.data["policy"], "ALL")
        spectator = get_user_model().objects.create_user(email="spectator@example.test", full_name="Spectator", password="Valid-Password-983!")
        WorkspaceMembership.objects.create(workspace=self.workspace, user=spectator, role=WorkspaceMembership.Role.MEMBER)
        self.client.force_authenticate(spectator)
        not_reviewer = self.client.post(f"/api/v1/home/tasks/{task_id}/review-cycles/{cycle_id}/decision/", {"decision": "APPROVE"}, format="json")
        self.assertEqual(not_reviewer.status_code, 403, not_reviewer.data)
        self.client.force_authenticate(self.other)
        first_approval = self.client.post(f"/api/v1/home/tasks/{task_id}/review-cycles/{cycle_id}/decision/", {"decision": "APPROVE"}, format="json")
        self.assertEqual(first_approval.status_code, 200, first_approval.data)
        self.assertEqual(first_approval.data["state"], "PENDING")
        duplicate = self.client.post(f"/api/v1/home/tasks/{task_id}/review-cycles/{cycle_id}/decision/", {"decision": "APPROVE"}, format="json")
        self.assertEqual(duplicate.status_code, 400)
        self.client.force_authenticate(third)
        final_approval = self.client.post(f"/api/v1/home/tasks/{task_id}/review-cycles/{cycle_id}/decision/", {"decision": "APPROVE"}, format="json")
        self.assertEqual(final_approval.data["state"], "APPROVED")
        self.client.force_authenticate(self.user)
        closed = self.client.patch(f"/api/v1/home/tasks/{task_id}/", {"status": "DONE"}, format="json")
        self.assertEqual(closed.status_code, 200, closed.data)
        any_policy = self.client.patch(f"/api/v1/home/tasks/{task_id}/", {"status": "TODO", "review_policy": "ANY"}, format="json")
        self.assertEqual(any_policy.status_code, 200, any_policy.data)
        next_cycle = self.client.post(f"/api/v1/home/tasks/{task_id}/reviews/", {}, format="json")
        self.assertEqual(next_cycle.status_code, 201, next_cycle.data)
        self.client.force_authenticate(self.other)
        missing_reason = self.client.post(f"/api/v1/home/tasks/{task_id}/review-cycles/{next_cycle.data['id']}/decision/", {"decision": "CHANGES_REQUESTED"}, format="json")
        self.assertEqual(missing_reason.status_code, 400)
        changes = self.client.post(f"/api/v1/home/tasks/{task_id}/review-cycles/{next_cycle.data['id']}/decision/", {"decision": "CHANGES_REQUESTED", "note": "Add rollback coverage"}, format="json")
        self.assertEqual(changes.status_code, 200, changes.data)
        self.assertEqual(changes.data["state"], "CHANGES_REQUESTED")

    def test_task_hierarchy_rejects_cycles(self):
        parent = self.client.post("/api/v1/home/tasks/", {"title": "Parent"}, format="json")
        child = self.client.post(f"/api/v1/home/tasks/{parent.data['id']}/subtasks/", {"title": "Child"}, format="json")
        self.assertEqual(self.client.patch(f"/api/v1/home/tasks/{parent.data['id']}/", {"parent": parent.data["id"]}, format="json").status_code, 400)
        response = self.client.patch(f"/api/v1/home/tasks/{parent.data['id']}/", {"parent": child.data["id"]}, format="json")
        self.assertEqual(response.status_code, 400)

    def test_inbox_state_actions_and_owner_isolation(self):
        item = HomeInboxItem.objects.create(user=self.user, workspace=self.workspace, title="Mention")
        response = self.client.post(f"/api/v1/home/inbox/{item.id}/state/", {"state": "LATER"}, format="json")
        self.assertEqual(response.status_code, 200)
        item.refresh_from_db()
        self.assertEqual(item.state, HomeInboxItem.State.LATER)
        self.assertTrue(item.is_read)
        item.is_read = False
        item.save(update_fields=("is_read",))
        self.assertEqual(self.client.post(f"/api/v1/home/inbox/{item.id}/read/", {"is_read": True}, format="json").status_code, 200)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.post(f"/api/v1/home/inbox/{item.id}/state/", {"state": "CLEARED"}, format="json").status_code, 404)

    def test_inbox_notifications_and_clear_all_follow_selected_workspace(self):
        second = self.other.owned_workspaces.get()
        WorkspaceMembership.objects.create(workspace=second, user=self.user, role=WorkspaceMembership.Role.ADMIN)
        first = HomeInboxItem.objects.create(user=self.user, workspace=self.workspace, title="First workspace update")
        other = HomeInboxItem.objects.create(user=self.user, workspace=second, title="Second workspace update")
        legacy = HomeInboxItem.objects.create(user=self.user, title="Unassigned historical update")
        headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.id)}
        url = "/api/v1/home/inbox/"
        response = self.client.get(url, **headers)
        rows = response.data.get("results", []) if isinstance(response.data, dict) else response.data
        self.assertEqual([row["id"] for row in rows], [str(first.id)])
        self.assertEqual(self.client.get("/api/v1/home/overview/all-tasks/", **headers).data["counts"]["unread_inbox"], 1)
        self.assertEqual(self.client.post(f"{url}{other.id}/read/", {"is_read": True}, format="json", **headers).status_code, 404)
        self.assertEqual(self.client.post(url + "clear_all/", **headers).status_code, 204)
        self.assertEqual(HomeInboxItem.objects.get(pk=first.id).state, HomeInboxItem.State.CLEARED)
        self.assertFalse(HomeInboxItem.objects.get(pk=other.id).is_read)
        self.assertTrue(HomeInboxItem.objects.filter(pk=legacy.id).exists())

    def test_posts_and_meetings_are_saved_and_meeting_times_validated(self):
        post = self.client.post("/api/v1/home/posts/", {"title": "Update", "body": "Release is ready"}, format="json")
        self.assertEqual(post.status_code, 201)
        self.assertEqual(HomePost.objects.get(pk=post.data["id"]).author, self.user)
        start = timezone.now() + timedelta(days=1)
        meeting = self.client.post("/api/v1/home/meetings/", {"title": "Planning", "starts_at": start.isoformat(), "ends_at": (start + timedelta(hours=1)).isoformat()}, format="json")
        self.assertEqual(meeting.status_code, 201)
        invalid = self.client.post("/api/v1/home/meetings/", {"title": "Invalid", "starts_at": start.isoformat(), "ends_at": start.isoformat()}, format="json")
        self.assertEqual(invalid.status_code, 400)

    def test_post_mentions_notify_workspace_members_and_reject_external_users(self):
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other, role=WorkspaceMembership.Role.MEMBER)
        response = self.client.post("/api/v1/home/posts/", {"title": "Release update", "body": "Hi @Other User", "mentioned_user_ids": [str(self.other.id)]}, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual([str(user_id) for user_id in response.data["mentioned_user_ids"]], [str(self.other.id)])
        notice = HomeInboxItem.objects.get(user=self.other)
        self.assertEqual(notice.title, "You were mentioned")
        self.assertIn("Release update", notice.summary)
        everyone = self.client.post("/api/v1/home/posts/", {"title": "Workspace news", "body": "@all", "mention_all": True}, format="json")
        self.assertEqual(everyone.status_code, 201, everyone.data)
        self.assertEqual(HomeInboxItem.objects.filter(user=self.other, title="You were mentioned").count(), 2)

    def test_workspace_members_cannot_manage_shared_posts_or_meetings(self):
        from apps.workspaces.models import WorkspaceMembership
        member = get_user_model().objects.create_user(email="shared-member@example.test", full_name="Member", password="Safe-Password-654!23")
        WorkspaceMembership.objects.create(workspace=self.workspace, user=member, role=WorkspaceMembership.Role.MEMBER)
        start = timezone.now() + timedelta(days=1)
        post = self.client.post("/api/v1/home/posts/", {"title": "Admin post", "body": "Announcement"}, format="json")
        meeting = self.client.post("/api/v1/home/meetings/", {"title": "Admin meeting", "starts_at": start.isoformat(), "ends_at": (start + timedelta(hours=1)).isoformat()}, format="json")
        self.client.force_authenticate(member)
        headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.id)}
        self.assertEqual(self.client.get("/api/v1/home/posts/", **headers).status_code, 200)
        self.assertEqual(self.client.get("/api/v1/home/meetings/", **headers).status_code, 200)
        self.assertEqual(self.client.post("/api/v1/home/posts/", {"title": "Member post", "body": "Should be denied"}, format="json", **headers).status_code, 403)
        self.assertEqual(self.client.patch(f"/api/v1/home/posts/{post.data['id']}/", {"body": "Changed"}, format="json", **headers).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/v1/home/posts/{post.data['id']}/", **headers).status_code, 403)
        self.assertEqual(self.client.post("/api/v1/home/meetings/", {"title": "Member event", "starts_at": start.isoformat(), "ends_at": (start + timedelta(hours=1)).isoformat()}, format="json", **headers).status_code, 403)
        self.assertEqual(self.client.patch(f"/api/v1/home/meetings/{meeting.data['id']}/", {"notes": "Changed"}, format="json", **headers).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/v1/home/meetings/{meeting.data['id']}/", **headers).status_code, 403)

    def test_comment_views_filter_replies_and_assignees(self):
        task = HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Commented task")
        root = self.client.post("/api/v1/home/comments/", {"task": str(task.id), "body": "Root"}, format="json")
        self.assertEqual(root.status_code, 201)
        reply = self.client.post("/api/v1/home/comments/", {"task": str(task.id), "body": "Reply", "parent": root.data["id"], "assignee": str(self.user.id)}, format="json")
        self.assertEqual(reply.status_code, 201)
        self.assertEqual(len(self.client.get("/api/v1/home/comments/?section=replies").data), 1)
        self.assertEqual(len(self.client.get("/api/v1/home/comments/?section=assigned").data), 1)
        changed = self.client.post(f"/api/v1/home/comments/{reply.data['id']}/read/", {"is_read": True}, format="json")
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(len(self.client.get("/api/v1/home/comments/?section=replies&read=true").data), 1)

    def test_comments_restrict_assignment_and_reply_thread(self):
        task = HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Comment task")
        other_task = HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Other task")
        root = self.client.post("/api/v1/home/comments/", {"task": str(task.id), "body": "Root"}, format="json")
        denied_assignee = self.client.post("/api/v1/home/comments/", {"task": str(task.id), "body": "Not assigned", "assignee": str(self.other.id)}, format="json")
        self.assertEqual(denied_assignee.status_code, 400)
        denied_parent = self.client.post("/api/v1/home/comments/", {"task": str(other_task.id), "body": "Wrong thread", "parent": root.data["id"]}, format="json")
        self.assertEqual(denied_parent.status_code, 400)

    def test_comments_can_be_scoped_to_a_visible_task(self):
        first = HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="First task")
        second = HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Second task")
        for task, body in ((first, "First thread"), (second, "Second thread")):
            response = self.client.post("/api/v1/home/comments/", {"task": str(task.id), "body": body}, format="json")
            self.assertEqual(response.status_code, 201)

        response = self.client.get(f"/api/v1/home/comments/?task={first.id}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([comment["body"] for comment in response.data], ["First thread"])
        self.assertEqual(self.client.get("/api/v1/home/comments/?task=not-a-uuid").status_code, 400)


class IntegrationOAuthServiceTests(APITestCase):
    def setUp(self):
        from django.contrib.auth import get_user_model
        self.user = get_user_model().objects.create_user(email="oauth@example.test", full_name="OAuth User", password="Valid-Password-983!")
        self.workspace = self.user.owned_workspaces.get()
        self.client.force_authenticate(self.user)

    def test_connector_routes_keep_the_existing_connect_status_and_disconnect_contract(self):
        from urllib.parse import parse_qs, urlparse
        from cryptography.fernet import Fernet
        from django.test import override_settings
        from unittest.mock import patch
        from apps.home.integrations.base import ExternalAccount, TokenSet
        from apps.home.integrations.registry import providers
        from apps.home.models import IntegrationConnection

        key = Fernet.generate_key().decode("ascii")
        config = {
            "DEBUG": False,
            "CONNECTOR_TOKEN_ENCRYPTION_KEY": key,
            "CONNECTOR_TOKEN_ENCRYPTION_KEYS": "",
            "MICROSOFT_CLIENT_ID": "microsoft-client",
            "MICROSOFT_CLIENT_SECRET": "microsoft-secret",
            "MICROSOFT_REDIRECT_URI": "https://app.example.test/api/v1/home/teams/callback/",
            "ZOOM_CLIENT_ID": "zoom-client",
            "ZOOM_CLIENT_SECRET": "zoom-secret",
            "ZOOM_REDIRECT_URI": "https://app.example.test/api/v1/home/zoom/callback/",
        }
        with override_settings(**config):
            for key_name, provider_name in (("teams", "microsoft"), ("zoom", "zoom")):
                connect_response = self.client.post(f"/api/v1/home/{key_name}/connect/", {}, format="json")
                self.assertEqual(connect_response.status_code, 200, connect_response.data)
                parsed = parse_qs(urlparse(connect_response.data["authorization_url"]).query)
                self.assertIn("code_challenge", parsed)
                provider = providers.get(provider_name)
                token_set = TokenSet("access-token", "refresh-token", 2700, scopes=provider.default_scopes)
                with patch.object(provider, "exchange_code", return_value=token_set), patch.object(
                    provider, "fetch_account_info", return_value=ExternalAccount(f"{provider_name}-account", f"{provider_name}@example.test", f"{provider_name.title()} Account")
                ):
                    callback = self.client.get(f"/api/v1/home/{key_name}/callback/?state={parsed['state'][0]}&code=authorization-code", secure=True)
                self.assertEqual(callback.status_code, 302)
                self.assertIn(f"{key_name}=connected", callback["Location"])
                status_response = self.client.get(f"/api/v1/home/{key_name}/status/")
                self.assertEqual(status_response.status_code, 200, status_response.data)
                self.assertTrue(status_response.data["configured"])
                self.assertTrue(status_response.data["connected"])
                self.assertEqual(status_response.data["account"]["email"], f"{provider_name}@example.test")
                connection = IntegrationConnection.objects.get(workspace=self.workspace, user=self.user, provider=provider_name)
                self.assertTrue(connection.access_token_encrypted)
                if provider_name == "zoom":
                    with patch.object(provider, "revoke") as revoke:
                        disconnected = self.client.post("/api/v1/home/zoom/disconnect/", {}, format="json")
                    self.assertEqual(disconnected.status_code, 204)
                    revoke.assert_called_once()
                else:
                    disconnected = self.client.post("/api/v1/home/teams/disconnect/", {}, format="json")
                    self.assertEqual(disconnected.status_code, 204)
                self.assertFalse(IntegrationConnection.objects.filter(pk=connection.pk).exists())


    def test_account_connector_lifecycle(self):
        from urllib.parse import parse_qs, urlparse
        from cryptography.fernet import Fernet
        from django.test import override_settings
        from rest_framework.test import APIClient
        from unittest.mock import patch
        from apps.home.integrations.base import ExternalAccount, TokenSet
        from apps.home.integrations.registry import providers
        from apps.home.models import IntegrationConnection

        expected_scopes = {
            "gmail": "https://www.googleapis.com/auth/gmail.metadata", "github": "offline_access",
            "figma": "current_user:read", "outlook-calendar": "Calendars.ReadBasic", "outlook-mail": "Mail.ReadBasic",
        }
        for name, required_scope in expected_scopes.items():
            with self.subTest(provider=name):
                prefix = f"/api/v1/home/{name}/"
                callback_uri = f"https://app.example.test{prefix}callback/"
                setting_prefix = name.upper().replace("-", "_")
                settings = {f"{setting_prefix}_CLIENT_ID": "fake-id", f"{setting_prefix}_CLIENT_SECRET": "fake-secret", f"{setting_prefix}_REDIRECT_URI": callback_uri}
                with override_settings(DEBUG=False, CONNECTOR_TOKEN_ENCRYPTION_KEY=Fernet.generate_key().decode(), CONNECTOR_TOKEN_ENCRYPTION_KEYS="", **settings):
                    begin = self.client.post(f"{prefix}connect/", {}, format="json")
                    self.assertEqual(begin.status_code, 200, begin.data)
                    query = parse_qs(urlparse(begin.data["authorization_url"]).query)
                    self.assertEqual(query["redirect_uri"], [callback_uri])
                    self.assertEqual(query["code_challenge_method"], ["S256"])
                    self.assertIn(required_scope, query["scope"][0].split())
                    for excessive in ("repo", "file_content:read", "Mail.Send", "Mail.ReadWrite", "Calendars.ReadWrite"):
                        self.assertNotIn(excessive, query["scope"][0].split())
                    path = f"{prefix}callback/?state={query['state'][0]}&code=test-code"
                    other_browser = APIClient()
                    self.assertIn(f"{name}=state_error", other_browser.get(path, secure=True)["Location"])
                    provider = providers.get(name)
                    with patch.object(provider, "exchange_code", return_value=TokenSet("fake-access", "fake-refresh")), patch.object(provider, "fetch_account_info", return_value=ExternalAccount("account-id", "person@example.test", "Example account")), patch.object(provider, "verify_connection") as verify:
                        completed = self.client.get(path, secure=True)
                        self.assertIn(f"{name}=connected", completed["Location"])
                        connected = self.client.get(f"{prefix}status/").data
                        self.assertTrue(connected["connected"])
                        self.assertNotIn("access_token", connected)
                        self.assertEqual(self.client.post(f"{prefix}check/", {}, format="json").data, {"verified": True})
                        verify.assert_called_with("fake-access")
                    row = IntegrationConnection.objects.get(workspace=self.workspace, user=self.user, provider=name)
                    self.assertNotEqual(row.access_token_encrypted, "fake-access")
                    self.assertNotEqual(row.refresh_token_encrypted, "fake-refresh")
                    with patch.object(provider, "revoke") as revoke:
                        self.assertEqual(self.client.post(f"{prefix}disconnect/", {}, format="json").status_code, 204)
                        if name == "gmail":
                            revoke.assert_called_once_with("fake-refresh")
                    self.assertFalse(self.client.get(f"{prefix}status/").data["connected"])

    def test_figma_exchanges_and_refreshes_using_documented_basic_auth_endpoints(self):
        from unittest.mock import patch
        from django.test import override_settings
        from apps.home.integrations.registry import providers

        provider = providers.get("figma")
        with override_settings(FIGMA_CLIENT_ID="test-id", FIGMA_CLIENT_SECRET="test-secret"):
            with patch("apps.home.integrations.providers.request_json", side_effect=[
                {"access_token": "first", "refresh_token": "refresh", "expires_in": 90},
                {"access_token": "second", "expires_in": 180},
                {"id": "figma-profile", "handle": "Designer", "email": "designer@example.test"},
            ]) as request:
                self.assertEqual(provider.exchange_code("test-code", "test-verifier").refresh_token, "refresh")
                self.assertEqual(provider.refresh("refresh").access_token, "second")
                self.assertEqual(provider.fetch_account_info("second").id, "figma-profile")
                first, second, profile = request.call_args_list
                self.assertEqual(first.args[1], "https://api.figma.com/v1/oauth/token")
                self.assertEqual(first.kwargs["form"]["code_verifier"], "test-verifier")
                self.assertTrue(first.kwargs["basic_auth"])
                self.assertEqual(second.args[1], "https://api.figma.com/v1/oauth/refresh")
                self.assertEqual(second.kwargs["form"], {"refresh_token": "refresh"})
                self.assertTrue(second.kwargs["basic_auth"])
                self.assertEqual(profile.args[1], "https://api.figma.com/v1/me")

    def test_google_oauth_connect_callback_and_redirect_uri(self):
        from urllib.parse import parse_qs, urlparse
        from cryptography.fernet import Fernet
        from django.test import override_settings
        from unittest.mock import patch
        from apps.home.integrations.base import ExternalAccount, TokenSet
        from apps.home.integrations.registry import providers
        from apps.home.models import IntegrationConnection

        key = Fernet.generate_key().decode("ascii")
        redirect_uri = "https://app.example.test/api/v1/home/google/callback/"
        with override_settings(
            DEBUG=False,
            CONNECTOR_TOKEN_ENCRYPTION_KEY=key,
            CONNECTOR_TOKEN_ENCRYPTION_KEYS="",
            GOOGLE_CLIENT_ID="google-client",
            GOOGLE_CLIENT_SECRET="google-secret",
            GOOGLE_REDIRECT_URI=redirect_uri,
        ):
            connect = self.client.post("/api/v1/home/google/connect/", {}, format="json")
            self.assertEqual(connect.status_code, 200, connect.data)
            parsed = parse_qs(urlparse(connect.data["authorization_url"]).query)
            self.assertEqual(parsed["redirect_uri"], [redirect_uri])
            self.assertIn("https://www.googleapis.com/auth/calendar.events.readonly", parsed["scope"][0])
            self.assertEqual(parsed["access_type"], ["offline"])
            state_cookie = next(name for name in connect.cookies if name.startswith("workboard_oauth_google_calendar_"))
            self.assertTrue(connect.cookies[state_cookie]["httponly"])
            self.assertEqual(connect.cookies[state_cookie]["samesite"], "Lax")

            provider = providers.get("google-calendar")
            tokens = TokenSet("google-access", "google-refresh", 2700, scopes=provider.default_scopes)
            with patch.object(provider, "exchange_code", return_value=tokens), patch.object(
                provider, "fetch_account_info", return_value=ExternalAccount("google-user", "google@example.test", "Google User")
            ):
                callback = self.client.get(
                    f"/api/v1/home/google/callback/?state={parsed['state'][0]}&code=authorization-code",
                    secure=True,
                )
            self.assertEqual(callback.status_code, 302)
            self.assertIn("google-calendar=connected", callback["Location"])
            connection = IntegrationConnection.objects.get(workspace=self.workspace, user=self.user, provider="google-calendar")
            self.assertTrue(connection.access_token_encrypted)
            status_response = self.client.get("/api/v1/home/google/status/")
            self.assertTrue(status_response.data["connected"])
            self.assertEqual(status_response.data["redirect_uri"], redirect_uri)

    def test_google_oauth_callback_rejects_state_from_another_browser(self):
        from urllib.parse import parse_qs, urlparse
        from cryptography.fernet import Fernet
        from django.test import override_settings
        from apps.home.models import IntegrationConnection

        key = Fernet.generate_key().decode("ascii")
        with override_settings(
            DEBUG=False,
            CONNECTOR_TOKEN_ENCRYPTION_KEY=key,
            CONNECTOR_TOKEN_ENCRYPTION_KEYS="",
            GOOGLE_CLIENT_ID="google-client",
            GOOGLE_CLIENT_SECRET="google-secret",
            GOOGLE_REDIRECT_URI="https://app.example.test/api/v1/home/google/callback/",
        ):
            connect = self.client.post("/api/v1/home/google/connect/", {}, format="json")
            parsed = parse_qs(urlparse(connect.data["authorization_url"]).query)
            cookie_name = next(name for name in connect.cookies if name.startswith("workboard_oauth_google_calendar_"))
            self.client.cookies[cookie_name] = "not-the-authorized-state"
            callback = self.client.get(
                f"/api/v1/home/google/callback/?state={parsed['state'][0]}&code=authorization-code",
                secure=True,
            )
            self.assertIn("google-calendar=state_error", callback["Location"])
            self.assertFalse(IntegrationConnection.objects.filter(workspace=self.workspace, user=self.user, provider="google-calendar").exists())

    def test_oauth_state_is_hashed_one_time_provider_scoped_and_pkce_is_requested(self):
        from urllib.parse import parse_qs, urlparse
        from cryptography.fernet import Fernet
        from django.test import override_settings
        from apps.home.integrations.service import start_oauth, consume_oauth_state
        from apps.home.models import IntegrationOAuthState
        from apps.home.integrations.security import hash_state

        key = Fernet.generate_key().decode("ascii")
        with override_settings(
            CONNECTOR_TOKEN_ENCRYPTION_KEY=key,
            CONNECTOR_TOKEN_ENCRYPTION_KEYS="",
            ZOOM_CLIENT_ID="zoom-client",
            ZOOM_CLIENT_SECRET="zoom-secret",
            ZOOM_REDIRECT_URI="https://app.example.test/api/v1/home/zoom/callback/",
            DEBUG=False,
        ):
            authorization_url, scopes = start_oauth("zoom", self.workspace, self.user)
            query = parse_qs(urlparse(authorization_url).query)
            self.assertEqual(query["code_challenge_method"], ["S256"])
            self.assertEqual(query["scope"], [" ".join(scopes)])
            raw_state = query["state"][0]
            state_row = IntegrationOAuthState.objects.get(state_hash=hash_state(raw_state))
            self.assertNotEqual(state_row.state_hash, raw_state)
            self.assertTrue(state_row.code_verifier)
            self.assertIsNone(consume_oauth_state("microsoft", raw_state))
            consumed = consume_oauth_state("zoom", raw_state)
            self.assertEqual(consumed.workspace_id, self.workspace.id)
            self.assertIsNone(consume_oauth_state("zoom", raw_state))

    def test_access_token_is_cached_until_expiry_margin_then_rotated_token_is_saved(self):
        from cryptography.fernet import Fernet
        from django.test import override_settings
        from unittest.mock import Mock, patch
        from apps.home.integrations.base import TokenSet
        from apps.home.integrations.security import decrypt, encrypt
        from apps.home.integrations.service import valid_access_token
        from apps.home.models import IntegrationConnection

        key = Fernet.generate_key().decode("ascii")
        with override_settings(CONNECTOR_TOKEN_ENCRYPTION_KEY=key, CONNECTOR_TOKEN_ENCRYPTION_KEYS=""):
            connection = IntegrationConnection.objects.create(
                provider="zoom", workspace=self.workspace, user=self.user,
                external_account_id="zoom-user", refresh_token_encrypted=encrypt("old-refresh"),
                access_token_encrypted=encrypt("cached-access"), expires_at=timezone.now() + timedelta(minutes=30),
                scopes=["meeting:read:list_meetings"],
            )
            provider = Mock()
            with patch("apps.home.integrations.service.providers.get", return_value=provider):
                self.assertEqual(valid_access_token(connection.id, workspace_id=self.workspace.id, user_id=self.user.id, provider_name="zoom"), "cached-access")
                provider.refresh.assert_not_called()
                IntegrationConnection.objects.filter(pk=connection.pk).update(expires_at=timezone.now() - timedelta(seconds=1))
                provider.refresh.return_value = TokenSet("new-access", "new-refresh", 1800, "Bearer", ("meeting:read:list_meetings",))
                self.assertEqual(valid_access_token(connection.id, workspace_id=self.workspace.id, user_id=self.user.id, provider_name="zoom"), "new-access")
            connection.refresh_from_db()
            self.assertEqual(decrypt(connection.access_token_encrypted), "new-access")
            self.assertEqual(decrypt(connection.refresh_token_encrypted), "new-refresh")
            self.assertGreater(connection.expires_at, timezone.now())

    def test_transient_refresh_failure_preserves_connection_and_rejected_grant_expires_it(self):
        from cryptography.fernet import Fernet
        from django.test import override_settings
        from rest_framework.exceptions import ValidationError
        from unittest.mock import Mock, patch
        from apps.home.integrations.http import ProviderHTTPError
        from apps.home.integrations.security import encrypt
        from apps.home.integrations.service import valid_access_token
        from apps.home.models import IntegrationConnection

        key = Fernet.generate_key().decode("ascii")
        with override_settings(CONNECTOR_TOKEN_ENCRYPTION_KEY=key, CONNECTOR_TOKEN_ENCRYPTION_KEYS=""):
            connection = IntegrationConnection.objects.create(
                provider="zoom", workspace=self.workspace, user=self.user,
                refresh_token_encrypted=encrypt("refresh-token"), expires_at=timezone.now() - timedelta(seconds=1),
            )
            provider = Mock()
            with patch("apps.home.integrations.service.providers.get", return_value=provider):
                provider.refresh.side_effect = ProviderHTTPError("Zoom", 503)
                with self.assertRaises(ValidationError):
                    valid_access_token(connection.id, workspace_id=self.workspace.id, user_id=self.user.id, provider_name="zoom")
                connection.refresh_from_db()
                self.assertEqual(connection.status, IntegrationConnection.Status.ACTIVE)
                provider.refresh.side_effect = ProviderHTTPError("Zoom", 400)
                with self.assertRaises(ValidationError):
                    valid_access_token(connection.id, workspace_id=self.workspace.id, user_id=self.user.id, provider_name="zoom")
            connection.refresh_from_db()
            self.assertEqual(connection.status, IntegrationConnection.Status.EXPIRED)


class ZoomTokenRequestTests(APITestCase):
    @patch("apps.home.zoom.urllib.request.urlopen")
    def test_token_exchange_posts_form_parameters_in_request_body(self, urlopen):
        from django.test import override_settings
        from apps.home.zoom import _token
        from urllib.parse import parse_qs

        response = type("Response", (), {"read": lambda self: b'{"access_token":"test-token"}', "__enter__": lambda self: self, "__exit__": lambda self, *_: None})()
        urlopen.return_value = response
        with override_settings(ZOOM_CLIENT_ID="client-id", ZOOM_CLIENT_SECRET="client-secret"):
            result = _token({"grant_type": "authorization_code", "code": "code-value", "redirect_uri": "https://app.test/callback"})
        request = urlopen.call_args.args[0]
        self.assertEqual(result["access_token"], "test-token")
        self.assertEqual(request.full_url, "https://zoom.us/oauth/token")
        self.assertEqual(parse_qs(request.data.decode()), {"grant_type": ["authorization_code"], "code": ["code-value"], "redirect_uri": ["https://app.test/callback"]})

