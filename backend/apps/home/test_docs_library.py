from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from rest_framework.test import APITestCase

from apps.chat.models import ChatAttachment, ChatMessage, ChatParticipant, ChatRoom
from apps.hierarchy.models import Space, TaskListMembership, WorkList
from apps.workspaces.models import WorkspaceMembership, WorkspaceRole

from .models import HomeTask, HomeTaskAttachment, HomeTaskBrdVersion, WorkspaceDocument


class DocsLibraryTests(APITestCase):
    url = "/api/v1/home/docs/"

    def setUp(self):
        users = get_user_model()
        self.owner = users.objects.create_user(email="docs-owner@example.test", full_name="Documents Owner")
        self.reader = users.objects.create_user(email="docs-reader@example.test", full_name="Reader")
        self.workspace = self.owner.owned_workspaces.get()
        self.headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.pk)}
        self.client.force_authenticate(self.owner)
        self.space = Space.objects.create(workspace=self.workspace, created_by=self.owner, name="Product")
        self.public = WorkList.objects.create(space=self.space, name="Release")
        self.private = WorkList.objects.create(space=self.space, name="Private planning", visibility="PRIVATE")
        self.task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Release notes", work_list=self.public)
        self.reader_membership = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.reader, role="MEMBER")

    def get(self, **params):
        response = self.client.get(self.url, params, **self.headers)
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def test_search_and_scopes_cover_existing_attachments_brd_and_direct_files(self):
        legacy = HomeTaskAttachment.objects.create(task=self.task, name="spec.txt", content=b"spec", size=4)
        HomeTaskBrdVersion.objects.create(task=self.task, version=2, name="requirements.pdf", content=b"PDF", size=3,
                                         uploaded_at=timezone.now(), uploaded_by=self.owner)
        WorkspaceDocument.objects.create(workspace=self.workspace, name="handbook.txt", content=b"OK", size=2)
        WorkspaceDocument.objects.create(workspace=self.workspace, portfolio=self.public, name="logo.png", content=b"x", size=1)
        self.assertEqual({item["kind"] for item in self.get()["files"]}, {"attachment", "brd", "workspace", "portfolio"})
        rows = self.get(scope="task", q="release notes")["files"]
        self.assertEqual([(row["filename"], row["version_number"]) for row in rows], [("requirements.pdf", 2), ("spec.txt", 0)])
        self.assertIsNone(rows[1]["uploaded"])
        self.assertEqual(rows[0]["uploader"], "Documents Owner")
        self.assertEqual(len(self.get(scope="portfolio", portfolio=self.public.pk)["files"]), 3)
        self.assertEqual(self.get(scope="workspace")["files"][0]["filename"], "handbook.txt")
        response = self.client.get(f"{self.url}attachment/{legacy.pk}/download/", **self.headers)
        self.assertEqual(b"".join(response.streaming_content), b"spec")
        self.assertEqual(response["Cache-Control"], "private, no-store")

    def test_members_cannot_list_or_download_private_portfolios_other_workspaces_or_dms(self):
        private_file = WorkspaceDocument.objects.create(workspace=self.workspace, portfolio=self.private,
                                                         name="secret.txt", content=b"x", size=1)
        hidden_task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Confidential",
                                              work_list=self.private)
        hidden_attachment = HomeTaskAttachment.objects.create(task=hidden_task, name="hidden.txt", content=b"x", size=1)
        other_file = WorkspaceDocument.objects.create(workspace=self.reader.owned_workspaces.get(),
                                                       name="different.txt", content=b"x", size=1)
        dm = ChatRoom.objects.create(workspace=self.workspace, kind="DIRECT")
        ChatParticipant.objects.create(room=dm, user=self.owner)
        message = ChatMessage.objects.create(room=dm, author=self.owner, body="Private")
        chat_file = ChatAttachment.objects.create(message=message, original_name="private-chat.txt", size=1,
                                                  uploaded_by=self.owner, file="chat/example.txt")
        self.assertIn("private-chat.txt", [item["filename"] for item in self.get(scope="chat")["files"]])
        self.client.force_authenticate(self.reader)
        self.assertEqual(self.get()["files"], [])
        for kind, item in (("chat", chat_file), ("portfolio", private_file), ("attachment", hidden_attachment),
                           ("workspace", other_file)):
            self.assertEqual(self.client.get(f"{self.url}{kind}/{item.pk}/download/", **self.headers).status_code, 404)
        self.assertEqual(self.client.get(self.url, {"scope": "portfolio", "portfolio": self.private.pk}, **self.headers).status_code, 404)

    def test_multiply_listed_files_are_deduplicated_and_filterable(self):
        secondary = WorkList.objects.create(space=self.space, name="Launch")
        TaskListMembership.objects.create(task=self.task, list=secondary)
        TaskListMembership.objects.create(task=self.task, list=self.public)
        HomeTaskAttachment.objects.create(task=self.task, name="plan.txt", content=b"x", size=1)
        rows = self.get(scope="portfolio", portfolio=secondary.pk)["files"]
        self.assertEqual(len(rows), 1)
        self.assertEqual({item["name"] for item in rows[0]["portfolios"]}, {"Launch", "Release"})
        self.assertEqual(len(self.get(scope="portfolio")["files"]), 1)
        self.assertEqual(len(self.get(q="Launch")["files"]), 1)

    def test_upload_validation_and_paging(self):
        response = self.client.post(self.url, {"portfolio": self.public.pk,
            "attachments": SimpleUploadedFile("report.txt", b"report")}, format="multipart", **self.headers)
        self.assertEqual(response.status_code, 201, response.data)
        saved = WorkspaceDocument.objects.get()
        self.assertEqual((saved.portfolio, saved.uploaded_by), (self.public, self.owner))
        response = self.client.post(self.url, {"attachments": SimpleUploadedFile("page.html", b"x")}, format="multipart", **self.headers)
        self.assertEqual(response.status_code, 400)
        WorkspaceDocument.objects.bulk_create([WorkspaceDocument(workspace=self.workspace, name=f"file-{i}.txt",
                                                                  content=b"x", size=1) for i in range(32)])
        self.assertEqual(len(self.get(scope="workspace")["files"]), 30)
        self.assertTrue(self.get(scope="workspace")["has_more"])
        self.assertEqual(len(self.get(scope="workspace", page=2)["files"]), 2)
        self.client.force_authenticate(self.reader)
        response = self.client.post(self.url, {"attachments": SimpleUploadedFile("report.txt", b"report")},
                                    format="multipart", **self.headers)
        self.assertEqual(response.status_code, 403)

    def test_feature_permission_applies_to_list_and_download(self):
        role = WorkspaceRole.objects.create(workspace=self.workspace, name="No Docs", permissions={"use_docs": False})
        self.reader_membership.custom_role = role
        self.reader_membership.save()
        self.client.force_authenticate(self.reader)
        self.assertEqual(self.client.get(self.url, **self.headers).status_code, 403)
        self.assertEqual(self.client.get(f"{self.url}workspace/1/download/", **self.headers).status_code, 403)
