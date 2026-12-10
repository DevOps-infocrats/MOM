from base64 import urlsafe_b64encode
from datetime import timedelta
from unittest.mock import patch
import json

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.home.models import HomeInboxItem, HomeTask
from .models import TaskPushDelivery, TaskPushDevice
from .service import _send, dispatch_one, enqueue_task_push, valid_endpoint


class TaskPushTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user("push-device@example.test", full_name="First")
        self.other = get_user_model().objects.create_user("push-owner@example.test", full_name="Second")
        self.workspace = self.user.owned_workspaces.get()
        self.client = APIClient()
        self.url = "/api/v1/task-push/"
        key = ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
        encode = lambda value: urlsafe_b64encode(value).decode().rstrip("=")
        self.sub = {"endpoint": "https://fcm.googleapis.com/fcm/send/demo-device", "keys": {"p256dh": encode(key), "auth": encode(bytes(16))}}
        self.material = ("demo.pem", "mailto:admin@example.test", "pubkey")

    def enroll(self):
        self.client.force_authenticate(self.user)
        with patch("apps.task_push.views.key_material", return_value=self.material):
            self.assertEqual(self.client.get(self.url).json(), {"public_key": "pubkey"})
            return self.client.post(self.url, self.sub, format="json")

    def item(self):
        task = HomeTask.objects.create(workspace=self.workspace, owner=self.user, title="Private task name")
        return HomeInboxItem.objects.create(user=self.user, workspace=self.workspace, title="Private task name",
                                            task=task, kind=HomeInboxItem.Kind.TASK_CREATED)

    def test_allowlist(self):
        self.assertTrue(valid_endpoint(self.sub["endpoint"]))
        for url in ("http://fcm.googleapis.com/fcm/send/token", "https://fcm.googleapis.com:444/fcm/send/token",
                    "https://localhost/fcm/send/token", "https://fcm.googleapis.com.evil.test/fcm/send/token",
                    "https://account@fcm.googleapis.com/fcm/send/token", "https://updates.push.services.mozilla.com/fcm/send/fake"):
            self.assertFalse(valid_endpoint(url), url)

    def test_modern_browser_endpoints_can_register(self):
        endpoints = (
            "https://fcm.googleapis.com/wp/modern-chromium-device",
            "https://wns2-by3p.notify.windows.com/?token=example-channel",
        )
        for endpoint in endpoints:
            with self.subTest(endpoint=endpoint):
                self.sub["endpoint"] = endpoint
                self.assertTrue(valid_endpoint(endpoint))
                self.assertEqual(self.enroll().status_code, 200)
        self.assertFalse(valid_endpoint("https://fcm.googleapis.com/wp/"))
        self.assertFalse(valid_endpoint("https://wns2-by3p.notify.windows.com/"))
        self.assertFalse(valid_endpoint("https://wns2-by3p.notify.windows.com.evil.test/?token=example"))

    def test_owner_registration_and_deregistration(self):
        self.assertIn(self.client.get(self.url).status_code, (401, 403))
        result = self.enroll()
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(self.enroll().data["id"], result.data["id"])
        self.client.force_authenticate(self.other)
        with patch("apps.task_push.views.key_material", return_value=self.material):
            self.assertEqual(self.client.post(self.url, self.sub, format="json").status_code, 409)
        detail = f"{self.url}{result.data['id']}/"
        self.assertEqual(self.client.delete(detail).status_code, 404)
        self.client.force_authenticate(self.user)
        self.assertEqual(self.client.delete(detail).status_code, 204)

    def test_queue_is_recipient_only_deduped_and_retries(self):
        self.enroll()
        item = self.item()
        enqueue_task_push(item)
        enqueue_task_push(item)
        row = TaskPushDelivery.objects.get()
        self.assertEqual(row.device.user_id, self.user.pk)
        with patch("apps.task_push.service._send", return_value=429) as send:
            self.assertTrue(dispatch_one(self.material))
            send.assert_called_once()
        row.refresh_from_db()
        self.assertGreater(row.next_attempt_at, timezone.now())
        self.assertFalse(dispatch_one(self.material))
        TaskPushDelivery.objects.update(next_attempt_at=timezone.now())
        with patch("apps.task_push.service._send", return_value=410):
            self.assertTrue(dispatch_one(self.material))
        self.assertFalse(TaskPushDevice.objects.exists())
        self.assertFalse(TaskPushDelivery.objects.exists())

    def test_read_alert_and_removed_access_are_not_delivered(self):
        self.enroll()
        first = self.item()
        enqueue_task_push(first)
        first.is_read = True
        first.save(update_fields=("is_read",))
        second = self.item()
        enqueue_task_push(second)
        with patch("apps.task_push.service._send") as send:
            dispatch_one(self.material)
            self.workspace.memberships.filter(user=self.user).delete()
            dispatch_one(self.material)
            send.assert_not_called()
        self.assertFalse(TaskPushDelivery.objects.exists())

    def test_archived_task_does_not_notify(self):
        self.enroll()
        item = self.item()
        enqueue_task_push(item)
        HomeTask.objects.filter(pk=item.task_id).update(archived_at=timezone.now())
        with patch("apps.task_push.service._send") as send:
            self.assertTrue(dispatch_one(self.material))
            send.assert_not_called()

    def test_sender_does_not_disclose_title_or_follow_redirects(self):
        self.enroll()
        item = self.item()
        device = TaskPushDevice.objects.get()
        with patch("pywebpush.webpush") as send, patch("requests.Session.request") as request:
            send.return_value.status_code = 201
            self.assertEqual(_send(device, item, self.material), 201)
            arguments = send.call_args.kwargs
            body = json.loads(arguments["data"])
            self.assertEqual(set(body), {"id", "workspace", "device"})
            self.assertNotIn("Private task name", arguments["data"])
            arguments["requests_session"].post(device.endpoint, allow_redirects=True)
            self.assertFalse(request.call_args.kwargs["allow_redirects"])
            self.assertFalse(arguments["requests_session"].trust_env)
