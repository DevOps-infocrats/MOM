import json

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APITestCase

from .models import HomeTask, HomeTaskAttachment


class TaskAttachmentTests(APITestCase):
    tasks = "/api/v1/home/tasks/"

    def setUp(self):
        users = get_user_model()
        self.owner = users.objects.create_user(email="task-attachment-owner@example.test", full_name="Owner")
        self.other = users.objects.create_user(email="task-attachment-other@example.test", full_name="Other")
        self.workspace = self.owner.owned_workspaces.get()
        self.headers = {"HTTP_X_WORKSPACE_ID": str(self.workspace.pk)}
        self.client.force_authenticate(self.owner)

    def create(self, url, title, *files):
        return self.client.post(url, {
            "task": json.dumps({"title": title, "priority": "HIGH", "checkpoint_titles": ["First step"]}),
            "attachments": files,
        }, format="multipart", **self.headers)

    def test_creates_task_with_files_and_downloads_only_from_the_right_task(self):
        response = self.create(self.tasks, "With files", SimpleUploadedFile("brief.pdf", b"%PDF-1.7"),
                               SimpleUploadedFile("notes.txt", b"Meeting notes"))
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["priority"], "HIGH")
        url = self.tasks + response.data["id"] + "/attachments/"
        listing = self.client.get(url, **self.headers)
        self.assertEqual(listing.status_code, 200, listing.data)
        self.assertEqual([file["name"] for file in listing.data], ["brief.pdf", "notes.txt"])
        route = str(listing.data[1]["id"]) + "/download/"
        download = self.client.get(url + route, **self.headers)
        self.assertEqual(download.status_code, 200)
        self.assertEqual(b"".join(download.streaming_content), b"Meeting notes")
        self.assertIn("attachment", download["Content-Disposition"])
        self.assertEqual(download["X-Content-Type-Options"], "nosniff")
        self.assertEqual(download["Cache-Control"], "private, no-store")
        another_task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Another task")
        self.assertEqual(self.client.get(f"{self.tasks}{another_task.pk}/attachments/{route}", **self.headers).status_code, 404)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(url, **self.headers).status_code, 403)
        self.assertEqual(self.client.get(url + route, **self.headers).status_code, 403)
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(url + route, **self.headers).status_code, 401)

    def test_subtask_stores_files_only_on_the_child(self):
        parent = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Parent")
        response = self.create(f"{self.tasks}{parent.pk}/subtasks/", "Child", SimpleUploadedFile("data.csv", b"x,y"))
        self.assertEqual(response.status_code, 201, response.data)
        attachment = HomeTaskAttachment.objects.get()
        self.assertEqual(str(attachment.task_id), response.data["id"])
        self.assertEqual(attachment.task.parent, parent)
        self.assertFalse(parent.attachments.exists())

    def test_invalid_files_do_not_create_a_task(self):
        response = self.create(self.tasks, "Rejected", SimpleUploadedFile("valid.txt", b"Valid"),
                               SimpleUploadedFile("run.html", b"Not an allowed type"))
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn("attachments", response.data)
        self.assertFalse(HomeTask.objects.filter(title="Rejected").exists())
        self.assertFalse(HomeTaskAttachment.objects.exists())

    def test_validates_file_count_and_missing_task_payload(self):
        response = self.create(self.tasks, "Too many", *[SimpleUploadedFile(f"notes{i}.txt", b"x") for i in range(6)])
        self.assertEqual(response.status_code, 400, response.data)
        missing = self.client.post(self.tasks, {"attachments": SimpleUploadedFile("notes.txt", b"x")},
                                   format="multipart", **self.headers)
        self.assertEqual(missing.status_code, 400, missing.data)
        self.assertIn("task", missing.data)

    def test_existing_json_creation_still_works(self):
        response = self.client.post(self.tasks, {"title": "No files"}, format="json", **self.headers)
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(self.client.get(self.tasks + response.data["id"] + "/attachments/", **self.headers).data, [])

    def test_existing_task_upload_uses_edit_permission_and_records_activity(self):
        from apps.workspaces.models import WorkspaceMembership
        task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Existing")
        route = f"{self.tasks}{task.pk}/attachments/"
        response = self.client.post(route, {"attachments": [SimpleUploadedFile("notes.txt", b"Notes")]},
                                    format="multipart", **self.headers)
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(task.attachments.get().uploaded_by, self.owner)
        activity = self.client.get(f"{self.tasks}{task.pk}/activity/", **self.headers)
        self.assertTrue(any(entry["label"] == "Files attached" and entry["details"] == "1 file" for entry in activity.data))
        docs = self.client.get("/api/v1/home/docs/", {"q": "notes.txt"}, **self.headers)
        self.assertEqual(docs.data["files"][0]["filename"], "notes.txt")
        member = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other, role="MEMBER",
                                                     permission_overrides={"edit_tasks": False})
        self.client.force_authenticate(member.user)
        # Workspace membership alone does not let an unassigned member read the task.
        self.assertEqual(self.client.get(route, **self.headers).status_code, 404)
        task.assignees.add(member.user)
        self.assertEqual(self.client.get(route, **self.headers).status_code, 200)
        denied = self.client.post(route, {"attachments": [SimpleUploadedFile("blocked.txt", b"x")]},
                                  format="multipart", **self.headers)
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(task.attachments.count(), 1)

    def test_records_real_task_date_change_not_unchanged_fields(self):
        task = HomeTask.objects.create(workspace=self.workspace, owner=self.owner, title="Existing", description="Unchanged")
        response = self.client.patch(f"{self.tasks}{task.pk}/", {
            "description": "Unchanged", "priority": "HIGH", "due_at": "2027-01-05T10:00:00Z",
        }, format="json", **self.headers)
        self.assertEqual(response.status_code, 200, response.data)
        rows = self.client.get(f"{self.tasks}{task.pk}/activity/", **self.headers).data
        self.assertTrue(any(row["label"] == "Due date changed" for row in rows))
        self.assertTrue(any(row["label"] == "Task updated" and row["details"] == "Priority" for row in rows))
