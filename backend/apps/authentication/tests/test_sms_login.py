from datetime import timedelta
from io import BytesIO
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qs

from django.core.cache import cache
from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APITestCase

from ..models import SmsCodeChallenge, User, VerifiedLoginPhone
from ..services.login_sms import DeliveryError, deliver_next, drain_outbox, send_code


CONFIG = dict(enabled=True, pepper="test-pepper-" * 4, key="fake-key", sender="TESTIN",
              route="2", template_id="123", success_field="status", success_value="success")
PHONE = "+919876543210"
PASSWORD = "Only-local-test-password!567"


@override_settings(LOGIN_SMS=CONFIG)
class SmsLoginTests(APITestCase):
    def setUp(self):
        cache.delete("throttle_login_127.0.0.1")
        self.user = User.objects.create_user(email="otp@example.test", full_name="OTP Tester", password=PASSWORD)
        self.send = patch("apps.authentication.services.login_sms.send_code").start()
        self.addCleanup(patch.stopall)

    def post(self, name, **body):
        return self.client.post(reverse("authentication:" + name), body, format="json")

    def enroll(self):
        self.client.force_authenticate(self.user)
        request = self.post("phone-request", phone="98765 43210", password=PASSWORD)
        self.assertEqual(request.status_code, 202, request.data)
        self.send.assert_not_called()
        self.assertTrue(deliver_next())
        result = self.post("phone-verify", challenge_id=request.data["challenge_id"], code=self.send.call_args.args[1])
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data["phone"], PHONE)
        self.client.force_authenticate(None)

    def start_login(self):
        request = self.post("otp-request", phone=PHONE)
        self.assertEqual(request.status_code, 202, request.data)
        return request.data["challenge_id"]

    def test_enrollment_status_reports_provider_result_only_to_owner(self):
        self.client.force_authenticate(self.user)
        requested = self.post("phone-request", phone=PHONE, password=PASSWORD)
        status_url = reverse("authentication:phone-status", kwargs={"challenge_id": requested.data["challenge_id"]})
        pending = self.client.get(status_url)
        self.assertEqual(pending.data, {"status": "pending"})
        self.assertEqual(pending.headers["Cache-Control"], "no-store")

        outsider = User.objects.create_user(email="other@example.test", password=PASSWORD)
        self.client.force_authenticate(outsider)
        self.assertEqual(self.client.get(status_url).status_code, 404)
        self.client.force_authenticate(None)
        self.assertIn(self.client.get(status_url).status_code, (401, 403))

        self.client.force_authenticate(self.user)
        self.send.side_effect = DeliveryError("gateway rejected code=003")
        self.assertTrue(deliver_next())
        self.assertEqual(self.client.get(status_url).data, {"status": "failed"})
        self.assertFalse(VerifiedLoginPhone.objects.filter(user=self.user).exists())

    def test_enrollment_status_distinguishes_provider_acceptance_from_verification(self):
        self.client.force_authenticate(self.user)
        requested = self.post("phone-request", phone=PHONE, password=PASSWORD)
        status_url = reverse("authentication:phone-status", kwargs={"challenge_id": requested.data["challenge_id"]})
        self.assertTrue(deliver_next())
        self.assertEqual(self.client.get(status_url).data, {"status": "accepted"})
        self.assertFalse(VerifiedLoginPhone.objects.filter(user=self.user).exists())

    def test_enrollment_then_login_and_password_still_works(self):
        self.enroll()
        challenge = self.start_login()
        self.assertTrue(deliver_next())
        code = self.send.call_args.args[1]
        right = self.post("otp-verify", challenge_id=challenge, code=code)
        self.assertEqual(right.status_code, 200, right.data)
        self.assertEqual(right.data["user"]["email"], self.user.email)
        self.assertTrue(right.data["refresh"])
        self.assertEqual(self.post("otp-verify", challenge_id=challenge, code=code).status_code, 400)
        self.assertEqual(self.post("login", email=self.user.email, password=PASSWORD).status_code, 200)

    def test_unknown_and_unverified_get_same_response_without_sending(self):
        self.user.phone_number = PHONE
        self.user.save(update_fields=["phone_number"])
        for number in (PHONE, "+919123456789"):
            response = self.post("otp-request", phone=number)
            self.assertEqual(response.status_code, 202)
            self.assertEqual(set(response.data), {"detail", "challenge_id", "resend_after"})
        self.assertFalse(deliver_next())
        self.send.assert_not_called()

    def test_blocked_user_and_invited_account_cannot_receive_code(self):
        VerifiedLoginPhone.objects.create(user=self.user, number=PHONE)
        for field in ("password_setup_required", "is_staff", "is_superuser"):
            setattr(self.user, field, True)
            self.user.save(update_fields=[field])
            self.start_login()
            self.assertFalse(deliver_next())
            setattr(self.user, field, False)
            self.user.save(update_fields=[field])
        self.send.assert_not_called()

    def test_resend_invalidates_old_code_and_lockout_survives_resend(self):
        VerifiedLoginPhone.objects.create(user=self.user, number=PHONE)
        first = self.start_login()
        self.assertTrue(deliver_next())
        initial = self.send.call_args.args[1]
        bad = "000000" if initial != "000000" else "111111"
        for _ in range(5):
            self.assertEqual(self.post("otp-verify", challenge_id=first, code=bad).status_code, 400)
        early = self.start_login()
        self.assertNotEqual(early, first)
        self.assertFalse(deliver_next())
        SmsCodeChallenge.objects.update(updated_at=timezone.now() - timedelta(seconds=61))
        second = self.start_login()
        self.assertTrue(deliver_next())
        self.assertEqual(self.post("otp-verify", challenge_id=first, code=initial).status_code, 400)
        self.assertEqual(self.post("otp-verify", challenge_id=second, code=self.send.call_args.args[1]).status_code, 400)

    def test_admin_requires_password_before_code_can_be_issued(self):
        self.user.role = User.Role.ADMIN
        self.user.save(update_fields=["role"])
        self.enroll()
        self.send.reset_mock()
        for password in (None, "not-the-current-password"):
            kwargs = {"password": password} if password is not None else {}
            response = self.post("otp-request", phone=PHONE, **kwargs)
            self.assertEqual(response.status_code, 202)
            self.assertFalse(deliver_next())
        valid = self.post("otp-request", phone=PHONE, password=PASSWORD)
        self.assertEqual(valid.status_code, 202)
        self.assertTrue(deliver_next())
        code = self.send.call_args.args[1]
        result = self.post("otp-verify", challenge_id=valid.data["challenge_id"], code=code)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data["user"]["role"], User.Role.ADMIN)

    def test_expiry_and_failed_delivery(self):
        VerifiedLoginPhone.objects.create(user=self.user, number=PHONE)
        first = self.start_login()
        SmsCodeChallenge.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        self.assertTrue(deliver_next())
        self.send.assert_not_called()
        self.assertEqual(self.post("otp-verify", challenge_id=first, code="123456").status_code, 400)
        SmsCodeChallenge.objects.update(updated_at=timezone.now() - timedelta(seconds=61))
        self.send.side_effect = DeliveryError()
        self.start_login()
        self.assertTrue(deliver_next())
        self.assertTrue(SmsCodeChallenge.objects.get().consumed)

    @patch("apps.authentication.services.login_sms.trigger_background_delivery")
    def test_request_schedules_background_delivery_on_commit(self, trigger):
        self.client.force_authenticate(self.user)
        with self.captureOnCommitCallbacks(execute=True):
            request = self.post("phone-request", phone="98765 43210", password=PASSWORD)
        self.assertEqual(request.status_code, 202, request.data)
        trigger.assert_called_once_with()
        drain_outbox()
        self.send.assert_called_once()
        result = self.post("phone-verify", challenge_id=request.data["challenge_id"], code=self.send.call_args.args[1])
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data["phone"], PHONE)


@override_settings(LOGIN_SMS=CONFIG)
class SmsGatewayContractTests(SimpleTestCase):
    @patch("apps.authentication.services.login_sms.build_opener")
    def test_posts_template_without_secrets_in_the_url(self, opener):
        gateway = opener.return_value.open.return_value.__enter__.return_value
        gateway.read.return_value = b'{"status":"success"}'
        send_code(PHONE, "012345")
        request = opener.return_value.open.call_args.args[0]
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(request.full_url, "https://login.yourbulksms.com/api/sendhttp.php")
        self.assertEqual(request.get_header("User-agent"), "Workboard/1.0")
        fields = parse_qs(request.data.decode())
        self.assertEqual(fields["DLT_TE_ID"], ["123"])
        self.assertEqual(fields["mobiles"], [PHONE[1:]])
        self.assertEqual(fields["authkey"], ["fake-key"])
        self.assertEqual(fields["route"], [CONFIG["route"]])
        self.assertEqual(fields["message"], [
            "Inforcrats | Secure Verification Code: 012345 to authenticate and login. "
            "This OTP is valid for 10 minutes. For your security, please do not share this code with anyone.",
        ])

    @patch("apps.authentication.services.login_sms.build_opener")
    def test_missing_positive_acknowledgment_is_not_treated_as_delivery(self, opener):
        opener.return_value.open.return_value.__enter__.return_value.read.return_value = b'{"status":"error"}'
        with self.assertRaises(DeliveryError):
            send_code(PHONE, "012345")

    @override_settings(LOGIN_SMS={**CONFIG, "success_field": "Code", "success_value": "001,000"})
    @patch("apps.authentication.services.login_sms.build_opener")
    def test_accepts_only_the_configured_gateway_codes(self, opener):
        gateway = opener.return_value.open.return_value.__enter__.return_value
        for code in ("001", "000"):
            gateway.read.return_value = ('{"Code":"' + code + '"}').encode()
            send_code(PHONE, "012345")
        for code in ("003", "009", "", "00", "001,000"):
            gateway.read.return_value = ('{"Code":"' + code + '"}').encode()
            with self.assertRaises(DeliveryError):
                send_code(PHONE, "012345")

    @patch("apps.authentication.services.login_sms.build_opener")
    def test_http_error_raises_delivery_error(self, opener):
        opener.return_value.open.side_effect = HTTPError(
            "https://login.yourbulksms.com/api/sendhttp.php", 403, "Forbidden", {}, BytesIO(b"secret-body")
        )
        with self.assertRaises(DeliveryError) as ctx:
            send_code(PHONE, "012345")
        self.assertIn("403", str(ctx.exception))
        self.assertNotIn("secret-body", str(ctx.exception))
