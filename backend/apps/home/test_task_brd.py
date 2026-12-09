from io import BytesIO
from zipfile import ZipFile

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from rest_framework.test import APITestCase

from apps.workspaces.models import WorkspaceMembership, WorkspaceRole
from .models import HomeTask, HomeTaskBrdVersion


class TaskBrdTests(APITestCase):
    def setUp(self):
        user_model = get_user_model()
        self.owner = user_model.objects.create_user(email="brd-owner@example.test", full_name="Owner")
        self.other = user_model.objects.create_user(email="brd-other@example.test", full_name="Other")
        self.workspace = self.owner.owned_workspaces.get()
        self.task = HomeTask.objects.create(owner=self.owner, workspace=self.workspace, title="Requirements")
        self.url = f"/api/v1/home/tasks/{self.task.pk}/brd/"
        self.headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.pk)}
        self.client.force_authenticate(self.owner)

    def upload(self, name="requirements.pdf", content=b"%PDF-1.7\n%%EOF"):
        return self.client.post(self.url, {"file": SimpleUploadedFile(name, content)}, format="multipart", **self.headers)

    def test_upload_reopen_download_and_replace(self):
        self.assertIsNone(self.client.get(self.url, **self.headers).data["document"])
        self.assertEqual(self.upload().status_code, 201)
        self.assertEqual(self.client.get(self.url, **self.headers).data["document"]["name"], "requirements.pdf")
        response = self.client.get(self.url + "download/", **self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(b"".join(response.streaming_content), b"%PDF-1.7\n%%EOF")
        self.assertIn("attachment", response["Content-Disposition"])
        self.assertEqual(response["Cache-Control"], "private, no-store")
        docx = BytesIO()
        with ZipFile(docx, "w") as archive:
            archive.writestr("[Content_Types].xml", "<Types/>")
            archive.writestr("word/document.xml", "<document/>")
        self.assertEqual(self.upload("replacement.DOCX", docx.getvalue()).status_code, 201)
        self.assertEqual(self.upload("third.pdf", b"%PDF-1.7\nThird").status_code, 201)
        self.assertEqual(HomeTaskBrdVersion.objects.count(), 3)
        payload = self.client.get(self.url, **self.headers).data
        self.assertEqual(payload["document"]["name"], "third.pdf")
        self.assertEqual([item["version"] for item in payload["versions"]], [3, 2, 1])
        v1 = self.client.get(self.url + "download/?version=1", **self.headers)
        v2 = self.client.get(self.url + "download/?version=2", **self.headers)
        self.assertEqual(b"".join(v1.streaming_content), b"%PDF-1.7\n%%EOF")
        self.assertEqual(b"".join(v2.streaming_content), docx.getvalue())
        self.assertEqual(self.client.get(self.url + "download/?version=4", **self.headers).status_code, 404)

    def test_invalid_or_oversized_upload_does_not_replace_existing(self):
        self.assertEqual(self.upload().status_code, 201)
        for name, data in [("wrong.exe", b"%PDF-1.7"), ("wrong.pdf", b"not a PDF"), ("wrong.docx", b"not a zip"),
                           ("empty.pdf", b""), ("large.pdf", b"%PDF-" + b" " * (10 * 1024 * 1024))]:
            with self.subTest(name=name):
                self.assertEqual(self.upload(name, data).status_code, 400)
        self.assertEqual(HomeTaskBrdVersion.objects.get(task=self.task).name, "requirements.pdf")

    def test_other_workspace_and_anonymous_cannot_access_brd(self):
        self.assertEqual(self.upload().status_code, 201)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(self.url, **self.headers).status_code, 403)
        self.assertEqual(self.client.get(self.url + "download/", **self.headers).status_code, 403)
        self.assertEqual(self.upload().status_code, 403)
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(self.url + "download/", **self.headers).status_code, 401)


    def test_read_only_developer_can_download_but_cannot_replace(self):
        self.assertEqual(self.upload().status_code, 201)
        WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other, custom_role=self.workspace.roles.get(preset=WorkspaceRole.Preset.DEVELOPER))
        self.task.reviewers.add(self.other)
        self.client.force_authenticate(self.other)
        metadata = self.client.get(self.url, **self.headers)
        self.assertEqual(metadata.status_code, 200, metadata.data)
        self.assertFalse(metadata.data["can_upload"])
        response = self.client.get(self.url + "download/", **self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertTrue(b"".join(response.streaming_content).startswith(b"%PDF-"))
        self.assertEqual(self.upload().status_code, 403)
        self.task.assignees.add(self.other)
        self.assertEqual(self.upload().status_code, 201)

    def test_archived_task_document_disappears(self):
        self.assertEqual(self.upload().status_code, 201)
        HomeTask.objects.filter(pk=self.task.pk).update(archived_at=timezone.now())
        self.assertEqual(self.client.get(self.url + "download/", **self.headers).status_code, 404)
