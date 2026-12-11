"""Email-based workspace onboarding. Never return onboarding secrets to senders."""
import hashlib
import secrets
from datetime import timedelta
from urllib.parse import urlsplit

from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle

from apps.authentication.models import VerifiedLoginPhone
from apps.authentication.services import login_sms
from apps.portal_settings.services import email_configuration, send_portal_email
from .audit import record_audit
from .designation_catalog import designation_label
from .context import active_membership_for
from .portal_access import workspace_actor_for_user
from .invitation_phone import handle_invitation_phone, verified_invitation_phone
from .models import TeamMembership, Workspace, WorkspaceInvitation, WorkspaceMembership, WorkspaceRole
from .serializers import WorkspaceInvitationSerializer


class InvitationSetupThrottle(SimpleRateThrottle):
    rate = "20/minute"

    def get_cache_key(self, request, view):
        return f"workboard:invite-setup:{self.get_ident(request)}"


class InvitationSendThrottle(SimpleRateThrottle):
    rate = "30/hour"

    def get_cache_key(self, request, view):
        return f"workboard:invite-send:{request.user.pk}"


class StagedProfileSerializer(serializers.Serializer):
    full_name = serializers.CharField(max_length=180)
    mobile = serializers.RegexField(r"^\+?[0-9 ()-]{7,25}$", max_length=25)
    designation = serializers.CharField(max_length=120, required=False)
    designation_id = serializers.UUIDField(required=False, allow_null=True)
    manager_user_id = serializers.UUIDField(required=False, allow_null=True)
    custom_role_id = serializers.UUIDField(required=False, allow_null=True)

    def validate_mobile(self, value):
        if not 7 <= sum(ch.isdigit() for ch in value) <= 15:
            raise serializers.ValidationError("Enter a mobile number with 7 to 15 digits.")
        return value


def configured_profile(workspace, actor, profile, email, role):
    manager, access_role = None, None
    if profile.get("manager_user_id"):
        manager = workspace.memberships.filter(
            user_id=profile["manager_user_id"], state=WorkspaceMembership.State.ACTIVE, user__is_active=True,
        ).select_related("user").first()
        if not manager or manager.user.email.casefold() == email.casefold():
            raise ValidationError({"manager_user_id": "Choose a different active manager in this workspace."})
    if profile.get("custom_role_id"):
        if not actor or not actor.user.is_active or not actor.has_permission("manage_roles"):
            raise PermissionDenied("Only someone who can manage workspace roles can grant these privileges.")
        access_role = workspace.roles.filter(pk=profile["custom_role_id"]).first()
        if not access_role or role != WorkspaceMembership.Role.MEMBER:
            raise ValidationError({"custom_role_id": "Choose an available role for a workspace Member."})
        if access_role.preset == WorkspaceRole.Preset.DEVELOPER:
            if not settings.ENABLE_DEVELOPER_WORKSPACE_ROLE:
                raise ValidationError({"custom_role_id": "The Developer role is not available yet."})
            employee = get_user_model().objects.filter(email__iexact=email).first()
            if employee and (employee.is_staff or employee.is_superuser or employee.role == employee.Role.ADMIN):
                raise ValidationError({"custom_role_id": "The Developer preset cannot be assigned to a portal admin."})
    return manager, access_role


class InvitationProfileSerializer(serializers.Serializer):
    first_name = serializers.CharField(max_length=90, required=False)
    last_name = serializers.CharField(max_length=89, required=False)
    phone_number = serializers.RegexField(r"^\+?[0-9 ()-]{7,25}$", max_length=25, required=False)
    phone_verification_id = serializers.UUIDField(required=False, write_only=True)
    password = serializers.CharField(write_only=True, min_length=10, max_length=128, trim_whitespace=False)
    password_confirm = serializers.CharField(write_only=True, max_length=128, trim_whitespace=False)

    def validate_phone_number(self, value):
        if not 7 <= sum(ch.isdigit() for ch in value) <= 15:
            raise serializers.ValidationError("Enter a phone number with 7 to 15 digits, including country code if applicable.")
        return value

    def validate(self, attrs):
        if attrs["password"] != attrs["password_confirm"]:
            raise serializers.ValidationError({"password_confirm": "The passwords do not match."})
        return attrs


def token_hash(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def check_open_invitation(invitation):
    if not invitation or invitation.revoked_at or invitation.accepted_at or invitation.expires_at <= timezone.now():
        raise NotFound("This invitation is unavailable. Ask the workspace admin for a new invitation.")
    if invitation.team_name and not invitation.team_id:
        raise NotFound("The invited team is no longer available. Ask the workspace admin for a new invitation.")


def accept_membership(request, invitation, user, *, phone_override=None):
    if not user.is_active or user.password_setup_required:
        raise PermissionDenied("Complete your account setup before joining the workspace.")
    profile = invitation.profile
    manager, access_role = None, None
    if profile:
        actor = (workspace_actor_for_user(invitation.workspace, invitation.invited_by, portal=True)
                 if invitation.invited_by_id else None)
        if (not actor or not actor.user.is_active or not actor.has_permission("manage_members")
                or (invitation.team_id and not actor.has_permission("manage_teams"))
                or (invitation.role == WorkspaceMembership.Role.ADMIN and actor.role != WorkspaceMembership.Role.OWNER)):
            raise PermissionDenied("This invitation can no longer grant access. Ask for a new invitation.")
        manager, access_role = configured_profile(invitation.workspace, actor, profile, invitation.email, invitation.role)
    membership, created = WorkspaceMembership.objects.get_or_create(
        workspace=invitation.workspace,
        user=user,
        defaults={"role": invitation.role, "phone_number": phone_override if phone_override is not None else profile.get("mobile", user.phone_number),
                  "job_title": profile.get("designation", ""), "custom_role": access_role},
    )
    if profile and not created:
        raise ValidationError({"detail": "This person already joined the workspace. Update their details from the member profile."})
    if manager:
        # Use the same mixed person/agent cycle guard, locking, and reporting history as the editor.
        from .views import _set_workspace_reporting_manager
        _set_workspace_reporting_manager(invitation.workspace, "human", str(user.pk), "human", str(manager.user_id), changed_by=invitation.invited_by)
        membership.refresh_from_db()
    if membership.state != WorkspaceMembership.State.ACTIVE:
        raise PermissionDenied("Ask your workspace admin to restore your access.")
    if invitation.team_id:
        TeamMembership.objects.get_or_create(team=invitation.team, membership=membership)
    invitation.accepted_at = timezone.now()
    invitation.save(update_fields=("accepted_at",))
    record_audit(request, invitation.workspace, "workspace.invitation_accepted", "membership", membership.id,
                 {"email": user.email, "role": membership.role, "team_id": str(invitation.team_id or "")}, actor=user)
    return membership


def _mail_status(invitation, raw):
    url = f"{settings.FRONTEND_URL}/join#invite={raw}"
    address = urlsplit(settings.FRONTEND_URL)
    try:
        config = email_configuration()
        backend = settings.EMAIL_BACKEND
        if backend.endswith("PortalManagedEmailBackend"):
            backend = "smtp" if config["source"] == "PORTAL" and config["host"] else settings.PORTAL_EMAIL_FALLBACK_BACKEND
        preview = backend in (
            "django.core.mail.backends.console.EmailBackend",
            "django.core.mail.backends.locmem.EmailBackend",
            "django.core.mail.backends.filebased.EmailBackend",
        )
        is_loopback = address.hostname in {"localhost", "127.0.0.1", "::1"}
        local_testing = (
            settings.DEBUG and settings.ALLOW_LOCAL_INVITATION_EMAIL
            and is_loopback and address.scheme in {"http", "https"}
        )
        public_https = address.scheme == "https" and bool(address.hostname) and not is_loopback
        if not preview and not (public_https or local_testing):
            result = "URL_REQUIRED"
        elif backend.endswith(".dummy.EmailBackend"):
            result = "FAILED"
        else:
            target = f"\nTeam: {invitation.team_name}" if invitation.team_name else ""
            sent = send_portal_email(
                subject="Your Workboard invitation",
                message=f"You have been invited to {invitation.workspace.name}.{target}\n\n"
                        f"Open your private invitation: {url}\n\n"
                        "Sign in or create your account to accept. New members can review their details and verify their mobile number on the invitation page. "
                        "The link expires in seven days. "
                        "Only the invited email address can join. Do not forward this link.\n\n"
                        "If you were not expecting this invitation, you can ignore this email.",
                recipient_list=[invitation.email],
            )
            result = ("PREVIEW" if preview else "SENT") if sent else "FAILED"
    except Exception:
        # Keep the pending record retryable. Provider errors can contain secrets or personal data.
        result = "FAILED"
    WorkspaceInvitation.objects.filter(pk=invitation.pk, token_hash=token_hash(raw)).update(delivery_state=result)
    invitation.refresh_from_db()
    return WorkspaceInvitationSerializer(invitation).data


class InvitationOnboardingMixin:
    @action(detail=True, methods=("post",), url_path="member-invitations", throttle_classes=(InvitationSendThrottle,))
    def member_invitation(self, request, pk=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        if not actor.has_permission("manage_members"):
            raise PermissionDenied("You do not have permission to invite workspace members.")
        email = serializers.EmailField().run_validation(request.data.get("email", "")).strip().lower()
        role = request.data.get("role", "MEMBER")
        if role not in ("ADMIN", "MEMBER"):
            raise ValidationError({"role": "Choose Member or Admin."})
        if role == "ADMIN" and actor.role != "OWNER":
            raise PermissionDenied("Only the workspace owner can invite an admin.")
        team_id = serializers.UUIDField(allow_null=True).run_validation(request.data.get("team_id"))
        profile = {}
        if "profile" in request.data:
            form = StagedProfileSerializer(data=request.data["profile"])
            form.is_valid(raise_exception=True)
            profile = dict(form.validated_data)
            for key in ("manager_user_id", "custom_role_id"):
                if profile.get(key):
                    profile[key] = str(profile[key])
        if profile:
            designation_id = profile.pop("designation_id", None)
            if designation_id:
                profile["designation"] = designation_label(workspace, designation_id)
            if not profile.get("designation"):
                raise ValidationError({"designation": "Choose a designation."})
        with transaction.atomic():
            Workspace.objects.select_for_update().get(pk=workspace.pk)
            team = workspace.teams.filter(pk=team_id).first() if team_id else None
            if team_id and not team:
                raise ValidationError({"team_id": "Choose a team in this workspace."})
            if team and not actor.has_permission("manage_teams"):
                raise PermissionDenied("You do not have permission to invite people to a team.")
            if workspace.memberships.filter(user__email__iexact=email).exists():
                raise ValidationError({"email": "This person is already in the workspace. Add active members from the team roster or restore suspended access separately."})
            if get_user_model().objects.filter(email__iexact=email, is_active=False).exists():
                raise ValidationError({"email": "This account cannot accept invitations."})
            now = timezone.now()
            prior = workspace.invitations.filter(email__iexact=email, accepted_at__isnull=True, revoked_at__isnull=True)
            if prior.filter(expires_at__gt=now).exists():
                raise ValidationError({"email": "An invitation is already pending for this email. Use Resend or Revoke in People."})
            configured_profile(workspace, actor, profile, email, role)
            raw = secrets.token_urlsafe(32)
            invitation = WorkspaceInvitation.objects.create(
                workspace=workspace, email=email, role=role, team=team, team_name=team.name if team else "", profile=profile,
                onboarding=True, invited_by=request.user, token_hash=token_hash(raw),
                expires_at=now + timedelta(days=7), delivery_state="PENDING", last_delivery_attempt_at=now,
            )
            record_audit(request, workspace, "workspace.invitation_created", "invitation", invitation.id, {"role": role, "team_id": str(team_id or "")})
        return Response(_mail_status(invitation, raw), status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("post",), url_path=r"invitations/(?P<invitation_id>[^/.]+)/resend", throttle_classes=(InvitationSendThrottle,))
    def resend_member_invitation(self, request, pk=None, invitation_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        if not actor.has_permission("manage_members"):
            raise PermissionDenied("You do not have permission to manage invitations.")
        with transaction.atomic():
            invitation = workspace.invitations.select_for_update().filter(pk=invitation_id, onboarding=True).first()
            if not invitation or invitation.accepted_at or invitation.revoked_at:
                raise NotFound("This invitation cannot be resent.")
            if invitation.role == "ADMIN" and actor.role != "OWNER":
                raise PermissionDenied("Only the workspace owner can resend an admin invitation.")
            if invitation.team_name and (not invitation.team_id or not actor.has_permission("manage_teams")):
                raise PermissionDenied("You cannot resend an invitation for this team.")
            now = timezone.now()
            if invitation.last_delivery_attempt_at and invitation.last_delivery_attempt_at > now - timedelta(seconds=60):
                raise ValidationError({"detail": "Wait one minute before resending."})
            if workspace.invitations.filter(email=invitation.email, expires_at__gt=now, accepted_at__isnull=True, revoked_at__isnull=True).exclude(pk=invitation.pk).exists():
                raise ValidationError({"detail": "A newer invitation is already pending. Resend that invitation instead."})
            raw = secrets.token_urlsafe(32)
            invitation.token_hash = token_hash(raw)
            invitation.expires_at = now + timedelta(days=7)
            invitation.last_delivery_attempt_at = now
            invitation.delivery_state = "PENDING"
            invitation.save(update_fields=("token_hash", "expires_at", "last_delivery_attempt_at", "delivery_state"))
            record_audit(request, workspace, "workspace.invitation_resent", "invitation", invitation.id, {})
        return Response(_mail_status(invitation, raw))

    @action(detail=False, methods=("post",), url_path="join", permission_classes=(AllowAny,), authentication_classes=(), throttle_classes=(InvitationSetupThrottle,))
    def join_from_email(self, request):
        value = serializers.CharField(max_length=128).run_validation(request.data.get("token", ""))
        with transaction.atomic():
            invitation = WorkspaceInvitation.objects.select_for_update().filter(token_hash=token_hash(value), onboarding=True).first()
            check_open_invitation(invitation)
            User = get_user_model()
            existing = User.objects.filter(email__iexact=invitation.email).exists()
            if request.data.get("preview") is True:
                profile = invitation.profile if not existing else {}
                response = Response({"email": invitation.email, "workspace": invitation.workspace.name,
                                     "team": invitation.team_name, "sign_in_required": existing,
                                     "profile_staged": bool(invitation.profile),
                                     "full_name": profile.get("full_name", ""),
                                     "phone_number": profile.get("mobile", ""),
                                     "sms_available": not existing and login_sms.configured()})
                response["Cache-Control"] = "no-store"
                return response
            if existing:
                raise ValidationError({"detail": "Sign in with the invited email address to accept. Your existing password will not change."})
            phone_action = request.data.get("phone_action")
            if phone_action is not None:
                if phone_action not in ("request", "status", "verify"):
                    raise ValidationError({"detail": "Choose a valid verification action."})
                return handle_invitation_phone(request, invitation, phone_action)
            form = InvitationProfileSerializer(data=request.data)
            form.is_valid(raise_exception=True)
            details = form.validated_data
            if invitation.profile:
                full_name = invitation.profile["full_name"]
                first_name, _, last_name = full_name.partition(" ")
                first_name, last_name = first_name[:150], last_name[:150]
                phone_number = details.get("phone_number", invitation.profile["mobile"])
            else:
                absent = [key for key in ("first_name", "last_name", "phone_number") if not details.get(key)]
                if absent:
                    raise ValidationError({key: "This field is required." for key in absent})
                first_name, last_name, phone_number = details["first_name"], details["last_name"], details["phone_number"]
                full_name = f"{first_name} {last_name}"
            verified_phone = None
            if details.get("phone_verification_id"):
                verified_phone = verified_invitation_phone(invitation, details["phone_verification_id"], phone_number)
                phone_number = verified_phone
            candidate = User(email=invitation.email, full_name=full_name, first_name=first_name, last_name=last_name)
            try:
                validate_password(details["password"], user=candidate)
            except DjangoValidationError as exc:
                raise ValidationError({"password": list(exc.messages)}) from exc
            try:
                with transaction.atomic():
                    user = User.objects.create_user(email=invitation.email, password=details["password"], full_name=full_name,
                                                    first_name=first_name, last_name=last_name, phone_number=phone_number)
            except IntegrityError as exc:
                raise ValidationError({"detail": "This account now exists. Reopen the invite and sign in."}) from exc
            if verified_phone:
                try:
                    with transaction.atomic():
                        VerifiedLoginPhone.objects.create(user=user, number=verified_phone)
                except IntegrityError as exc:
                    raise ValidationError({"phone_verification_id": "This number cannot be used for SMS sign-in. Try another number or continue without SMS sign-in."}) from exc
            membership = accept_membership(request, invitation, user, phone_override=phone_number)
            return Response({"workspace_id": str(membership.workspace_id), "phone_verified": bool(verified_phone)},
                            status=status.HTTP_201_CREATED, headers={"Cache-Control": "no-store"})
