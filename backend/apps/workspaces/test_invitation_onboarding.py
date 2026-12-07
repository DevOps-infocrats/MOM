from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core import mail
from django.core.cache import cache
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from .models import AuditEvent, Team, WorkspaceInvitation


@override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend", FRONTEND_URL="https://portal.example.test")
class InvitationOnboardingTests(APITestCase):
    def setUp(self):
        cache.clear()
        User = get_user_model()
        self.owner = User.objects.create_user("owner@example.test", "Word-2121-secure", full_name="Owner")
        self.workspace = self.owner.owned_workspaces.get()
        self.team = Team.objects.create(workspace=self.workspace, name="Delivery")
        self.endpoint = f"/api/v1/workspaces/{self.workspace.id}"
        self.client.force_authenticate(self.owner)
        self.profile = dict(first_name="Nisha", last_name="Tester", phone_number="+91 98765 00000",
                            password="Example-Strong-Policy-4792!", password_confirm="Example-Strong-Policy-4792!")

    def send(self, email="nisha@example.test", team=None):
        return self.client.post(f"{self.endpoint}/member-invitations/",
                                {"email": email, "role": "MEMBER", "team_id": str(team.id) if team else None}, format="json")

    def join(self, token, **values):
        return self.client.post("/api/v1/workspaces/join/", {"token": token, **values}, format="json")

    def token(self):
        return mail.outbox[-1].body.partition("#invite=")[2].splitlines()[0]

    def test_email_link_creates_account_and_adds_team_only_on_acceptance(self):
        response = self.send(team=self.team)
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["delivery_state"], "PREVIEW")
        self.assertNotIn("token", response.data)
        self.assertEqual(mail.outbox[-1].to, ["nisha@example.test"])
        self.assertNotIn("temporary password", mail.outbox[-1].body)
        self.assertFalse(get_user_model().objects.filter(email="nisha@example.test").exists())
        self.assertFalse(self.team.members.exists())
        token = self.token()
        preview = self.join(token, preview=True)
        self.assertEqual(preview.data["team"], self.team.name)
        self.assertFalse(preview.data["sign_in_required"])
        self.assertIsNone(WorkspaceInvitation.objects.get(pk=response.data["id"]).accepted_at)
        self.assertEqual(self.join(token, **{**self.profile, "password_confirm": "not a match"}).status_code, 400)
        accepted = self.join(token, **self.profile)
        self.assertEqual(accepted.status_code, 201, accepted.data)
        user = get_user_model().objects.get(email="nisha@example.test")
        self.assertTrue(user.check_password(self.profile["password"]))
        self.assertTrue(self.team.members.filter(user=user, phone_number=self.profile["phone_number"]).exists())
        self.assertTrue(AuditEvent.objects.filter(workspace=self.workspace, action="workspace.invitation_accepted", actor=user).exists())
        self.assertEqual(self.join(token, **self.profile).status_code, 404)

    def test_existing_account_must_sign_in_and_recipient_must_match(self):
        User = get_user_model()
        user = User.objects.create_user("existing@example.test", "Existing-Password-391!", full_name="Existing")
        self.assertEqual(self.send(user.email, self.team).status_code, 201)
        token = self.token()
        self.assertTrue(self.join(token, preview=True).data["sign_in_required"])
        self.assertEqual(self.join(token, **self.profile).status_code, 400)
        self.assertEqual(self.client.post("/api/v1/workspaces/accept-invitation/", {"token": token}, format="json").status_code, 403)
        self.client.force_authenticate(user)
        response = self.client.post("/api/v1/workspaces/accept-invitation/", {"token": token}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertTrue(self.team.members.filter(user=user).exists())
        user.refresh_from_db()
        self.assertTrue(user.check_password("Existing-Password-391!"))

    def test_failure_resend_and_revoke_are_visible_and_rotate_the_link(self):
        with patch("apps.workspaces.invitation_onboarding.send_portal_email", side_effect=OSError("fake transport failure")):
            failure = self.send(email="failure@example.test")
        self.assertEqual(failure.status_code, 201, failure.data)
        self.assertEqual(failure.data["delivery_state"], "FAILED")
        self.assertFalse(get_user_model().objects.filter(email="failure@example.test").exists())
        self.assertEqual(self.send(email="failure@example.test").status_code, 400)
        created = self.send()
        first = self.token()
        invitation_id = created.data["id"]
        WorkspaceInvitation.objects.filter(pk=invitation_id).update(last_delivery_attempt_at=timezone.now()-timedelta(minutes=2))
        resent = self.client.post(f"{self.endpoint}/invitations/{invitation_id}/resend/")
        self.assertEqual(resent.status_code, 200, resent.data)
        self.assertEqual(resent.data["delivery_state"], "PREVIEW")
        self.assertEqual(self.join(first, preview=True).status_code, 404)
        new_token = self.token()
        self.assertEqual(self.join(new_token, preview=True).status_code, 200)
        revoked = self.client.post(f"{self.endpoint}/invitations/{invitation_id}/revoke/")
        self.assertEqual(revoked.status_code, 200, revoked.data)
        self.assertEqual(self.join(new_token, preview=True).status_code, 404)
        history = self.client.get(f"{self.endpoint}/invitations/?history=1")
        self.assertTrue(next(entry for entry in history.data if entry["id"] == invitation_id)["revoked_at"])

    def test_expired_and_deleted_team_links_do_not_create_access(self):
        response=self.send(team=self.team)
        token=self.token()
        WorkspaceInvitation.objects.filter(pk=response.data["id"]).update(expires_at=timezone.now()-timedelta(seconds=1))
        self.assertEqual(self.join(token, preview=True).status_code, 404)
        WorkspaceInvitation.objects.filter(pk=response.data["id"]).update(expires_at=timezone.now()+timedelta(days=7))
        self.team.delete()
        self.assertEqual(self.join(token, **self.profile).status_code, 404)
        self.assertFalse(get_user_model().objects.filter(email="nisha@example.test").exists())

    @override_settings(EMAIL_BACKEND="django.core.mail.backends.smtp.EmailBackend", FRONTEND_URL="http://127.0.0.1:5173")
    def test_live_mail_refuses_a_local_invite_link(self):
        with patch("apps.workspaces.invitation_onboarding.send_portal_email") as send:
            response=self.send()
        self.assertEqual(response.data["delivery_state"], "URL_REQUIRED")
        send.assert_not_called()


    @override_settings(DEBUG=True, ALLOW_LOCAL_INVITATION_EMAIL=True,
                       EMAIL_BACKEND="django.core.mail.backends.smtp.EmailBackend", FRONTEND_URL="http://localhost:5173")
    def test_explicit_local_debug_mode_submits_mail_without_weakening_production(self):
        with patch("apps.workspaces.invitation_onboarding.send_portal_email", return_value=1) as send:
            response = self.send(team=self.team)
            self.assertEqual(response.data["delivery_state"], "SENT")
            self.assertIn("http://localhost:5173/join#invite=", send.call_args.kwargs["message"])
            with override_settings(DEBUG=False):
                self.assertEqual(self.send(email="production@example.test").data["delivery_state"], "URL_REQUIRED")
            with override_settings(FRONTEND_URL="http://portal.example.test"):
                self.assertEqual(self.send(email="insecure@example.test").data["delivery_state"], "URL_REQUIRED")
            with override_settings(ALLOW_LOCAL_INVITATION_EMAIL=False):
                self.assertEqual(self.send(email="disabled@example.test").data["delivery_state"], "URL_REQUIRED")
            send.assert_called_once()

    def test_team_history_excludes_other_invites_and_shows_acceptance(self):
        response = self.send(team=self.team)
        token = self.token()
        self.send(email="workspace-only@example.test")
        self.assertEqual(self.join(token, **self.profile).status_code, 201)
        history = self.client.get(f"{self.endpoint}/invitations/", {"history": 1, "team_id": self.team.id})
        self.assertEqual([entry["id"] for entry in history.data], [response.data["id"]])
        self.assertIsNotNone(history.data[0]["accepted_at"])
        self.assertEqual(history.data[0]["delivery_state"], "PREVIEW")
        self.assertNotIn("token", history.data[0])
        bad_team = self.client.get(f"{self.endpoint}/invitations/", {"history": 1, "team_id": "invalid"})
        self.assertEqual(bad_team.status_code, 400)
