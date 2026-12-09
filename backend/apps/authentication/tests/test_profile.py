from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase


class ProfileTests(APITestCase):
    def setUp(self):
        users = get_user_model()
        self.user = users.objects.create_user(email="member@example.test", password="Password-123456!", full_name="Member")
        self.other = users.objects.create_user(email="other@example.test", password="Password-123456!", full_name="Other")

    def test_profile_requires_sign_in(self):
        self.assertEqual(self.client.patch("/api/v1/auth/me/", {"full_name": "Changed"}).status_code, 401)

    def test_display_name_update_leaves_identity_and_permissions_untouched(self):
        self.client.force_authenticate(self.user)
        response = self.client.patch("/api/v1/auth/me/", {
            "full_name": "  New Name  ", "id": str(self.other.pk), "email": self.other.email,
            "role": "ADMIN", "is_superuser": True,
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["full_name"], "New Name")
        self.assertEqual(response.data["email"], self.user.email)
        self.assertNotIn("admin:access", response.data["permissions"])
        self.other.refresh_from_db()
        self.assertEqual(self.other.full_name, "Other")
        self.user.refresh_from_db()
        self.assertEqual(self.user.full_name, "New Name")
        self.assertFalse(self.user.is_superuser)

    def test_rejects_blank_and_oversized_display_names(self):
        self.client.force_authenticate(self.user)
        for name in ("   ", "a" * 181):
            self.assertEqual(self.client.patch("/api/v1/auth/me/", {"full_name": name}).status_code, 400)
        self.user.refresh_from_db()
        self.assertEqual(self.user.full_name, "Member")

    def test_contact_edit_cannot_change_verified_sms_identity(self):
        from apps.authentication.models import VerifiedLoginPhone
        VerifiedLoginPhone.objects.create(user=self.user, number="+919876543210")
        self.client.force_authenticate(self.user)
        response = self.client.patch("/api/v1/auth/me/", {
            "phone_number": "+91 99999-01234", "verified_login_phone": "+919123456789",
            "id": str(self.other.pk), "role": "ADMIN",
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["phone_number"], "+919999901234")
        self.assertEqual(response.data["verified_login_phone"], "+919876543210")
        self.assertEqual(response.data["role"], "MEMBER")
        self.other.refresh_from_db()
        self.assertEqual(self.other.phone_number, "")

    def test_rejects_bad_phone_and_can_clear_contact_number(self):
        self.client.force_authenticate(self.user)
        self.user.phone_number = "9876543210"
        self.user.save(update_fields=["phone_number"])
        self.assertEqual(self.client.patch("/api/v1/auth/me/", {"phone_number": "123-invalid"}).status_code, 400)
        self.assertEqual(self.client.patch("/api/v1/auth/me/", {"phone_number": ""}).status_code, 200)
        self.user.refresh_from_db()
        self.assertEqual(self.user.phone_number, "")
