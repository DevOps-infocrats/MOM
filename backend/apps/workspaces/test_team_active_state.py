from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from apps.home.models import HomeTask

from .models import TeamMembership


class TeamActiveStateTests(APITestCase):
    def setUp(self):
        users = get_user_model().objects
        self.owner = users.create_user("team-state-owner@example.test")
        self.member = users.create_user("team-state-member@example.test")
        self.workspace = self.owner.owned_workspaces.get()
        self.membership = self.workspace.memberships.create(user=self.member)
        self.team = self.workspace.teams.create(name="Product")
        self.path = f"/api/v1/workspaces/{self.workspace.pk}/teams/{self.team.pk}/"
        self.client.force_authenticate(self.owner)

    def test_team_state_is_reversible_and_removal_preserves_workspace_membership(self):
        TeamMembership.objects.create(team=self.team, membership=self.membership)
        task = HomeTask.objects.create(owner=self.owner, workspace=self.workspace, title="Existing", team=self.team)
        self.assertTrue(self.team.is_active)
        response = self.client.patch(self.path, {"is_active": False}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(response.data["is_active"])
        task.refresh_from_db()
        self.assertEqual(task.team_id, self.team.pk)
        self.assertTrue(self.team.members.filter(pk=self.membership.pk).exists())
        headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.pk)}
        response = self.client.post("/api/v1/home/tasks/", {"title": "New", "team_id": str(self.team.pk)}, format="json", **headers)
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn("choose an active team", str(response.data).lower())

        roster = self.path + "members/"
        user = {"user_id": str(self.member.pk)}
        self.assertEqual(self.client.delete(roster, user, format="json").status_code, 204)
        self.assertTrue(self.workspace.memberships.filter(pk=self.membership.pk).exists())
        self.assertFalse(self.team.members.filter(pk=self.membership.pk).exists())
        self.assertEqual(self.client.post(roster, user, format="json").status_code, 400)
        response = self.client.patch(self.path, {"is_active": True}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertTrue(response.data["is_active"])
        self.assertEqual(self.client.post(roster, user, format="json").status_code, 201)

    def test_regular_member_cannot_change_team_state(self):
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.patch(self.path, {"is_active": False}, format="json").status_code, 403)
        self.team.refresh_from_db()
        self.assertTrue(self.team.is_active)
