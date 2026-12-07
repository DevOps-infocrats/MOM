from django.contrib.auth import get_user_model
from django.test import override_settings
from rest_framework.test import APITestCase
from rest_framework_simplejwt.tokens import AccessToken

from apps.home.models import HomeTask
from .models import Team, TeamMembership, WorkspaceMembership


@override_settings(ENABLE_DEVELOPER_WORKSPACE_ROLE=False)
class OperationalRoleTests(APITestCase):
    def setUp(self):
        user = get_user_model()
        self.owner = user.objects.create_user("roleowner@example.test", "Example-pass-992!", full_name="Role Owner")
        self.actor = user.objects.create_user("roleactor@example.test", "Example-pass-992!", full_name="Role Actor")
        self.workspace = self.owner.owned_workspaces.get()
        self.member = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.actor)
        self.base = f"/api/v1/workspaces/{self.workspace.id}"
        self.client.force_authenticate(self.owner)
        self.presets = {row.preset: row for row in self.workspace.roles.all()}

    def assign(self, code):
        return self.client.patch(f"{self.base}/members/{self.member.id}/",
                                 {"custom_role_id": str(self.presets[code].id)}, format="json")

    def test_presets_are_workspace_specific_unassigned_and_immutable(self):
        self.assertEqual(set(self.presets), {"MANAGEMENT", "BUSINESS_ANALYST", "DEVELOPER"})
        self.assertIsNone(self.member.custom_role_id)
        self.assertFalse(self.workspace.memberships.filter(custom_role__isnull=False).exists())
        data = self.client.get(f"{self.base}/roles/").data
        self.assertEqual({d["preset"] for d in data if d["assignable"]}, {"MANAGEMENT", "BUSINESS_ANALYST"})
        for role in self.presets.values():
            url = f"{self.base}/roles/{role.pk}/"
            self.assertEqual(self.client.patch(url, {"name": "Changed"}, format="json").status_code, 403)
            self.assertEqual(self.client.delete(url).status_code, 403)
        other_role = self.actor.owned_workspaces.get().roles.get(preset="MANAGEMENT")
        response = self.client.patch(f"{self.base}/members/{self.member.id}/",
                                     {"custom_role_id": str(other_role.id)}, format="json")
        self.assertEqual(response.status_code, 400)

    def test_management_receives_workspace_permissions_not_portal_permissions(self):
        self.assertEqual(self.assign("MANAGEMENT").status_code, 200)
        self.client.force_authenticate(self.actor)
        detail = self.client.get(f"{self.base}/").data
        self.assertEqual(detail["role"], "MEMBER")
        self.assertEqual(detail["work_role"], "MANAGEMENT")
        self.assertTrue(all(detail["effective_permissions"].values()))
        self.assertNotIn("admin:access", self.client.get("/api/v1/auth/me/").data["permissions"])
        self.assertEqual(self.client.post(f"{self.base}/teams/", {"name": "Management team"}, format="json").status_code, 201)

    def test_ba_can_view_workspace_tasks_but_cannot_manage_people_or_roles(self):
        WorkspaceMembership.objects.filter(pk=self.member.pk).update(permission_overrides={"manage_roles": True})
        self.assertEqual(self.assign("BUSINESS_ANALYST").status_code, 200)
        task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Scope check")
        self.client.force_authenticate(self.actor)
        detail = self.client.get(f"{self.base}/").data
        self.assertEqual(detail["work_role"], "BUSINESS_ANALYST")
        self.assertFalse(detail["effective_permissions"]["manage_roles"])
        self.assertEqual(self.client.post(f"{self.base}/roles/", {"name": "Cannot create"}, format="json").status_code, 403)
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{task.id}/", HTTP_X_WORKSPACE_ID=str(self.workspace.id)).status_code, 200)
        outsider_workspace = get_user_model().objects.create_user("elsewhere@example.test", "Example-pass-992!", full_name="Outside").owned_workspaces.get()
        self.assertEqual(self.client.get(f"/api/v1/workspaces/{outsider_workspace.pk}/").status_code, 404)

    def test_developer_cannot_be_assigned_until_all_surfaces_are_scoped(self):
        self.assertEqual(self.assign("DEVELOPER").status_code, 400)
        self.member.refresh_from_db()
        self.assertIsNone(self.member.custom_role_id)

    def test_developer_task_query_limits_team_and_direct_participation(self):
        self.member.custom_role = self.presets["DEVELOPER"]
        self.member.save(update_fields=["custom_role"])
        my_team = Team.objects.create(workspace=self.workspace, name="My team")
        other_team = Team.objects.create(workspace=self.workspace, name="Another team")
        TeamMembership.objects.create(team=my_team, membership=self.member)
        shared_direct = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Direct participation")
        shared_direct.reviewers.add(self.actor)
        own = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Own team", team=my_team)
        unrelated = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Unrelated", team=other_team)
        workspace_task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Not shared")
        self.client.force_authenticate(self.actor)
        for task in (own, shared_direct):
            self.assertEqual(self.client.get(f"/api/v1/home/tasks/{task.id}/", HTTP_X_WORKSPACE_ID=str(self.workspace.id)).status_code, 200)
        for task in (unrelated, workspace_task):
            self.assertEqual(self.client.get(f"/api/v1/home/tasks/{task.id}/", HTTP_X_WORKSPACE_ID=str(self.workspace.id)).status_code, 404)

    def test_task_sharing_is_explicit_scoped_and_revocable(self):
        self.member.custom_role = self.presets["DEVELOPER"]
        self.member.save(update_fields=["custom_role"])
        collaborator = Team.objects.create(workspace=self.workspace, name="Collaborating team")
        owning = Team.objects.create(workspace=self.workspace, name="Owning team")
        outside = Team.objects.create(workspace=self.actor.owned_workspaces.get(), name="Separate workspace team")
        TeamMembership.objects.create(team=collaborator, membership=self.member)
        task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Shared task", team=owning)
        unrelated = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Other work", team=owning)
        detail = f"/api/v1/home/tasks/{task.id}/"
        share = f"{detail}collaborating-teams/"
        headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.id)}
        self.assertEqual(self.client.put(share, {"team_ids": [str(outside.id)]}, format="json", **headers).status_code, 400)
        response = self.client.put(share, {"team_ids": [str(collaborator.id)]}, format="json", **headers)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data[0]["id"], collaborator.id)
        self.client.force_authenticate(self.actor)
        response = self.client.get(detail, **headers)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["visible_collaboration_team_ids"], [str(collaborator.id)])
        self.assertEqual(self.client.patch(detail, {"title": "Not allowed"}, format="json", **headers).status_code, 403)
        self.assertEqual(self.client.put(share, {"team_ids": []}, format="json", **headers).status_code, 403)
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{unrelated.id}/", **headers).status_code, 404)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.client.put(share, {"team_ids": []}, format="json", **headers).status_code, 200)
        self.client.force_authenticate(self.actor)
        self.assertEqual(self.client.get(detail, **headers).status_code, 404)

    @override_settings(ENABLE_DEVELOPER_WORKSPACE_ROLE=True)
    def test_developer_surface_defaults_to_deny_with_real_jwt(self):
        response = self.assign("DEVELOPER")
        self.assertEqual(response.status_code, 200, response.data)
        own_workspace = self.actor.owned_workspaces.get()
        self.client.force_authenticate(user=None)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(self.actor)}")
        dev_headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.pk)}
        owner_headers = {"HTTP_X_WORKSPACE_ID": str(own_workspace.pk)}
        for path in (
            "/api/v1/home/meetings/", "/api/v1/home/posts/", "/api/v1/home/inbox/", "/api/v1/home/task-fields/",
            "/api/v1/hierarchy/spaces/", "/api/v1/chat/rooms/", "/api/v1/project-planning/projects/",
            f"{self.base}/roles/", f"{self.base}/presence/",
        ):
            response = self.client.get(path, **dev_headers)
            self.assertEqual(response.status_code, 403, (path, response.status_code))
        self.assertEqual(self.client.get(f"{self.base}/roles/", **owner_headers).status_code, 403)
        self.assertEqual(self.client.get("/api/v1/home/inbox/", **owner_headers).status_code, 403)
        self.assertEqual(self.client.get("/api/v1/auth/me/", **dev_headers).status_code, 200)
        self.assertEqual(self.client.get("/api/v1/workspaces/", **dev_headers).status_code, 200)
        self.assertEqual(self.client.get("/api/v1/home/tasks/", **dev_headers).status_code, 200)
        self.assertEqual(self.client.get("/api/v1/hierarchy/spaces/", **owner_headers).status_code, 200)

    @override_settings(ENABLE_DEVELOPER_WORKSPACE_ROLE=True)
    def test_team_and_overview_never_reveal_hidden_parent_or_other_rosters(self):
        self.assertEqual(self.assign("DEVELOPER").status_code, 200)
        other = Team.objects.create(workspace=self.workspace, name="Unrelated parent")
        mine = Team.objects.create(workspace=self.workspace, name="Developer team", parent_team=other)
        TeamMembership.objects.create(team=mine, membership=self.member)
        hidden = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, team=other, title="Hidden parent")
        subtask = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, team=mine, parent=hidden, title="Visible subtask")
        subtask.blocked_by.add(hidden)
        self.client.force_authenticate(user=None)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(self.actor)}")
        headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.pk)}
        teams = self.client.get(f"{self.base}/teams/", **headers)
        self.assertEqual(teams.status_code, 200, teams.data)
        self.assertEqual([str(team["id"]) for team in teams.data], [str(mine.id)])
        self.assertIsNone(teams.data[0]["parent_id"])
        self.assertIsNone(teams.data[0]["parent_name"])
        self.assertEqual(self.client.get(f"{self.base}/teams/{other.id}/members/", **headers).status_code, 404)
        self.assertEqual(self.client.get(f"{self.base}/teams/{mine.id}/members/", **headers).status_code, 200)
        directory = self.client.get(f"{self.base}/members/", **headers)
        self.assertEqual([str(member["user_id"]) for member in directory.data], [str(self.actor.id)])
        overview = self.client.get("/api/v1/home/overview/all-tasks/", **headers)
        self.assertEqual(overview.status_code, 200, overview.data)
        self.assertEqual([str(task["id"]) for task in overview.data["results"]], [str(subtask.id)])
        visible = overview.data["results"][0]
        self.assertIsNone(visible["parent"])
        self.assertEqual(visible["dependency_ids"], [])

    def test_disabling_further_assignments_does_not_remove_existing_scope(self):
        with override_settings(ENABLE_DEVELOPER_WORKSPACE_ROLE=True):
            self.assertEqual(self.assign("DEVELOPER").status_code, 200)
        self.client.force_authenticate(user=None)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(self.actor)}")
        headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.pk)}
        self.assertEqual(self.client.get(f"{self.base}/", **headers).data["work_role"], "DEVELOPER")
        self.assertEqual(self.client.get("/api/v1/home/posts/", **headers).status_code, 403)
