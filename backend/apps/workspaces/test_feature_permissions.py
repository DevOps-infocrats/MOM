from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase
from rest_framework_simplejwt.tokens import AccessToken

from .models import WorkspaceMembership, WorkspaceRole


class FeaturePermissionMatrixTests(APITestCase):
    def setUp(self):
        users = get_user_model()
        self.owner = users.objects.create_user("matrix-owner@example.test")
        self.member = users.objects.create_user("matrix-member@example.test")
        self.workspace = self.owner.owned_workspaces.get()
        self.role = WorkspaceRole.objects.create(workspace=self.workspace, name="Matrix role")
        self.membership = WorkspaceMembership.objects.create(
            workspace=self.workspace, user=self.member, custom_role=self.role,
        )
        self.client.credentials(
            HTTP_AUTHORIZATION="Bearer " + str(AccessToken.for_user(self.member)),
            HTTP_X_WORKSPACE_ID=str(self.workspace.pk),
        )

    def set_permissions(self, **values):
        self.role.permissions = values
        self.role.save(update_fields=["permissions"])

    def test_sidebar_hide_does_not_revoke_api_access(self):
        self.set_permissions(show_inbox=False)
        self.assertEqual(self.client.get("/api/v1/home/inbox/?state=PRIMARY").status_code, 200)
        self.membership.refresh_from_db()
        self.assertFalse(self.membership.has_permission("show_inbox"))
        self.assertTrue(self.membership.has_permission("use_inbox"))

    def test_feature_denial_blocks_direct_reads_and_writes(self):
        self.set_permissions(use_tasks=False, use_chat=False, use_inbox=False,
                             use_spaces=False, use_projects=False, use_planner=False,
                             use_meetings=False, use_posts=False, use_connectors=False, use_teams=False)
        for path in (
            "/api/v1/home/tasks/", "/api/v1/home/overview/all-tasks/",
            "/api/v1/chat/rooms/", "/api/v1/home/inbox/?state=PRIMARY",
            "/api/v1/hierarchy/spaces/", "/api/v1/project-planning/projects/",
            "/api/v1/planner/agenda/", "/api/v1/home/meetings/", "/api/v1/home/posts/",
            "/api/v1/home/zoom/status/", f"/api/v1/workspaces/{self.workspace.pk}/members/",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 403)
        self.assertEqual(self.client.post("/api/v1/home/tasks/", {"title":"No create"}, format="json").status_code, 403)

    def test_can_view_tasks_without_creating_them_and_owner_cannot_be_locked_out(self):
        self.set_permissions(create_tasks=False)
        self.assertEqual(self.client.get("/api/v1/home/tasks/").status_code, 200)
        self.assertEqual(self.client.post("/api/v1/home/tasks/", {"title":"No create"}, format="json").status_code, 403)
        self.assertTrue(self.workspace.memberships.get(user=self.owner).has_permission("create_tasks"))

    def test_role_inheritance_and_member_override_have_separate_effects(self):
        self.set_permissions(use_posts=False, show_posts=True)
        child = WorkspaceRole.objects.create(workspace=self.workspace, name="Child role", parent=self.role)
        self.membership.custom_role = child
        self.membership.permission_overrides = {"show_posts": False}
        self.membership.save()
        self.assertFalse(self.membership.has_permission("use_posts"))
        self.assertFalse(self.membership.has_permission("show_posts"))
        self.assertEqual(self.client.get("/api/v1/home/posts/").status_code, 403)
