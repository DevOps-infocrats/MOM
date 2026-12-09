from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

from django.contrib.auth import get_user_model
from django.core import mail
from django.core.cache import cache
from django.test import override_settings
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from ..models import VerifiedLoginPhone

User = get_user_model()
GOOD_PASSWORD = "Violet-Maple-Cloud-924!"


class AuthenticationApiTests(APITestCase):
    def setUp(self):
        cache.delete_many([f"throttle_{scope}_127.0.0.1" for scope in (
            "login", "password_reset", "password_reset_confirm", "register", "token_refresh",
        )])
        self.user = User.objects.create_user(
            email="member@example.test", full_name="Avery Member", password=GOOD_PASSWORD
        )
        self.login_url = reverse("authentication:login")

    def test_login_returns_tokens_and_profile(self):
        response = self.client.post(
            self.login_url, {"email": self.user.email, "password": GOOD_PASSWORD}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("access", response.data)
        self.assertIn("refresh", response.data)
        self.assertEqual(response.data["user"]["email"], self.user.email)
        self.assertEqual(response.data["user"]["role"], "MEMBER")
        self.assertNotIn("password", response.data["user"])

    def test_invalid_credentials_are_rejected(self):
        response = self.client.post(
            self.login_url, {"email": self.user.email, "password": "wrong-password"}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_login_email_is_case_insensitive(self):
        response = self.client.post(
            self.login_url, {"email": "MEMBER@EXAMPLE.TEST", "password": GOOD_PASSWORD}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_password_login_accepts_verified_mobile_and_email_identifiers(self):
        VerifiedLoginPhone.objects.create(user=self.user, number="+919876543210")
        for identifier in ("98765 43210", "+91 98765-43210", "MEMBER@EXAMPLE.TEST"):
            with self.subTest(identifier=identifier):
                response = self.client.post(self.login_url, {
                    "identifier": identifier, "password": GOOD_PASSWORD,
                }, format="json")
                self.assertEqual(response.status_code, 200, response.data)
                self.assertEqual(response.data["user"]["email"], self.user.email)
                self.assertIn("access", response.data)

    def test_password_login_rejects_unverified_numbers_and_bad_passwords_the_same_way(self):
        self.user.phone_number = "9123456789"
        self.user.save(update_fields=["phone_number"])
        VerifiedLoginPhone.objects.create(user=self.user, number="+919876543210")
        responses = []
        for identifier, password in (("9123456789", GOOD_PASSWORD), ("9876543210", "wrong-password")):
            response = self.client.post(self.login_url, {
                "identifier": identifier, "password": password,
            }, format="json")
            self.assertEqual(response.status_code, 401)
            self.assertNotIn("access", response.data)
            responses.append(response.data)
        self.assertEqual(responses[0], responses[1])

    def test_password_login_rejects_inactive_phone_account(self):
        VerifiedLoginPhone.objects.create(user=self.user, number="+919876543210")
        self.user.is_active = False
        self.user.save(update_fields=["is_active"])
        response = self.client.post(self.login_url, {
            "identifier": "9876543210", "password": GOOD_PASSWORD,
        }, format="json")
        self.assertEqual(response.status_code, 401)
        self.assertNotIn("access", response.data)

    def test_me_requires_authentication_and_returns_profile(self):
        self.assertEqual(self.client.get(reverse("authentication:me")).status_code, status.HTTP_401_UNAUTHORIZED)
        self.client.force_authenticate(self.user)
        response = self.client.get(reverse("authentication:me"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["id"], str(self.user.id))
        self.assertIn("profile:read", response.data["permissions"])

    def test_register_creates_normalized_member_with_password_hash(self):
        response = self.client.post(
            reverse("authentication:register"),
            {
                "email": "  New.User@Example.Test ",
                "full_name": "New User",
                "password": GOOD_PASSWORD,
                "password_confirm": GOOD_PASSWORD,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        created = User.objects.get(email="new.user@example.test")
        self.assertTrue(created.check_password(GOOD_PASSWORD))
        self.assertEqual(created.role, User.Role.MEMBER)
        self.assertFalse(created.is_staff)
        self.assertNotIn("password", response.data)

    def test_register_rejects_mismatched_and_weak_passwords(self):
        base = {"email": "new@example.test", "full_name": "New Person"}
        mismatch = self.client.post(
            reverse("authentication:register"),
            {**base, "password": GOOD_PASSWORD, "password_confirm": "Different-Password-922!"},
            format="json",
        )
        self.assertEqual(mismatch.status_code, status.HTTP_400_BAD_REQUEST)
        weak = self.client.post(
            reverse("authentication:register"),
            {**base, "password": "short", "password_confirm": "short"},
            format="json",
        )
        self.assertEqual(weak.status_code, status.HTTP_400_BAD_REQUEST)

    def test_refresh_rotates_refresh_token_and_logout_blacklists_it(self):
        login = self.client.post(
            self.login_url, {"email": self.user.email, "password": GOOD_PASSWORD}, format="json"
        )
        old_refresh = login.data["refresh"]
        refreshed = self.client.post(reverse("authentication:token-refresh"), {"refresh": old_refresh}, format="json")
        self.assertEqual(refreshed.status_code, status.HTTP_200_OK)
        self.assertNotEqual(refreshed.data["refresh"], old_refresh)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {refreshed.data['access']}")
        logout = self.client.post(
            reverse("authentication:logout"), {"refresh": refreshed.data["refresh"]}, format="json"
        )
        self.assertEqual(logout.status_code, status.HTTP_204_NO_CONTENT)
        self.client.credentials()
        replay = self.client.post(
            reverse("authentication:token-refresh"), {"refresh": refreshed.data["refresh"]}, format="json"
        )
        self.assertEqual(replay.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_logout_rejects_non_string_refresh_token_without_server_error(self):
        self.client.force_authenticate(self.user)
        response = self.client.post(reverse("authentication:logout"), {"refresh": ["bad"]}, format="json")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    @override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend")
    def test_password_reset_request_is_generic_and_confirm_changes_password(self):
        login = self.client.post(
            self.login_url, {"email": self.user.email, "password": GOOD_PASSWORD}, format="json"
        )
        old_refresh = login.data["refresh"]
        response = self.client.post(
            reverse("authentication:password-reset"), {"email": self.user.email}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("If an active account matches", response.data["detail"])
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, [self.user.email])
        self.assertEqual(mail.outbox[0].subject, "Reset your Workday password")
        link = next(part for part in mail.outbox[0].body.split() if "reset-password/confirm?" in part)
        query = parse_qs(urlparse(link).query)
        confirm = self.client.post(
            reverse("authentication:password-reset-confirm"),
            {
                "uid": query["uid"][0],
                "token": query["token"][0],
                "password": "Indigo-River-Window-831!",
                "password_confirm": "Indigo-River-Window-831!",
            },
            format="json",
        )
        self.assertEqual(confirm.status_code, status.HTTP_200_OK, confirm.data)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password("Indigo-River-Window-831!"))
        revoked = self.client.post(reverse("authentication:token-refresh"), {"refresh": old_refresh}, format="json")
        self.assertEqual(revoked.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_unknown_password_reset_email_does_not_disclose_account_existence(self):
        response = self.client.post(
            reverse("authentication:password-reset"), {"email": "unknown@example.test"}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(mail.outbox), 0)

    @patch("apps.authentication.services.password_reset.send_portal_email", side_effect=OSError("SMTP unavailable"))
    def test_password_reset_mail_failure_keeps_the_same_public_response(self, _send):
        url = reverse("authentication:password-reset")
        with self.assertLogs("apps.authentication.services.password_reset", level="WARNING") as captured:
            known = self.client.post(url, {"email": self.user.email}, format="json")
        unknown = self.client.post(url, {"email": "unknown@example.test"}, format="json")
        self.assertEqual(known.status_code, 200)
        self.assertEqual(known.data, unknown.data)
        self.assertNotIn(self.user.email, " ".join(captured.output))

    @override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend")
    def test_password_reset_rejects_password_similar_to_email(self):
        self.client.post(reverse("authentication:password-reset"), {"email": self.user.email}, format="json")
        link = next(part for part in mail.outbox[0].body.split() if "reset-password/confirm?" in part)
        query = parse_qs(urlparse(link).query)
        response = self.client.post(
            reverse("authentication:password-reset-confirm"),
            {"uid": query["uid"][0], "token": query["token"][0], "password": "member@example.test", "password_confirm": "member@example.test"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("password", response.data)

    def test_inactive_user_cannot_log_in(self):
        self.user.is_active = False
        self.user.save(update_fields=["is_active"])
        response = self.client.post(
            self.login_url, {"email": self.user.email, "password": GOOD_PASSWORD}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
