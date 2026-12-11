from uuid import uuid4

from django.contrib.auth import get_user_model
from django.test import override_settings
from rest_framework.test import APITestCase
from rest_framework_simplejwt.tokens import AccessToken

from apps.chat.access import can_access_room
from apps.chat.models import ChatRoom
from apps.hierarchy.models import Space, WorkList
from apps.home.models import HomeTask
from .models import Workspace, WorkspaceMembership


class PortalAdminWorkspaceTests(APITestCase):
    def setUp(self):
        users = get_user_model().objects
        self.portal = users.create_user(email="portal-admin@example.test", role="ADMIN")
        self.owner = users.create_user(email="workspace-owner@example.test")
        self.member = users.create_user(email="regular-member@example.test")
        self.workspace = self.owner.owned_workspaces.get()
        self.source = self.portal.owned_workspaces.get()
        self.other = self.member.owned_workspaces.get()
        self.space = Space.objects.create(workspace=self.workspace, name="Private space", visibility="PRIVATE")
        work_list = WorkList.objects.create(space=self.space, name="Private list", visibility="PRIVATE")
        self.task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Private task", work_list=work_list)
        self.outside = HomeTask.objects.create(workspace=self.other, owner=self.member, title="Other workspace task")
        self.url = f"/api/v1/workspaces/{self.workspace.pk}/"
        self.task_url = f"/api/v1/home/tasks/{self.task.pk}/"
        self.headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.pk)}

    def login(self, user):
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(user)}")

    def test_portal_admin_lists_workspaces_without_creating_memberships(self):
        self.login(self.portal)
        response = self.client.get("/api/v1/workspaces/")
        self.assertEqual(response.status_code, 200, response.data)
        rows = response.data["results"] if isinstance(response.data, dict) else response.data
        self.assertEqual({row["id"] for row in rows}, {str(pk) for pk in Workspace.objects.values_list("pk", flat=True)})
        row = next(row for row in rows if row["id"] == str(self.workspace.pk))
        self.assertEqual(row["role"], "ADMIN")
        self.assertTrue(row["portal_admin"])
        self.assertTrue(all(row["effective_permissions"].values()))
        self.assertFalse(self.workspace.memberships.filter(user=self.portal).exists())

    def test_portal_admin_can_manage_selected_workspace_without_changing_owner(self):
        self.login(self.portal)
        task = self.client.get(self.task_url, **self.headers)
        self.assertEqual(task.status_code, 200, task.data)
        self.assertEqual(self.client.get(f"/api/v1/home/tasks/{self.outside.pk}/", **self.headers).status_code, 404)
        self.assertEqual(self.client.get(f"/api/v1/chat/tasks/{self.task.pk}/messages/", **self.headers).status_code, 200)
        self.assertEqual(self.client.get(f"{self.url}members/", **self.headers).status_code, 200)
        roles = self.client.get(f"{self.url}roles/", **self.headers)
        self.assertEqual(roles.status_code, 200, roles.data)
        for module in ("delivery-insights", "watchers"):
            result = self.client.get(f"{self.url}{module}/", **self.headers)
            self.assertEqual(result.status_code, 200, result.data)
        changed = self.client.patch(self.url, {"name": "Updated workspace"}, format="json", **self.headers)
        self.assertEqual(changed.status_code, 200, changed.data)
        self.workspace.refresh_from_db()
        self.assertEqual(self.workspace.owner_id, self.owner.pk)
        anchor = self.workspace.memberships.get(user=self.portal)
        self.assertEqual((anchor.role, anchor.state, anchor.portal_admin_anchor), ("MEMBER", "SUSPENDED", True))
        people = self.client.get(f"{self.url}members/", **self.headers)
        self.assertNotIn(str(anchor.pk), [row["id"] for row in people.data])
        self.assertEqual(self.client.patch(f"{self.url}members/{anchor.pk}/", {"state":"ACTIVE"}, format="json", **self.headers).status_code, 404)

    def test_member_and_workspace_admin_cannot_switch_into_unjoined_workspace(self):
        for role in ("MEMBER", "ADMIN"):
            WorkspaceMembership.objects.update_or_create(workspace=self.source, user=self.member, defaults={"role":role})
            self.login(self.member)
            self.assertEqual(self.client.get(self.url, **self.headers).status_code, 404)
            self.assertEqual(self.client.get(self.task_url, **self.headers).status_code, 403)
            rows = self.client.get("/api/v1/workspaces/").data
            rows = rows["results"] if isinstance(rows, dict) else rows
            self.assertNotIn(str(self.workspace.pk), {row["id"] for row in rows})

    def test_demoting_portal_admin_rechecks_access_even_using_same_jwt(self):
        self.login(self.portal)
        self.assertEqual(self.client.get(self.task_url, **self.headers).status_code, 200)
        get_user_model().objects.filter(pk=self.portal.pk).update(role="MEMBER")
        self.assertEqual(self.client.get(self.task_url, **self.headers).status_code, 403)
        self.assertEqual(self.client.get(self.url, **self.headers).status_code, 404)

    def test_portal_admin_does_not_overwrite_workspace_role_denials(self):
        row = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.portal, role="MEMBER",
                                                permission_overrides={"use_tasks":False})
        self.login(self.portal)
        self.assertEqual(self.client.get(self.task_url, **self.headers).status_code, 200)
        row.refresh_from_db()
        self.assertEqual(row.role, "MEMBER")
        self.assertFalse(row.has_permission("use_tasks"))
        chat = ChatRoom.objects.create(workspace=self.workspace, kind=ChatRoom.Kind.DIRECT)
        self.assertFalse(can_access_room(self.portal, chat))

    def test_api_keys_cannot_extend_portal_privileges(self):
        self.login(self.portal)
        keys = "/api/v1/api-docs/keys/"
        payload = {"label":"Reporting","scopes":["tasks:read"],"days":7}
        self.assertEqual(self.client.post(keys,payload,format="json",**self.headers).status_code,403)
        issued = self.client.post(keys,payload,format="json",HTTP_X_WORKSPACE_ID=str(self.source.pk))
        self.assertEqual(issued.status_code,201,issued.data)
        self.client.credentials(HTTP_X_API_KEY=issued.data["secret"])
        self.assertEqual(self.client.get("/api/v1/integrations/tasks/",**self.headers).status_code,403)
        self.assertEqual(self.client.get(self.task_url,**self.headers).status_code,401)

    @override_settings(PROJECT_PLANNING_ENABLED=True)
    def test_portal_admin_can_create_project_without_taking_workspace_ownership(self):
        self.login(self.portal)
        response = self.client.post("/api/v1/project-planning/projects/", {"space_id":str(self.space.pk),"name":"Cross-workspace project"},
                                    format="json", HTTP_IDEMPOTENCY_KEY=str(uuid4()), **self.headers)
        self.assertEqual(response.status_code,201,getattr(response,"data",None))
        self.assertEqual(self.workspace.owner_id,self.owner.pk)
