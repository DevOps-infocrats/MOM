from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITestCase
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken
from rest_framework_simplejwt.tokens import RefreshToken

from ..models import SmsCodeChallenge, VerifiedLoginPhone
from ..services import login_sms


SMS = dict(enabled=True, pepper="a" * 40, key="test-key", sender="WORKDY", route="6",
           template_id="1234", reset_template_id="5678", reset_message="Workday password reset: {code}. Never share it.",
           success_field="status", success_value="1")


@override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend", LOGIN_SMS=SMS)
class PasswordRecoveryCodeTests(APITestCase):
    request_path = "/api/v1/auth/password-reset/code/"
    confirm_path = request_path + "confirm/"

    def setUp(self):
        self.user = get_user_model().objects.create_user("recover@example.test", "Old-Test-Pass-223!")
        self.number = "+919876543210"
        self.new = "New-Password-For-Recovery-442!"
        VerifiedLoginPhone.objects.create(user=self.user, number=self.number)

    def issue(self, channel="email", destination=None):
        with patch("apps.authentication.recovery_views.secrets.randbelow", return_value=321456):
            return self.client.post(self.request_path, {
                "channel": channel, "destination": destination or (self.user.email if channel=="email" else self.number),
            }, format="json")

    def finish(self, challenge, code="321456", **overrides):
        payload = {"challenge_id": challenge, "code": code, "password": self.new, "password_confirm": self.new}
        return self.client.post(self.confirm_path, {**payload, **overrides}, format="json")

    def test_email_otp_is_single_use_revokes_refresh_and_does_not_sign_in(self):
        refresh = RefreshToken.for_user(self.user)
        started = self.issue()
        self.assertEqual(started.status_code, 202, started.data)
        key = started.data["challenge_id"]
        self.assertNotIn("321456", str(started.data))
        self.assertEqual(self.finish(key).status_code, 400)
        with patch("apps.authentication.recovery_views.send_portal_email", return_value=1) as send:
            self.assertTrue(login_sms.deliver_next())
            self.assertIn("321456", send.call_args.kwargs["message"])
        self.assertEqual(self.finish(key, "123456").status_code, 400)
        self.assertEqual(self.finish(key, password_confirm="different").status_code, 400)
        complete = self.finish(key)
        self.assertEqual(complete.status_code, 200, complete.data)
        self.assertNotIn("access", complete.data)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password(self.new))
        self.assertTrue(BlacklistedToken.objects.filter(token__jti=refresh["jti"]).exists())
        self.assertEqual(self.finish(key).status_code, 400)

    def test_sms_uses_recovery_template_and_code_cannot_be_used_for_sign_in(self):
        started = self.issue("sms")
        self.assertEqual(started.status_code, 202)
        with patch("apps.authentication.services.login_sms.send_code") as send:
            login_sms.deliver_next()
            send.assert_called_once_with(self.number, "321456", recovery=True)
        key = started.data["challenge_id"]
        self.assertEqual(self.client.post("/api/v1/auth/otp/verify/", {"challenge_id":key,"code":"321456"},format="json").status_code, 400)
        self.assertEqual(self.finish(key).status_code, 200)

    def test_missing_number_and_admin_get_generic_sms_response_without_delivery(self):
        admin = get_user_model().objects.create_user("master@example.test", "Old-Test-Pass-223!",role="ADMIN")
        admin_phone = "+919876543219"
        VerifiedLoginPhone.objects.create(user=admin, number=admin_phone)
        for dest in ("+919876543212", admin_phone):
            started = self.issue("sms", dest)
            self.assertEqual(started.status_code, 202)
            self.assertEqual(self.finish(started.data["challenge_id"]).status_code, 400)
        self.assertFalse(SmsCodeChallenge.objects.exists())

    def test_expired_otp_does_not_reset_password(self):
        key = self.issue().data["challenge_id"]
        with patch("apps.authentication.recovery_views.send_portal_email", return_value=1):
            login_sms.deliver_next()
        SmsCodeChallenge.objects.filter(public_id=key).update(expires_at=timezone.now()-timedelta(seconds=1))
        self.assertEqual(self.finish(key).status_code, 400)

    def test_revoked_verified_number_invalidates_code_and_missing_template_is_unavailable(self):
        config = {**SMS, "reset_template_id": ""}
        with override_settings(LOGIN_SMS=config):
            self.assertEqual(self.issue("sms").status_code, 503)
        key = self.issue("sms").data["challenge_id"]
        with patch("apps.authentication.services.login_sms.send_code"):
            login_sms.deliver_next()
        VerifiedLoginPhone.objects.filter(user=self.user).delete()
        self.assertEqual(self.finish(key).status_code, 400)

    def test_email_code_cannot_be_resolved_with_login_code_and_guesses_are_capped(self):
        login = self.client.post("/api/v1/auth/otp/request/", {"phone":self.number},format="json")
        self.assertEqual(login.status_code, 202)
        self.assertEqual(self.finish(login.data["challenge_id"]).status_code, 400)
        key = self.issue().data["challenge_id"]
        with patch("apps.authentication.recovery_views.send_portal_email", return_value=1), patch("apps.authentication.services.login_sms.send_code"):
            login_sms.drain_outbox()
        for _ in range(5):
            self.assertEqual(self.finish(key, "111111").status_code, 400)
        self.assertEqual(self.finish(key).status_code, 400)
        self.user.refresh_from_db()
        self.assertFalse(self.user.check_password(self.new))
