from datetime import timedelta
from uuid import UUID

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APITestCase
from apps.workspaces.models import Team, TeamAgentMembership, TeamMembership, WorkspaceAgent, WorkspaceMembership

from .models import HomeInboxItem, HomeMeeting, HomePost, HomeTask, HomeTaskAgentAssignment, HomeTaskStatus, HomeTaskTimer


class HomeApiTests(APITestCase):
    def setUp(self):
        User = get_user_model()
        self.user = User.objects.create_user(email="home@example.test", full_name="Home User", password="Valid-Password-983!")
        self.other = User.objects.create_user(email="other@example.test", full_name="Other User", password="Valid-Password-983!")
        self.workspace = self.user.owned_workspaces.get()
        self.client.force_authenticate(self.user)

    def test_overview_is_authenticated_and_returns_counts(self):
        HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Open task")
        HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Overdue task", due_at=timezone.now() - timedelta(days=1))
        HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Done task", status=HomeTask.Status.DONE, due_at=timezone.now() - timedelta(days=1))
        HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Completed from workflow", status=HomeTask.Status.IN_PROGRESS, completed_at=timezone.now())
        HomeTask.objects.create(owner=self.user, workspace=self.workspace, title="Archived task", due_at=timezone.now() - timedelta(days=2), archived_at=timezone.now())
        HomeInboxItem.objects.create(user=self.user, title="Update")
        HomeInboxItem.objects.create(user=self.user, title="Read update", is_read=True)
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
        task = self.client.post("/api/v1/home/tasks/", {"title": "Review schema", "status": "Ready for review", "assignee_ids": [str(self.user.id)]}, format="json")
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
        second = self.client.post("/api/v1/home/task-statuses/", {"name": "Testing", "category": "ACTIVE", "position": 1}, format="json")
        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 201)
        ids = [second.data["id"], first.data["id"]]
        reordered = self.client.post("/api/v1/home/task-statuses/reorder/", {"ids": ids}, format="json")
        self.assertEqual(reordered.status_code, 200, reordered.data)
        self.assertEqual(list(HomeTaskStatus.objects.filter(workspace=self.workspace).values_list("name", flat=True)), ["Testing", "Reviewing"])
        foreign = HomeTaskStatus.objects.create(workspace=self.other.owned_workspaces.get(), owner=self.other, name="Private status")
        invalid = self.client.post("/api/v1/home/task-statuses/reorder/", {"ids": [str(first.data["id"]), str(foreign.id)]}, format="json")
        self.assertEqual(invalid.status_code, 400)
        self.assertEqual(list(HomeTaskStatus.objects.filter(workspace=self.workspace).values_list("name", flat=True)), ["Testing", "Reviewing"])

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
        self.client.force_authenticate(self.user)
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
        item = HomeInboxItem.objects.create(user=self.user, title="Mention")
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

    def test_posts_and_meetings_are_saved_and_meeting_times_validated(self):
        post = self.client.post("/api/v1/home/posts/", {"title": "Update", "body": "Release is ready"}, format="json")
        self.assertEqual(post.status_code, 201)
        self.assertEqual(HomePost.objects.get(pk=post.data["id"]).author, self.user)
        start = timezone.now() + timedelta(days=1)
        meeting = self.client.post("/api/v1/home/meetings/", {"title": "Planning", "starts_at": start.isoformat(), "ends_at": (start + timedelta(hours=1)).isoformat()}, format="json")
        self.assertEqual(meeting.status_code, 201)
        invalid = self.client.post("/api/v1/home/meetings/", {"title": "Invalid", "starts_at": start.isoformat(), "ends_at": start.isoformat()}, format="json")
        self.assertEqual(invalid.status_code, 400)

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

