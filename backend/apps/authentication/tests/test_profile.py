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
