from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core import mail
from django.core.cache import cache
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from .models import AuditEvent, Team, WorkspaceInvitation, WorkspaceMembership, WorkspaceReportingManagerHistory, WorkspaceRole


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

    def staged(self, *, manager=None, role=None, email="new-staged@example.test", mobile="+91 98765 00004"):
        return self.client.post(f"{self.endpoint}/member-invitations/", {
            "email": email, "role": "MEMBER", "team_id": str(self.team.id),
            "profile": {"full_name": "Aditi New Hire", "mobile": mobile, "designation": "Engineer",
                        "manager_user_id": str(manager.id) if manager else None,
                        "custom_role_id": str(role.id) if role else None},
        }, format="json")

    def password_only(self, token):
        return self.join(token, password=self.profile["password"], password_confirm=self.profile["password_confirm"])

    def test_staged_profile_applies_once_and_keeps_parent_chain(self):
        User = get_user_model()
        lead = User.objects.create_user("lead@example.test", full_name="Lead")
        owner_membership = self.workspace.memberships.get(user=self.owner)
        lead_membership = WorkspaceMembership.objects.create(workspace=self.workspace, user=lead, manager=owner_membership)
        project_role = WorkspaceRole.objects.create(workspace=self.workspace, name="Engineer", permissions={"comment_tasks": True})
        response = self.staged(manager=lead, role=project_role)
        self.assertEqual(response.status_code, 201, response.data)
        self.assertNotIn("profile", response.data)
        self.assertEqual(self.team.members.count(), 0)
        self.assertFalse(User.objects.filter(email="new-staged@example.test").exists())
        token = self.token()
        self.assertNotIn("98765", mail.outbox[-1].body)
        self.assertTrue(self.join(token, preview=True).data["profile_staged"])
        result = self.password_only(token)
        self.assertEqual(result.status_code, 201, result.data)
        user = User.objects.get(email="new-staged@example.test")
        self.assertEqual(user.full_name, "Aditi New Hire")
        self.assertEqual(user.phone_number, "+91 98765 00004")
        new = self.team.members.get(user=user)
        self.assertEqual((new.job_title, new.phone_number, new.custom_role_id), ("Engineer", "+91 98765 00004", project_role.id))
        self.assertEqual((new.manager_id, new.manager.manager_id), (lead_membership.id, owner_membership.id))
        self.assertTrue(WorkspaceReportingManagerHistory.objects.filter(workspace=self.workspace, employee_membership=new, manager_membership=lead_membership).exists())
        self.assertEqual(self.password_only(token).status_code, 404)

    def test_staged_manager_is_rechecked_transactionally_on_join(self):
        User = get_user_model()
        outside = User.objects.create_user("outside@example.test", full_name="Outsider")
        self.assertEqual(self.staged(manager=outside).status_code, 400)
        self.assertFalse(hasattr(mail, "outbox") and mail.outbox)
        self.assertEqual(self.staged(mobile="(-------)").status_code, 400)
        lead = WorkspaceMembership.objects.create(workspace=self.workspace, user=outside)
        queued = self.staged(manager=outside)
        self.assertEqual(queued.status_code, 201, queued.data)
        lead.state = WorkspaceMembership.State.SUSPENDED
        lead.save(update_fields=["state"])
        accepted = self.password_only(self.token())
        self.assertEqual(accepted.status_code, 400, accepted.data)
        self.assertFalse(User.objects.filter(email="new-staged@example.test").exists())
        self.assertFalse(self.team.members.exists())
        self.assertIsNone(WorkspaceInvitation.objects.get(pk=queued.data["id"]).accepted_at)

    def test_existing_account_keeps_password_and_identity_with_workspace_profile(self):
        User = get_user_model()
        user = User.objects.create_user("staged-existing@example.test", "Existing-Pass-3492!", full_name="Actual Name", phone_number="+15550123456")
        created = self.staged(email=user.email, manager=self.owner)
        self.assertEqual(created.status_code, 201, created.data)
        token = self.token()
        self.client.force_authenticate(user)
        accepted = self.client.post("/api/v1/workspaces/accept-invitation/", {"token": token}, format="json")
        self.assertEqual(accepted.status_code, 200, accepted.data)
        user.refresh_from_db()
        self.assertEqual((user.full_name, user.phone_number), ("Actual Name", "+15550123456"))
        self.assertTrue(user.check_password("Existing-Pass-3492!"))
        member = self.team.members.get(user=user)
        self.assertEqual((member.job_title, member.phone_number, member.manager.user_id), ("Engineer", "+91 98765 00004", self.owner.id))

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

    @override_settings(LOGIN_SMS=dict(enabled=True, pepper="fake-pepper-" * 4, key="fake",
                                     sender="TESTIN", route="6", template_id="123",
                                     success_field="status", success_value="success"))
    def test_prefill_edit_verify_then_enable_sms_login(self):
        from apps.authentication.models import SmsCodeChallenge, VerifiedLoginPhone
        from apps.authentication.services.login_sms import deliver_next
        self.assertEqual(self.staged().status_code, 201)
        token = self.token()
        preview = self.join(token, preview=True)
        self.assertEqual(preview.headers["Cache-Control"], "no-store")
        self.assertEqual(preview.data["full_name"], "Aditi New Hire")
        self.assertEqual(preview.data["phone_number"], "+91 98765 00004")
        self.assertTrue(preview.data["sms_available"])
        edited = "98765 00007"
        request = self.join(token, phone_action="request", phone=edited)
        self.assertEqual(request.status_code, 202, request.data)
        challenge = request.data["challenge_id"]
        def verify(token_value, code):
            return self.join(token_value, phone_action="verify", challenge_id=challenge, code=code)
        self.assertEqual(self.join(token, phone_action="status", challenge_id=challenge).data["status"], "pending")
        self.assertEqual(verify(token, "000000").status_code, 400)
        changed = dict(phone_number=edited, phone_verification_id=challenge,
                       password=self.profile["password"], password_confirm=self.profile["password_confirm"])
        self.assertEqual(self.join(token, **changed).status_code, 400)
        with patch("apps.authentication.services.login_sms.send_code") as mocked:
            self.assertTrue(deliver_next())
            number, code = mocked.call_args.args
            self.assertEqual(number, "+919876500007")
            self.assertEqual(self.staged(email="other@example.test").status_code, 201)
            self.assertEqual(verify(self.token(), code).status_code, 400)
            self.assertEqual(verify(token, code).status_code, 200)
            self.assertEqual(verify(token, code).status_code, 400)
            self.assertFalse(VerifiedLoginPhone.objects.exists())
            self.assertEqual(self.join(token, **{**changed, "phone_number": "9876500008"}).status_code, 400)
            saved = self.join(token, **changed)
            self.assertEqual(saved.status_code, 201, saved.data)
            self.assertTrue(saved.data["phone_verified"])
            user = get_user_model().objects.get(email="new-staged@example.test")
            self.assertEqual(VerifiedLoginPhone.objects.get(user=user).number, number)
            self.assertEqual(user.phone_number, number)
            self.assertEqual(self.team.members.get(user=user).phone_number, number)
            self.assertEqual(self.join(token, **changed).status_code, 404)
            login = self.client.post("/api/v1/auth/otp/request/", {"phone": number}, format="json")
            self.assertEqual(login.status_code, 202, login.data)
            self.assertTrue(SmsCodeChallenge.objects.filter(public_id=login.data["challenge_id"], user=user).exists())
            self.assertTrue(deliver_next())
            authenticated = self.client.post("/api/v1/auth/otp/verify/", {
                "challenge_id": login.data["challenge_id"], "code": mocked.call_args.args[1],
            }, format="json")
            self.assertEqual(authenticated.status_code, 200, authenticated.data)

    def test_edit_without_otp_updates_contact_only(self):
        from apps.authentication.models import VerifiedLoginPhone
        self.assertEqual(self.staged().status_code, 201)
        token = self.token()
        phone = "9876500009"
        response = self.join(token, phone_number=phone, password=self.profile["password"],
                             password_confirm=self.profile["password_confirm"])
        self.assertEqual(response.status_code, 201, response.data)
        self.assertFalse(response.data["phone_verified"])
        self.assertFalse(VerifiedLoginPhone.objects.exists())
        self.assertEqual(self.team.members.get().phone_number, phone)
