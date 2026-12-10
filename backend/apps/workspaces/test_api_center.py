from datetime import timedelta

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.utils import timezone
from rest_framework.test import APITestCase

from apps.home.models import HomeTask
from .models import WorkspaceApiKey, WorkspaceMembership


class ApiCenterTests(APITestCase):
    reference = "/api/v1/api-docs/"
    keys = reference + "keys/"
    integration = "/api/v1/integrations/"

    def setUp(self):
        cache.clear()
        users = get_user_model()
        self.owner = users.objects.create_user(email="api-owner@example.test", full_name="API Owner")
        self.reader = users.objects.create_user(email="api-reader@example.test", full_name="API Reader")
        self.workspace = self.owner.owned_workspaces.get()
        self.headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.pk)}
        self.client.force_authenticate(self.owner)

    def issue(self, scopes=("tasks:read",)):
        response = self.client.post(self.keys, {"label": "Reporting", "scopes": scopes, "days": 7},
                                    format="json", **self.headers)
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        return response.data

    def test_catalog_includes_real_workspace_and_integration_routes(self):
        response = self.client.get(self.reference, **self.headers)
        self.assertEqual(response.status_code, 200, response.data)
        indexed = {(row["method"], row["path"]): row for row in response.data["endpoints"]}
        self.assertEqual(indexed[("GET", self.integration + "tasks/{task_id}/")]["scope"], "tasks:read")
        self.assertEqual(indexed[("GET", "/api/v1/home/tasks/")]["auth"], "Session bearer")
        self.assertIn(("POST", "/api/v1/home/tasks/"), indexed)
        self.assertNotIn(("GET", "/admin/"), indexed)
        self.assertGreater(len(indexed), 100)

    def test_keys_are_one_time_workspace_bound_and_scope_checked(self):
        current = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Accessible task")
        archived = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Archived task", archived_at=timezone.now())
        other = HomeTask.objects.create(workspace=self.reader.owned_workspaces.get(), owner=self.reader, title="Outside")
        created = self.issue()
        raw = created["secret"]
        key = WorkspaceApiKey.objects.get(pk=created["key"]["id"])
        self.assertNotEqual(key.digest, raw)
        self.assertNotIn(raw, self.client.get(self.keys, **self.headers).content.decode())
        self.client.force_authenticate(None)
        auth = {"HTTP_X_API_KEY": raw}
        self.assertEqual(self.client.get(self.integration + "workspace/", **auth).status_code, 403)
        response = self.client.get(self.integration + "tasks/", {"q": "Accessible"}, **auth)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([row["id"] for row in response.data["results"]], [current.pk])
        self.assertNotIn("description", response.data["results"][0])
        for task in (archived, other):
            self.assertEqual(self.client.get(f"{self.integration}tasks/{task.pk}/", **auth).status_code, 404)
        self.assertEqual(self.client.get(self.integration + "tasks/", HTTP_X_WORKSPACE_ID=str(other.workspace_id), **auth).status_code, 403)
        self.assertEqual(self.client.post(self.integration + "tasks/", {}, **auth).status_code, 405)
        self.assertEqual(self.client.get("/api/v1/home/tasks/", **auth).status_code, 401)
        self.assertEqual(self.client.get(self.keys, **auth).status_code, 401)
        key.refresh_from_db()
        self.assertIsNotNone(key.last_used_at)

    def test_rotate_revokes_old_key_and_expired_and_suspended_keys_stop_working(self):
        first = self.issue(("workspace:read",))
        rotate = self.client.post(f"{self.keys}{first['key']['id']}/rotate/", {}, format="json", **self.headers)
        self.assertEqual(rotate.status_code, 201)
        new_key = rotate.data["key"]["id"]
        url = self.integration + "workspace/"
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(url, HTTP_X_API_KEY=first["secret"]).status_code, 401)
        self.assertEqual(self.client.get(url, HTTP_X_API_KEY=rotate.data["secret"]).status_code, 200)
        self.assertEqual(self.client.get(url, HTTP_X_API_KEY="not-a-key").status_code, 401)
        WorkspaceApiKey.objects.filter(pk=new_key).update(expires_at=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.client.get(url, HTTP_X_API_KEY=rotate.data["secret"]).status_code, 401)
        self.client.force_authenticate(self.owner)
        active = self.issue(("workspace:read",))
        self.client.force_authenticate(None)
        WorkspaceMembership.objects.filter(workspace=self.workspace, user=self.owner).update(state="SUSPENDED")
        self.assertEqual(self.client.get(url, HTTP_X_API_KEY=active["secret"]).status_code, 401)

    def test_nonadmins_cannot_view_or_manage_keys(self):
        issued = self.issue()
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.reader, role="MEMBER")
        self.client.force_authenticate(self.reader)
        self.assertEqual(self.client.get(self.reference, **self.headers).status_code, 403)
        self.assertEqual(self.client.get(self.keys, **self.headers).status_code, 403)
        self.assertEqual(self.client.post(f"{self.keys}{issued['key']['id']}/revoke/", {}, **self.headers).status_code, 403)
        self.assertEqual(self.client.post(f"{self.keys}{issued['key']['id']}/revoke/", {},
                                          HTTP_X_WORKSPACE_ID=str(self.reader.owned_workspaces.get().pk)).status_code, 404)

    def test_revocation_is_immediate_and_pagination_is_stable(self):
        for i in range(3):
            HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title=f"Task {i}")
        issued = self.issue()
        auth = {"HTTP_X_API_KEY": issued["secret"]}
        url = self.integration + "tasks/"
        self.client.force_authenticate(None)
        first = self.client.get(url, {"limit": 2}, **auth).data
        self.assertEqual(len(first["results"]), 2)
        second = self.client.get(url, {"limit": 2, "after": first["next_cursor"]}, **auth).data
        self.assertEqual(len(second["results"]), 1)
        self.assertIsNone(second["next_cursor"])
        self.assertNotIn(second["results"][0]["id"], [row["id"] for row in first["results"]])
        self.client.force_authenticate(self.owner)
        revoke = self.client.post(f"{self.keys}{issued['key']['id']}/revoke/", {}, **self.headers)
        self.assertEqual(revoke.status_code, 200)
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(url, **auth).status_code, 401)
