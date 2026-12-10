from django.contrib.auth import get_user_model
from django.utils import timezone
from datetime import timedelta
import hashlib
import secrets
from rest_framework.test import APITestCase

from apps.home.models import HomeTask, HomeTaskAgentAssignment, HomeTaskTimeEntry, MemberTaskPriority

from .models import AuditEvent, Team, TeamAgentMembership, TeamBookmark, TeamMembership, TeamStandup, Workspace, WorkspaceAgent, WorkspaceInvitation, WorkspaceMembership, WorkspaceReportingManagerHistory, WorkspaceRole, WorkspaceTimeOff


class WorkspaceApiTests(APITestCase):
    def setUp(self):
        User = get_user_model()
        self.owner = User.objects.create_user(email="owner@example.test", full_name="Owner", password="Safe-Password-654!23")
        self.member = User.objects.create_user(email="member@example.test", full_name="Member", password="Safe-Password-654!23")
        self.workspace = self.owner.owned_workspaces.get()

    def test_new_users_receive_a_private_workspace_and_owner_membership(self):
        membership = WorkspaceMembership.objects.get(workspace=self.workspace, user=self.owner)
        self.assertEqual(membership.role, WorkspaceMembership.Role.OWNER)
        self.assertEqual(membership.state, WorkspaceMembership.State.ACTIVE)
        self.assertEqual(self.workspace.owner, self.owner)

    def test_member_only_sees_workspaces_they_belong_to(self):
        self.client.force_authenticate(self.member)
        response = self.client.get("/api/v1/workspaces/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data), 1)
        self.assertNotEqual(response.data[0]["id"], str(self.workspace.id))
        self.assertEqual(self.client.get(f"/api/v1/workspaces/{self.workspace.id}/").status_code, 404)

    def test_workspace_create_and_member_listing(self):
        self.client.force_authenticate(self.owner)
        created = self.client.post("/api/v1/workspaces/", {"name": "Product Team"}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["role"], WorkspaceMembership.Role.OWNER)
        members = self.client.get(f"/api/v1/workspaces/{created.data['id']}/members/")
        self.assertEqual(members.status_code, 200)
        self.assertEqual(len(members.data), 1)
        self.assertEqual(members.data[0]["email"], self.owner.email)
        audit = self.client.get("/api/v1/workspaces/audit-events/", HTTP_X_WORKSPACE_ID=created.data["id"])
        self.assertEqual(audit.status_code, 200)
        self.assertEqual(audit.data[0]["action"], "workspace.created")

    def test_member_details_edit_is_workspace_scoped_and_cannot_change_login(self):
        from apps.authentication.models import VerifiedLoginPhone

        login_phone = VerifiedLoginPhone.objects.create(user=self.member, number="+919999999999")
        member = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member, employee_id="OLD-1", department="Engineering", job_title="Developer")
        other = self.workspace.memberships.get(user=self.owner)
        other.employee_id = "USED-1"
        other.save(update_fields=["employee_id"])
        url = f"/api/v1/workspaces/{self.workspace.id}/members/{member.id}/"
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.patch(url, {"department": "Forbidden"}, format="json").status_code, 403)
        self.client.force_authenticate(self.owner)
        for payload in ({"employee_id": "used-1"}, {"phone_number": "bad"}):
            self.assertEqual(self.client.patch(url, payload, format="json").status_code, 400)
        response = self.client.patch(url, {
            "employee_id": "  new-1  ", "phone_number": "+91 98765 43210",
            "email": "wrong@example.test", "full_name": "Not allowed",
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        member.refresh_from_db()
        self.member.refresh_from_db()
        login_phone.refresh_from_db()
        self.assertEqual(member.employee_id, "NEW-1")
        self.assertEqual(member.phone_number, "+91 98765 43210")
        self.assertEqual(member.department, "Engineering")
        self.assertEqual(member.job_title, "Developer")
        self.assertEqual(self.member.email, "member@example.test")
        self.assertEqual(self.member.full_name, "Member")
        self.assertEqual(login_phone.number, "+919999999999")

    def test_manual_scoped_members_have_only_the_selected_hierarchy_and_tasks(self):
        from unittest.mock import patch
        from rest_framework_simplejwt.tokens import AccessToken
        from apps.hierarchy.models import Folder, Space, WorkList

        self.client.force_authenticate(self.owner)
        space = Space.objects.create(workspace=self.workspace, name="Product")
        parent = Folder.objects.create(space=space, name="Program")
        scoped = Folder.objects.create(space=space, parent=parent, name="Design")
        outside = Folder.objects.create(space=space, parent=parent, name="Finance")
        private = Folder.objects.create(space=space, parent=scoped, name="Confidential", visibility="PRIVATE")
        visible_list = WorkList.objects.create(space=space, folder=scoped, name="Web")
        other_inside = WorkList.objects.create(space=space, folder=scoped, name="Mobile")
        unrelated_list = WorkList.objects.create(space=space, folder=outside, name="Budget")
        hidden_list = WorkList.objects.create(space=space, folder=private, name="Private list")
        visible_task = HomeTask.objects.create(owner=self.owner, workspace=self.workspace, work_list=visible_list, title="Visible")
        peer_task = HomeTask.objects.create(owner=self.owner, workspace=self.workspace, work_list=other_inside, title="Peer in subspace")
        other_task = HomeTask.objects.create(owner=self.owner, workspace=self.workspace, work_list=unrelated_list, title="Outside")
        HomeTask.objects.create(owner=self.owner, workspace=self.workspace, work_list=hidden_list, title="Private")
        HomeTask.objects.create(owner=self.owner, workspace=self.workspace, title="Outside any portfolio")

        url = f"/api/v1/workspaces/{self.workspace.id}/members/manual/"
        for payload in (
            {"access_scope": "PORTFOLIO", "access_scope_id": str(self.other_workspace_list().pk)},
            {"access_scope": "SUBSPACE", "access_scope_id": str(scoped.pk), "role": "ADMIN"},
        ):
            response = self.client.post(url, {"email": "ignored@example.test", "full_name": "No access", "employee_id": "IGNORED-1", "phone_number": "+91 98765 00004", **payload}, format="json")
            self.assertEqual(response.status_code, 400, response.data)
        self.assertFalse(get_user_model().objects.filter(email="ignored@example.test").exists())

        for kind, target, allowed_lists, allowed_tasks in (
            ("SUBSPACE", scoped, {visible_list.pk, other_inside.pk}, {visible_task.pk, peer_task.pk}),
            ("PORTFOLIO", visible_list, {visible_list.pk}, {visible_task.pk}),
        ):
            with self.subTest(kind=kind), patch("apps.workspaces.views.send_member_setup_email", return_value=True):
                email = kind.lower() + "@example.test"
                response = self.client.post(url, {"email": email, "full_name": "Scoped Viewer",
                    "employee_id": "SCOPED-" + kind, "phone_number": "+91 98765 00004", "access_scope": kind, "access_scope_id": str(target.pk)}, format="json")
                self.assertEqual(response.status_code, 201, response.data)
                self.assertEqual(response.data["member"]["access_scope"], kind)
                viewer = get_user_model().objects.get(email=email)
                other_task.assignees.add(viewer)
                client = self.client_class()
                client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(viewer)}",
                                   HTTP_X_WORKSPACE_ID=str(self.workspace.pk))
                result = client.get("/api/v1/hierarchy/lists/")
                self.assertEqual(result.status_code, 200, result.data)
                self.assertEqual({str(x["id"]) for x in result.data}, set(map(str, allowed_lists)))
                folders = client.get("/api/v1/hierarchy/folders/")
                self.assertEqual(folders.status_code, 200, folders.data)
                self.assertEqual({str(x["id"]) for x in folders.data}, {str(parent.pk), str(scoped.pk)})
                tasks = client.get("/api/v1/home/tasks/")
                self.assertEqual(tasks.status_code, 200, tasks.data)
                self.assertEqual({str(x["id"]) for x in tasks.data}, set(map(str, allowed_tasks)))
                self.assertEqual(client.get(f"/api/v1/home/tasks/{other_task.pk}/").status_code, 404)
                self.assertEqual(client.patch(f"/api/v1/home/tasks/{visible_task.pk}/", {"title": "Change"}, format="json").status_code, 403)
                self.assertEqual(client.get(f"/api/v1/workspaces/{self.workspace.pk}/members/").status_code, 403)
                self.assertEqual(client.get("/api/v1/home/meetings/").status_code, 403)
                self.assertEqual(client.get("/api/v1/home/inbox/").status_code, 403)

    def other_workspace_list(self):
        from apps.hierarchy.models import Space, WorkList
        space = Space.objects.create(workspace=self.member.owned_workspaces.get(), name="Other workspace")
        return WorkList.objects.create(space=space, name="Other list")

    def test_manual_add_assigns_only_the_requested_team(self):
        from unittest.mock import patch

        self.client.force_authenticate(self.owner)
        team = Team.objects.create(workspace=self.workspace, name="Design")
        other_team = Team.objects.create(workspace=self.workspace, name="Research")
        url = f"/api/v1/workspaces/{self.workspace.id}/members/manual/"
        with patch("apps.workspaces.views.send_member_setup_email", return_value=True) as send:
            scoped = self.client.post(url, {
                "full_name": "Scoped Member", "email": "scoped@example.test", "employee_id": "TEAM-1", "phone_number": "+91 98765 00004", "team_id": str(team.id),
            }, format="json")
            unscoped = self.client.post(url, {
                "full_name": "Global Member", "email": "global@example.test", "employee_id": "GLOBAL-1", "phone_number": "+91 98765 00004",
            }, format="json")
        self.assertEqual(scoped.status_code, 201, scoped.data)
        self.assertEqual(unscoped.status_code, 201, unscoped.data)
        self.assertTrue(scoped.data["password_setup_email_sent"])
        self.assertEqual(send.call_count, 2)
        member = WorkspaceMembership.objects.get(workspace=self.workspace, user__email="scoped@example.test")
        self.assertTrue(TeamMembership.objects.filter(team=team, membership=member).exists())
        self.assertFalse(TeamMembership.objects.filter(team=other_team, membership=member).exists())
        self.assertFalse(TeamMembership.objects.filter(team__workspace=self.workspace, membership__user__email="global@example.test").exists())

    def test_non_admin_member_cannot_change_workspace_settings(self):
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member, role=WorkspaceMembership.Role.MEMBER)
        self.client.force_authenticate(self.member)
        response = self.client.patch(f"/api/v1/workspaces/{self.workspace.id}/", {"name": "Taken over"}, format="json")
        self.assertEqual(response.status_code, 403)
        self.assertEqual(Workspace.objects.get(pk=self.workspace.id).name, self.workspace.name)
        self.assertEqual(self.client.get("/api/v1/workspaces/audit-events/", HTTP_X_WORKSPACE_ID=str(self.workspace.id)).status_code, 403)

    def test_agents_are_separate_workspace_scoped_identities_with_audited_lifecycle(self):
        member_link = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member)
        collection = f"/api/v1/workspaces/{self.workspace.id}/agents/"
        self.client.force_authenticate(self.owner)

        created = self.client.post(collection, {
            "name": "Research partner", "description": "Summarizes project references.",
            "kind": "RESEARCHER", "capabilities": ["search", "summarize", "search"],
        }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        agent = WorkspaceAgent.objects.get(pk=created.data["id"])
        self.assertEqual(agent.workspace, self.workspace)
        self.assertEqual(agent.created_by, self.owner)
        self.assertEqual(agent.capabilities, ["search", "summarize"])
        self.assertFalse(hasattr(agent, "user"))
        self.assertEqual(self.workspace.audit_events.filter(action="workspace.agent_created").count(), 1)

        duplicate = self.client.post(collection, {"name": " research PARTNER "}, format="json")
        self.assertEqual(duplicate.status_code, 400)
        malformed = self.client.post(collection, {"name": "Another agent", "capabilities": "search"}, format="json")
        self.assertEqual(malformed.status_code, 400)

        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.get(collection).status_code, 200)
        denied = self.client.post(collection, {"name": "Member agent"}, format="json")
        self.assertEqual(denied.status_code, 403)

        self.client.force_authenticate(self.owner)
        detail = f"{collection}{agent.id}/"
        paused = self.client.patch(detail, {"state": "PAUSED"}, format="json")
        self.assertEqual(paused.status_code, 200, paused.data)
        self.assertEqual(paused.data["state"], "PAUSED")
        retired = self.client.delete(detail)
        self.assertEqual(retired.status_code, 204)
        agent.refresh_from_db()
        self.assertEqual(agent.state, WorkspaceAgent.State.RETIRED)
        self.assertEqual(self.client.get(detail).data["state"], "RETIRED")
        self.assertEqual(self.workspace.audit_events.filter(action="workspace.agent_retired").count(), 1)

        outside = self.member.owned_workspaces.get()
        self.assertEqual(self.client.get(f"/api/v1/workspaces/{outside.id}/agents/{agent.id}/").status_code, 404)
        self.assertEqual(str(member_link.workspace_id), str(self.workspace.id))

    def test_workspace_org_chart_connects_people_and_agents_and_rejects_mixed_cycles(self):
        member = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member)
        scout = WorkspaceAgent.objects.create(workspace=self.workspace, name="Scout")
        planner = WorkspaceAgent.objects.create(workspace=self.workspace, name="Planner")
        self.client.force_authenticate(self.owner)
        member_path = f"/api/v1/workspaces/{self.workspace.id}/members/{member.id}/"
        agent_path = f"/api/v1/workspaces/{self.workspace.id}/agents/{scout.id}/"

        assigned_member = self.client.patch(member_path, {"manager_agent_id": str(planner.id)}, format="json")
        self.assertEqual(assigned_member.status_code, 200, assigned_member.data)
        self.assertEqual(assigned_member.data["manager_agent_id"], str(planner.id))
        assigned_agent = self.client.patch(agent_path, {"manager_member_id": str(self.member.id)}, format="json")
        self.assertEqual(assigned_agent.status_code, 200, assigned_agent.data)
        self.assertEqual(assigned_agent.data["manager_member_id"], str(self.member.id))

        cycle = self.client.patch(member_path, {"manager_agent_id": str(scout.id)}, format="json")
        self.assertEqual(cycle.status_code, 400, cycle.data)
        agent_cycle = self.client.patch(f"/api/v1/workspaces/{self.workspace.id}/agents/{planner.id}/", {"manager_member_id": str(self.member.id)}, format="json")
        self.assertEqual(agent_cycle.status_code, 400, agent_cycle.data)

        listed_member = next(row for row in self.client.get(f"/api/v1/workspaces/{self.workspace.id}/members/").data if row["id"] == str(member.id))
        listed_agent = next(row for row in self.client.get(f"/api/v1/workspaces/{self.workspace.id}/agents/").data if row["id"] == str(scout.id))
        self.assertEqual(listed_member["manager_agent_name"], "Planner")
        self.assertEqual(listed_agent["manager_member_name"], self.member.full_name)

    def test_team_agent_roster_is_scoped_and_reporting_cycles_are_rejected(self):
        member_link = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member)
        team = Team.objects.create(workspace=self.workspace, name="Research")
        TeamMembership.objects.create(team=team, membership=WorkspaceMembership.objects.get(workspace=self.workspace, user=self.owner))
        TeamMembership.objects.create(team=team, membership=member_link)
        agent_a = WorkspaceAgent.objects.create(workspace=self.workspace, name="Scout")
        agent_b = WorkspaceAgent.objects.create(workspace=self.workspace, name="Planner")
        outside = self.member.owned_workspaces.get()
        external_agent = WorkspaceAgent.objects.create(workspace=outside, name="External")
        collection = f"/api/v1/workspaces/{self.workspace.id}/teams/{team.id}/agents/"
        self.client.force_authenticate(self.owner)

        scout = self.client.post(collection, {"agent_id": str(agent_a.id)}, format="json")
        self.assertEqual(scout.status_code, 201, scout.data)
        planner = self.client.post(collection, {"agent_id": str(agent_b.id)}, format="json")
        self.assertEqual(planner.status_code, 201, planner.data)
        self.assertEqual(self.client.post(collection, {"agent_id": str(agent_a.id)}, format="json").status_code, 200)
        self.assertEqual(self.client.post(collection, {"agent_id": str(external_agent.id)}, format="json").status_code, 404)
        self.assertEqual({row["agent_name"] for row in self.client.get(collection).data}, {"Scout", "Planner"})

        scout_detail = f"{collection}{scout.data['id']}/"
        planner_detail = f"{collection}{planner.data['id']}/"
        manager = self.client.patch(planner_detail, {"manager_agent_id": str(agent_a.id)}, format="json")
        self.assertEqual(manager.status_code, 200, manager.data)
        self.assertEqual(manager.data["manager_agent_id"], str(agent_a.id))
        cycle = self.client.patch(scout_detail, {"manager_agent_id": str(agent_b.id)}, format="json")
        self.assertEqual(cycle.status_code, 400)

        self.client.force_authenticate(self.member)
        denied = self.client.post(collection, {"agent_id": str(agent_a.id)}, format="json")
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(self.client.get(collection).status_code, 200)
        self.assertEqual(self.client.delete(collection, {"agent_id": str(agent_a.id)}, format="json").status_code, 403)

        self.client.force_authenticate(self.owner)
        assigned_task = HomeTask.objects.create(owner=self.owner, workspace=self.workspace, team=team, title="Agent assigned work")
        HomeTaskAgentAssignment.objects.create(task=assigned_task, agent=agent_a, allocation_percent=100)
        protected_remove = self.client.delete(collection, {"agent_id": str(agent_a.id)}, format="json")
        self.assertEqual(protected_remove.status_code, 400)
        assigned_task.completed_at = timezone.now()
        assigned_task.save(update_fields=("completed_at", "updated_at"))
        self.assertEqual(self.client.delete(collection, {"agent_id": str(agent_a.id)}, format="json").status_code, 204)
        self.assertFalse(TeamAgentMembership.objects.filter(pk=scout.data["id"]).exists())
        self.assertTrue(self.workspace.audit_events.filter(action="workspace.team_agent_manager_updated").exists())

    def test_workspace_calendar_is_configurable_validated_and_audited(self):
        self.client.force_authenticate(self.owner)
        response = self.client.patch(f"/api/v1/workspaces/{self.workspace.id}/", {
            "time_zone": "Asia/Kolkata", "work_days": [0, 1, 2, 3, 4],
            "workday_start": "09:30:00", "workday_end": "18:00:00",
            "holidays": ["2026-12-25", "2026-12-25"],
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["time_zone"], "Asia/Kolkata")
        self.assertEqual(response.data["holidays"], ["2026-12-25"])
        self.assertTrue(self.workspace.audit_events.filter(action="workspace.work_calendar_updated").exists())
        invalid_timezone = self.client.patch(f"/api/v1/workspaces/{self.workspace.id}/", {"time_zone": "Mars/Olympus"}, format="json")
        self.assertEqual(invalid_timezone.status_code, 400)
        invalid_hours = self.client.patch(f"/api/v1/workspaces/{self.workspace.id}/", {"workday_start": "18:00:00", "workday_end": "09:00:00"}, format="json")
        self.assertEqual(invalid_hours.status_code, 400)

    def test_team_chart_managers_are_team_scoped_and_cycles_are_rejected(self):
        lead = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member, role=WorkspaceMembership.Role.MEMBER)
        other_user = get_user_model().objects.create_user(email="other@example.test", full_name="Other", password="Safe-Password-654!23")
        other_membership = WorkspaceMembership.objects.create(workspace=self.workspace, user=other_user, role=WorkspaceMembership.Role.MEMBER)
        team = Team.objects.create(workspace=self.workspace, name="Delivery")
        owner_link = TeamMembership.objects.create(team=team, membership=WorkspaceMembership.objects.get(workspace=self.workspace, user=self.owner))
        member_link = TeamMembership.objects.create(team=team, membership=lead)
        TeamMembership.objects.create(team=Team.objects.create(workspace=self.workspace, name="Other team"), membership=other_membership)
        self.client.force_authenticate(self.owner)
        collection = f"/api/v1/workspaces/{self.workspace.id}/teams/{team.id}/members/"
        response = self.client.get(collection)
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(next(row for row in response.data if row["id"] == str(member_link.id))["manager_id"])

        member_path = f"{collection}{member_link.id}/"
        assigned = self.client.patch(member_path, {"manager_id": str(self.owner.id)}, format="json")
        self.assertEqual(assigned.status_code, 200, assigned.data)
        self.assertEqual(assigned.data["manager_id"], str(self.owner.id))
        self.assertEqual(assigned.data["manager_name"], self.owner.full_name)

        cycle = self.client.patch(f"{collection}{owner_link.id}/", {"manager_id": str(self.member.id)}, format="json")
        self.assertEqual(cycle.status_code, 400)
        outside_team = self.client.patch(member_path, {"manager_id": str(other_user.id)}, format="json")
        self.assertEqual(outside_team.status_code, 400)

        agent = WorkspaceAgent.objects.create(workspace=self.workspace, name="Team planner")
        agent_link = TeamAgentMembership.objects.create(team=team, agent=agent)
        linked_human = self.client.patch(member_path, {"manager_id": None, "manager_agent_id": str(agent.id)}, format="json")
        self.assertEqual(linked_human.status_code, 200, linked_human.data)
        self.assertEqual(linked_human.data["manager_agent_id"], str(agent.id))
        self.assertEqual(linked_human.data["manager_agent_name"], agent.name)
        mixed_cycle = self.client.patch(f"/api/v1/workspaces/{self.workspace.id}/teams/{team.id}/agents/{agent_link.id}/", {
            "manager_agent_id": None, "manager_member_id": str(self.member.id),
        }, format="json")
        self.assertEqual(mixed_cycle.status_code, 400)
        agent_manager = self.client.patch(f"/api/v1/workspaces/{self.workspace.id}/teams/{team.id}/agents/{agent_link.id}/", {
            "manager_agent_id": None, "manager_member_id": str(self.owner.id),
        }, format="json")
        self.assertEqual(agent_manager.status_code, 200, agent_manager.data)
        self.assertEqual(agent_manager.data["manager_member_id"], str(self.owner.id))

    def test_team_bookmarks_are_persisted_team_scoped_and_creator_managed(self):
        owner_membership = WorkspaceMembership.objects.get(workspace=self.workspace, user=self.owner)
        member_membership = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member)
        outsider = get_user_model().objects.create_user(email="outsider@example.test", full_name="Outsider", password="Safe-Password-654!23")
        WorkspaceMembership.objects.create(workspace=self.workspace, user=outsider)
        team = Team.objects.create(workspace=self.workspace, name="Delivery")
        other_team = Team.objects.create(workspace=self.workspace, name="Support")
        TeamMembership.objects.create(team=team, membership=owner_membership)
        TeamMembership.objects.create(team=team, membership=member_membership)
        team_task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, team=team, title="Delivery checklist")
        other_team_task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, team=other_team, title="Support runbook")
        base = f"/api/v1/workspaces/{self.workspace.id}/teams/{team.id}/bookmarks/"

        self.client.force_authenticate(self.member)
        created = self.client.post(base, {"label": "Project brief", "url": "https://example.test/brief"}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(TeamBookmark.objects.get(pk=created.data["id"]).created_by, self.member)
        self.assertEqual(self.client.get(base).data[0]["label"], "Project brief")
        denied = self.client.delete(f"{base}{created.data['id']}/")
        self.assertEqual(denied.status_code, 204)
        self.assertFalse(TeamBookmark.objects.filter(pk=created.data["id"]).exists())

        owned_by_other = self.client.post(base, {"label": "Shared guide", "url": "https://example.test/guide"}, format="json")
        self.assertEqual(owned_by_other.status_code, 201, owned_by_other.data)
        self.client.force_authenticate(outsider)
        self.assertEqual(self.client.get(base).status_code, 403)
        self.assertEqual(self.client.post(base, {"label": "No access", "url": "https://example.test"}, format="json").status_code, 403)
        self.client.force_authenticate(self.member)
        task_bookmark = self.client.post(base, {"task_id": str(team_task.id)}, format="json")
        self.assertEqual(task_bookmark.status_code, 201, task_bookmark.data)
        self.assertEqual(str(task_bookmark.data["task_id"]), str(team_task.id))
        self.assertEqual(task_bookmark.data["task_title"], "Delivery checklist")
        self.assertEqual(task_bookmark.data["label"], "Delivery checklist")
        team_task.team = other_team
        team_task.save(update_fields=("team",))
        refreshed_bookmark = next(row for row in self.client.get(base).data if str(row["id"]) == str(task_bookmark.data["id"]))
        self.assertIsNone(refreshed_bookmark["task_id"])
        self.assertIsNone(refreshed_bookmark["task_title"])
        wrong_team_task = self.client.post(base, {"task_id": str(other_team_task.id)}, format="json")
        self.assertEqual(wrong_team_task.status_code, 400)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.delete(f"{base}{owned_by_other.data['id']}/").status_code, 204)

    def test_team_bookmark_requires_a_valid_name_and_http_url(self):
        team = Team.objects.create(workspace=self.workspace, name="Delivery")
        TeamMembership.objects.create(team=team, membership=WorkspaceMembership.objects.get(workspace=self.workspace, user=self.owner))
        self.client.force_authenticate(self.owner)
        url = f"/api/v1/workspaces/{self.workspace.id}/teams/{team.id}/bookmarks/"
        blank_name = self.client.post(url, {"label": "  ", "url": "https://example.test"}, format="json")
        self.assertEqual(blank_name.status_code, 400)
        invalid_url = self.client.post(url, {"label": "Guide", "url": "not-a-url"}, format="json")
        self.assertEqual(invalid_url.status_code, 400)
        self.assertEqual(TeamBookmark.objects.count(), 0)

    def test_team_activity_contains_only_visible_tasks_belonging_to_that_team(self):
        first = Team.objects.create(workspace=self.workspace, name="Delivery")
        second = Team.objects.create(workspace=self.workspace, name="Support")
        member_link = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member)
        TeamMembership.objects.create(team=first, membership=member_link)
        task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, team=first, title="Delivery work")
        other_task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, team=second, title="Support work")
        AuditEvent.objects.create(workspace=self.workspace, actor=self.owner, action="task.created", entity_type="task", entity_id=str(task.id), metadata={})
        AuditEvent.objects.create(workspace=self.workspace, actor=self.owner, action="task.progress_updated", entity_type="task", entity_id=str(other_task.id), metadata={"progress_percent": 40})
        self.client.force_authenticate(self.member)
        path = f"/api/v1/workspaces/{self.workspace.id}/teams/{first.id}/activity/"
        response = self.client.get(path)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(len(response.data), 1)
        self.assertEqual(response.data[0]["task_id"], str(task.id))
        self.assertEqual(self.client.get(f"/api/v1/workspaces/{self.workspace.id}/teams/{second.id}/activity/").status_code, 403)

    def test_team_standups_are_member_scoped_and_recorded_per_day(self):
        team = Team.objects.create(workspace=self.workspace, name="Delivery")
        member_link = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member)
        TeamMembership.objects.create(team=team, membership=member_link)
        path = f"/api/v1/workspaces/{self.workspace.id}/teams/{team.id}/standups/"
        payload = {"date": timezone.localdate().isoformat(), "yesterday": "Finished review", "today": "Ship the fix", "blockers": "Waiting for approval"}

        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.get(path).status_code, 200)
        created = self.client.post(path, payload, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(TeamStandup.objects.get(team=team, membership=member_link).today, "Ship the fix")
        updated = self.client.post(path, {**payload, "today": "Verify the fix"}, format="json")
        self.assertEqual(updated.status_code, 200, updated.data)
        self.assertEqual(TeamStandup.objects.filter(team=team, membership=member_link).count(), 1)
        self.assertEqual(self.client.get(path, {"date": payload["date"]}).data[0]["today"], "Verify the fix")

        outsider = get_user_model().objects.create_user(email="outsider@example.test", full_name="Outsider", password="Safe-Password-654!23")
        WorkspaceMembership.objects.create(workspace=self.workspace, user=outsider)
        self.client.force_authenticate(outsider)
        self.assertEqual(self.client.get(path).status_code, 403)
        self.assertEqual(self.client.post(path, payload, format="json").status_code, 403)

        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.get(path).status_code, 200)
        self.assertEqual(self.client.post(path, payload, format="json").status_code, 403)

    def test_team_timesheet_limits_members_to_their_team_and_filters_cross_team_entries(self):
        first = Team.objects.create(workspace=self.workspace, name="Delivery")
        second = Team.objects.create(workspace=self.workspace, name="Support")
        member_link = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member)
        TeamMembership.objects.create(team=first, membership=member_link)
        first_task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, team=first, title="Delivery work")
        second_task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, team=second, title="Support work")
        today = timezone.localdate()
        HomeTaskTimeEntry.objects.create(task=first_task, user=self.owner, duration_minutes=30, started_at=timezone.now())
        HomeTaskTimeEntry.objects.create(task=second_task, user=self.owner, duration_minutes=45, started_at=timezone.now())
        base = f"/api/v1/workspaces/{self.workspace.id}/timesheet/"
        date_params = {"start_date": today.isoformat(), "end_date": today.isoformat()}

        self.client.force_authenticate(self.member)
        delivery = self.client.get(base, {**date_params, "team_id": str(first.id)})
        self.assertEqual(delivery.status_code, 200, delivery.data)
        self.assertEqual(delivery.data["total"], 1)
        self.assertEqual(delivery.data["results"][0]["task_title"], "Delivery work")
        self.assertEqual(self.client.get(base, {**date_params, "team_id": str(second.id)}).status_code, 403)

        self.client.force_authenticate(self.owner)
        support = self.client.get(base, {**date_params, "team_id": str(second.id)})
        self.assertEqual(support.status_code, 200, support.data)
        self.assertEqual([entry["task_title"] for entry in support.data["results"]], ["Support work"])
        workspace_view = self.client.get(base, date_params)
        self.assertEqual(workspace_view.status_code, 200, workspace_view.data)
        self.assertEqual(workspace_view.data["total"], 2)

    def test_workspace_members_can_read_team_rosters_but_cannot_manage_them(self):
        membership = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member, role=WorkspaceMembership.Role.MEMBER)
        suspended_user = get_user_model().objects.create_user(email="suspended@example.test", full_name="Suspended", password="Safe-Password-654!23")
        suspended_membership = WorkspaceMembership.objects.create(
            workspace=self.workspace,
            user=suspended_user,
            role=WorkspaceMembership.Role.MEMBER,
            state=WorkspaceMembership.State.SUSPENDED,
        )
        team = Team.objects.create(workspace=self.workspace, name="Delivery")
        TeamMembership.objects.create(team=team, membership=membership)
        TeamMembership.objects.create(team=team, membership=suspended_membership)
        collection = f"/api/v1/workspaces/{self.workspace.id}/teams/{team.id}/members/"
        self.client.force_authenticate(self.member)

        roster = self.client.get(collection)
        self.assertEqual(roster.status_code, 200, roster.data)
        self.assertEqual([row["user_id"] for row in roster.data], [str(self.member.id)])
        self.assertEqual(self.client.post(collection, {"user_id": str(self.owner.id)}, format="json").status_code, 403)
        self.assertEqual(self.client.delete(collection, {"user_id": str(self.member.id)}, format="json").status_code, 403)
        self.client.force_authenticate(self.owner)
        admin_roster = self.client.get(collection)
        self.assertEqual(admin_roster.status_code, 200, admin_roster.data)
        self.assertEqual({row["user_id"] for row in admin_roster.data}, {str(self.member.id), str(suspended_user.id)})
        removed = self.client.delete(collection, {"user_id": str(self.member.id)}, format="json")
        self.assertEqual(removed.status_code, 204, removed.data)
        self.assertEqual(self.client.delete(f"/api/v1/workspaces/{self.workspace.id}/").status_code, 405)
        self.assertTrue(Workspace.objects.filter(pk=self.workspace.id).exists())

    def test_team_directory_counts_only_active_members(self):
        suspended_user = get_user_model().objects.create_user(email="suspended@example.test", full_name="Suspended", password="Safe-Password-654!23")
        suspended_membership = WorkspaceMembership.objects.create(workspace=self.workspace, user=suspended_user, state=WorkspaceMembership.State.SUSPENDED)
        team = Team.objects.create(workspace=self.workspace, name="Delivery")
        TeamMembership.objects.create(team=team, membership=WorkspaceMembership.objects.get(workspace=self.workspace, user=self.owner))
        TeamMembership.objects.create(team=team, membership=suspended_membership)
        self.client.force_authenticate(self.owner)
        response = self.client.get(f"/api/v1/workspaces/{self.workspace.id}/teams/")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data[0]["member_count"], 1)

    def test_team_hierarchy_can_be_nested_and_rejects_cross_workspace_parents_and_cycles(self):
        self.client.force_authenticate(self.owner)
        collection = f"/api/v1/workspaces/{self.workspace.id}/teams/"
        parent = self.client.post(collection, {"name": "Engineering"}, format="json")
        self.assertEqual(parent.status_code, 201, parent.data)
        child = self.client.post(collection, {"name": "Platform", "parent_id": parent.data["id"]}, format="json")
        self.assertEqual(child.status_code, 201, child.data)
        grandchild = self.client.post(collection, {"name": "API", "parent_id": child.data["id"]}, format="json")
        self.assertEqual(grandchild.status_code, 201, grandchild.data)
        self.assertEqual(str(child.data["parent_id"]), str(parent.data["id"]))
        self.assertEqual(str(grandchild.data["parent_id"]), str(child.data["id"]))
        self.assertEqual(grandchild.data["parent_name"], "Platform")

        child_path = f"{collection}{child.data['id']}/"
        cycle = self.client.patch(child_path, {"parent_id": grandchild.data["id"]}, format="json")
        self.assertEqual(cycle.status_code, 400, cycle.data)
        self_team = self.client.patch(child_path, {"parent_id": child.data["id"]}, format="json")
        self.assertEqual(self_team.status_code, 400, self_team.data)

        foreign_workspace = self.member.owned_workspaces.get()
        foreign_parent = Team.objects.create(workspace=foreign_workspace, name="Outside team")
        cross_workspace = self.client.post(collection, {"name": "Invalid child", "parent_id": str(foreign_parent.id)}, format="json")
        self.assertEqual(cross_workspace.status_code, 400, cross_workspace.data)

        listed = self.client.get(collection)
        self.assertEqual(listed.status_code, 200)
        self.assertEqual(len(listed.data), 3)
        self.assertEqual(next(row for row in listed.data if str(row["id"]) == str(parent.data["id"]))["child_team_count"], 1)

    def test_explicit_delete_actions_work_without_enabling_workspace_deletion(self):
        self.client.force_authenticate(self.owner)
        owner_membership = WorkspaceMembership.objects.get(workspace=self.workspace, user=self.owner)
        team = Team.objects.create(workspace=self.workspace, name="Delivery")
        task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, team=team, title="Ship work")
        task.assignees.add(self.owner)
        priority = MemberTaskPriority.objects.create(membership=owner_membership, task=task, position=0)
        time_off = WorkspaceTimeOff.objects.create(
            workspace=self.workspace,
            membership=owner_membership,
            start_date="2026-12-01",
            end_date="2026-12-02",
        )

        team_path = f"/api/v1/workspaces/{self.workspace.id}/teams/{team.id}/"
        priority_path = f"/api/v1/workspaces/{self.workspace.id}/members/{owner_membership.id}/priorities/{priority.id}/"
        time_off_path = f"/api/v1/workspaces/{self.workspace.id}/time-off/{time_off.id}/"
        self.assertEqual(self.client.delete(priority_path).status_code, 204)
        self.assertEqual(self.client.delete(time_off_path).status_code, 204)
        self.assertEqual(self.client.delete(team_path).status_code, 204)

        task.refresh_from_db()
        self.assertIsNone(task.team_id)
        self.assertTrue(HomeTask.objects.filter(pk=task.pk).exists())
        self.assertEqual(self.client.delete(f"/api/v1/workspaces/{self.workspace.id}/").status_code, 405)
        self.assertTrue(Workspace.objects.filter(pk=self.workspace.id).exists())

    def test_workspace_presence_heartbeat_updates_only_current_member(self):
        member = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member, role=WorkspaceMembership.Role.MEMBER)
        self.client.force_authenticate(self.member)
        heartbeat = self.client.post(f"/api/v1/workspaces/{self.workspace.id}/presence/", format="json")
        self.assertEqual(heartbeat.status_code, 200, heartbeat.data)
        member.refresh_from_db()
        self.assertIsNotNone(member.last_seen_at)
        response = self.client.get(f"/api/v1/workspaces/{self.workspace.id}/presence/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["online_window_seconds"], 300)
        row = next(item for item in response.data["members"] if item["user_id"] == str(self.member.id))
        self.assertIsNotNone(row["last_seen_at"])
        self.assertEqual(response.data["observed_at"] is not None, True)

    def test_invitation_is_email_bound_one_time_and_audited(self):
        invitee = get_user_model().objects.create_user(email="invitee@example.test", full_name="Invitee", password="Safe-Password-654!23")
        self.client.force_authenticate(self.owner)
        response = self.client.post(f"/api/v1/workspaces/{self.workspace.id}/invitations/", {"email": invitee.email}, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        token = response.data["token"]
        invitation = WorkspaceInvitation.objects.get(pk=response.data["id"])
        self.assertEqual(invitation.token_hash, hashlib.sha256(token.encode()).hexdigest())
        self.assertNotEqual(invitation.token_hash, token)
        self.assertGreater(invitation.expires_at, timezone.now())

        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.post("/api/v1/workspaces/accept-invitation/", {"token": token}, format="json").status_code, 403)
        self.client.force_authenticate(invitee)
        accepted = self.client.post("/api/v1/workspaces/accept-invitation/", {"token": token}, format="json")
        self.assertEqual(accepted.status_code, 200, accepted.data)
        self.assertEqual(accepted.data["role"], WorkspaceMembership.Role.MEMBER)
        self.assertEqual(accepted.data["state"], WorkspaceMembership.State.ACTIVE)
        self.assertEqual(self.client.post("/api/v1/workspaces/accept-invitation/", {"token": token}, format="json").status_code, 404)
        invitation.refresh_from_db()
        self.assertIsNotNone(invitation.accepted_at)
        self.client.force_authenticate(self.owner)
        audit = self.client.get("/api/v1/workspaces/audit-events/", HTTP_X_WORKSPACE_ID=str(self.workspace.id))
        self.assertIn("workspace.invitation_created", [event["action"] for event in audit.data])
        self.assertIn("workspace.invitation_accepted", [event["action"] for event in audit.data])

    def test_admin_can_invite_member_but_cannot_grant_admin(self):
        admin = get_user_model().objects.create_user(email="admin@example.test", full_name="Admin", password="Safe-Password-654!23")
        WorkspaceMembership.objects.create(workspace=self.workspace, user=admin, role=WorkspaceMembership.Role.ADMIN)
        self.client.force_authenticate(admin)
        member_invite = self.client.post(f"/api/v1/workspaces/{self.workspace.id}/invitations/", {"email": "new@example.test"}, format="json")
        self.assertEqual(member_invite.status_code, 201, member_invite.data)
        admin_invite = self.client.post(f"/api/v1/workspaces/{self.workspace.id}/invitations/", {"email": "admin2@example.test", "role": "ADMIN"}, format="json")
        self.assertEqual(admin_invite.status_code, 403)

    def test_owner_can_suspend_reactivate_and_remove_members_but_not_transfer_owner(self):
        membership = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member, role=WorkspaceMembership.Role.MEMBER)
        self.client.force_authenticate(self.owner)
        path = f"/api/v1/workspaces/{self.workspace.id}/members/{membership.id}/"
        suspended = self.client.patch(path, {"state": "SUSPENDED"}, format="json")
        self.assertEqual(suspended.status_code, 200, suspended.data)
        self.assertEqual(suspended.data["state"], "SUSPENDED")
        visible_to_owner = self.client.get(f"/api/v1/workspaces/{self.workspace.id}/members/")
        self.assertEqual(visible_to_owner.status_code, 200)
        self.assertIn(str(membership.id), [row["id"] for row in visible_to_owner.data])
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.get("/api/v1/workspaces/").status_code, 200)
        self.assertFalse(any(row["id"] == str(self.workspace.id) for row in self.client.get("/api/v1/workspaces/").data))
        self.client.force_authenticate(self.owner)
        reactivated = self.client.patch(path, {"state": "ACTIVE"}, format="json")
        self.assertEqual(reactivated.status_code, 200, reactivated.data)
        self.assertEqual(self.client.post(f"{path}remove/").status_code, 204)
        owner_membership = WorkspaceMembership.objects.get(workspace=self.workspace, user=self.owner)
        protected = self.client.patch(f"/api/v1/workspaces/{self.workspace.id}/members/{owner_membership.id}/", {"role": "MEMBER"}, format="json")
        self.assertEqual(protected.status_code, 403)

    def test_open_task_assignments_must_be_reassigned_before_member_lifecycle_changes(self):
        membership = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member, role=WorkspaceMembership.Role.MEMBER)
        team = Team.objects.create(workspace=self.workspace, name="Delivery")
        TeamMembership.objects.create(team=team, membership=membership)
        task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, team=team, title="Ship release")
        task.assignees.add(self.member)
        self.client.force_authenticate(self.owner)

        member_path = f"/api/v1/workspaces/{self.workspace.id}/members/{membership.id}/"
        suspended = self.client.patch(member_path, {"state": "SUSPENDED"}, format="json")
        self.assertEqual(suspended.status_code, 400)
        self.assertEqual(WorkspaceMembership.objects.get(pk=membership.pk).state, WorkspaceMembership.State.ACTIVE)

        removed = self.client.post(f"{member_path}remove/")
        self.assertEqual(removed.status_code, 400)
        self.assertTrue(WorkspaceMembership.objects.filter(pk=membership.pk).exists())

        team_path = f"/api/v1/workspaces/{self.workspace.id}/teams/{team.id}/members/"
        unlinked = self.client.delete(team_path, {"user_id": str(self.member.id)}, format="json")
        self.assertEqual(unlinked.status_code, 400)
        self.assertTrue(TeamMembership.objects.filter(team=team, membership=membership).exists())

        task.assignees.clear()
        suspended = self.client.patch(member_path, {"state": "SUSPENDED"}, format="json")
        self.assertEqual(suspended.status_code, 200, suspended.data)
        self.assertEqual(suspended.data["state"], WorkspaceMembership.State.SUSPENDED)

    def test_team_member_cannot_be_removed_while_reviewing_open_team_work(self):
        membership = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member, role=WorkspaceMembership.Role.MEMBER)
        team = Team.objects.create(workspace=self.workspace, name="Review team")
        TeamMembership.objects.create(team=team, membership=membership)
        task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, team=team, title="Review release")
        task.reviewers.add(self.member)
        self.client.force_authenticate(self.owner)
        collection = f"/api/v1/workspaces/{self.workspace.id}/teams/{team.id}/members/"

        protected = self.client.delete(collection, {"user_id": str(self.member.id)}, format="json")
        self.assertEqual(protected.status_code, 400, protected.data)
        self.assertTrue(TeamMembership.objects.filter(team=team, membership=membership).exists())

        task.reviewers.clear()
        removed = self.client.delete(collection, {"user_id": str(self.member.id)}, format="json")
        self.assertEqual(removed.status_code, 204, removed.data)
        self.assertFalse(TeamMembership.objects.filter(team=team, membership=membership).exists())

    def test_member_activity_is_limited_to_their_visible_assigned_tasks(self):
        membership = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member, role=WorkspaceMembership.Role.MEMBER)
        assigned = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Assigned task")
        assigned.assignees.add(self.member)
        unrelated = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Unrelated task")
        AuditEvent.objects.create(workspace=self.workspace, actor=self.owner, action="task.created", entity_type="task", entity_id=str(assigned.id), metadata={})
        AuditEvent.objects.create(workspace=self.workspace, actor=self.owner, action="task.progress_updated", entity_type="task", entity_id=str(unrelated.id), metadata={"progress_percent": 50})

        self.client.force_authenticate(self.owner)
        response = self.client.get(f"/api/v1/workspaces/{self.workspace.id}/members/{membership.id}/activity/")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(len(response.data), 1)
        self.assertEqual(response.data[0]["task_id"], str(assigned.id))
        self.assertEqual(response.data[0]["actor_name"], self.owner.full_name)

    def test_team_availability_shares_only_date_ranges_with_workspace_members(self):
        member_link = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member, role=WorkspaceMembership.Role.MEMBER)
        WorkspaceTimeOff.objects.create(
            workspace=self.workspace,
            membership=member_link,
            start_date=timezone.localdate() + timedelta(days=2),
            end_date=timezone.localdate() + timedelta(days=3),
            kind=WorkspaceTimeOff.Kind.SICK,
            note="private medical detail",
            created_by=self.member,
        )
        self.client.force_authenticate(self.owner)
        path = f"/api/v1/workspaces/{self.workspace.id}/availability/"
        response = self.client.get(path, {"start_date": (timezone.localdate()).isoformat(), "end_date": (timezone.localdate() + timedelta(days=7)).isoformat()})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data[0]["user_id"], str(self.member.id))
        self.assertEqual(set(response.data[0]), {"user_id", "start_date", "end_date"})

        self.client.force_authenticate(self.member)
        member_response = self.client.get(path, {"start_date": (timezone.localdate()).isoformat(), "end_date": (timezone.localdate() + timedelta(days=7)).isoformat()})
        self.assertEqual(member_response.status_code, 200, member_response.data)
        self.assertEqual(member_response.data, response.data)
        invalid_range = self.client.get(path, {"start_date": "2026-12-10", "end_date": "2026-12-01"})
        self.assertEqual(invalid_range.status_code, 400)

    def test_expired_or_revoked_invitation_cannot_be_accepted(self):
        invitee = get_user_model().objects.create_user(email="invitee@example.test", full_name="Invitee", password="Safe-Password-654!23")
        token = secrets.token_urlsafe(32)
        invitation = WorkspaceInvitation.objects.create(
            workspace=self.workspace,
            email=invitee.email,
            role=WorkspaceMembership.Role.MEMBER,
            token_hash=hashlib.sha256(token.encode()).hexdigest(),
            invited_by=self.owner,
            expires_at=timezone.now() - timedelta(seconds=1),
        )
        self.client.force_authenticate(invitee)
        expired = self.client.post("/api/v1/workspaces/accept-invitation/", {"token": token}, format="json")
        self.assertEqual(expired.status_code, 404)
        invitation.expires_at = timezone.now() + timedelta(days=1)
        invitation.revoked_at = timezone.now()
        invitation.save(update_fields=("expires_at", "revoked_at"))
        revoked = self.client.post("/api/v1/workspaces/accept-invitation/", {"token": token}, format="json")
        self.assertEqual(revoked.status_code, 404)

    def test_owner_can_revoke_pending_invitation(self):
        self.client.force_authenticate(self.owner)
        created = self.client.post(f"/api/v1/workspaces/{self.workspace.id}/invitations/", {"email": "invitee@example.test"}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        revoked = self.client.post(f"/api/v1/workspaces/{self.workspace.id}/invitations/{created.data['id']}/revoke/", format="json")
        self.assertEqual(revoked.status_code, 200, revoked.data)
        self.assertIsNotNone(revoked.data["revoked_at"])
        invitee = get_user_model().objects.create_user(email="invitee@example.test", full_name="Invitee", password="Safe-Password-654!23")
        self.client.force_authenticate(invitee)
        accepted = self.client.post("/api/v1/workspaces/accept-invitation/", {"token": created.data["token"]}, format="json")
        self.assertEqual(accepted.status_code, 404)

    def test_reporting_manager_changes_keep_effective_dated_history(self):
        employee = get_user_model().objects.create_user(email="report@example.test", full_name="Report User", password="Safe-Password-654!23")
        membership = WorkspaceMembership.objects.create(workspace=self.workspace, user=employee)
        path = f"/api/v1/workspaces/{self.workspace.id}/members/{membership.id}/"
        self.client.force_authenticate(self.owner)

        assigned = self.client.patch(path, {"manager_id": str(self.owner.id)}, format="json")
        self.assertEqual(assigned.status_code, 200, assigned.data)
        self.assertEqual(assigned.data["manager_id"], str(self.owner.id))
        history_path = f"/api/v1/workspaces/{self.workspace.id}/members/{membership.id}/reporting-history/"
        history = self.client.get(history_path)
        self.assertEqual(history.status_code, 200, history.data)
        self.assertEqual(len(history.data), 1)
        self.assertEqual(history.data[0]["manager_name"], self.owner.full_name)
        self.assertIsNone(history.data[0]["effective_until"])

        cleared = self.client.patch(path, {"manager_id": None}, format="json")
        self.assertEqual(cleared.status_code, 200, cleared.data)
        history = self.client.get(history_path)
        self.assertEqual(len(history.data), 2)
        self.assertIsNotNone(history.data[0]["effective_until"])
        self.assertIsNone(history.data[1]["manager_name"])
        self.assertEqual(history.data[0]["effective_until"], history.data[1]["effective_from"])
        rows = WorkspaceReportingManagerHistory.objects.filter(employee_membership=membership)
        self.assertEqual(rows.count(), 2)
        self.assertTrue(self.workspace.audit_events.filter(action="workspace.member_updated").exists())

    def test_project_manager_role_can_manage_projects_without_admin_privileges(self):
        member_link = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member)
        role = WorkspaceRole.objects.create(workspace=self.workspace, name="Workspace Project Manager", permissions={
            "manage_projects": True, "manage_project_access": True, "manage_tasks": True, "view_analytics": True,
        })
        member_link.custom_role = role
        member_link.save(update_fields=("custom_role",))
        from apps.hierarchy.models import Space
        private = Space.objects.create(workspace=self.workspace, name="Private project", visibility=Space.Visibility.PRIVATE, created_by=self.owner)
        self.client.force_authenticate(self.member)
        header = {"HTTP_X_WORKSPACE_ID": str(self.workspace.id)}

        spaces = self.client.get("/api/v1/hierarchy/spaces/", **header)
        self.assertEqual(spaces.status_code, 200, spaces.data)
        self.assertIn(str(private.id), [item["id"] for item in spaces.data])
        created_space = self.client.post("/api/v1/hierarchy/spaces/", {"name": "New project"}, format="json", **header)
        self.assertEqual(created_space.status_code, 201, created_space.data)
        task = self.client.post("/api/v1/home/tasks/", {"title": "Project manager task"}, format="json", **header)
        self.assertEqual(task.status_code, 201, task.data)
        changed_task = self.client.patch(f"/api/v1/home/tasks/{task.data['id']}/", {"title": "Updated project manager task"}, format="json", **header)
        self.assertEqual(changed_task.status_code, 200, changed_task.data)

        self.assertEqual(self.client.patch(f"/api/v1/workspaces/{self.workspace.id}/", {"name": "Not allowed"}, format="json").status_code, 403)
        self.assertEqual(self.client.post(f"/api/v1/workspaces/{self.workspace.id}/teams/", {"name": "Not allowed"}, format="json").status_code, 403)
        self.assertEqual(self.client.post(f"/api/v1/workspaces/{self.workspace.id}/roles/", {"name": "Not allowed"}, format="json").status_code, 403)
        self.assertEqual(self.client.post(f"/api/v1/workspaces/{self.workspace.id}/members/manual/", {"full_name": "Not allowed", "email": "no@example.test"}, format="json").status_code, 403)
    def test_admin_cannot_change_or_remove_another_admin(self):
        admin = get_user_model().objects.create_user(email="admin@example.test", full_name="Admin", password="Safe-Password-654!23")
        peer_admin = get_user_model().objects.create_user(email="peer-admin@example.test", full_name="Peer Admin", password="Safe-Password-654!23")
        WorkspaceMembership.objects.create(workspace=self.workspace, user=admin, role=WorkspaceMembership.Role.ADMIN)
        peer = WorkspaceMembership.objects.create(workspace=self.workspace, user=peer_admin, role=WorkspaceMembership.Role.ADMIN)
        self.client.force_authenticate(admin)
        path = f"/api/v1/workspaces/{self.workspace.id}/members/{peer.id}/"
        self.assertEqual(self.client.patch(path, {"state": "SUSPENDED"}, format="json").status_code, 403)
        self.assertEqual(self.client.post(f"{path}remove/").status_code, 403)
