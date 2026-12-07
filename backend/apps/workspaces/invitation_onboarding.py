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

from apps.portal_settings.services import email_configuration, send_portal_email
from .audit import record_audit
from .models import TeamMembership, Workspace, WorkspaceInvitation, WorkspaceMembership
from .serializers import WorkspaceInvitationSerializer


class InvitationSetupThrottle(SimpleRateThrottle):
    rate = "20/minute"

    def get_cache_key(self, request, view):
        return f"workboard:invite-setup:{self.get_ident(request)}"


class InvitationSendThrottle(SimpleRateThrottle):
    rate = "30/hour"

    def get_cache_key(self, request, view):
        return f"workboard:invite-send:{request.user.pk}"


class InvitationProfileSerializer(serializers.Serializer):
    first_name = serializers.CharField(max_length=90)
    last_name = serializers.CharField(max_length=89)
    phone_number = serializers.RegexField(r"^\+?[0-9 ()-]{7,25}$", max_length=25)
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


def accept_membership(request, invitation, user):
    if not user.is_active or user.password_setup_required:
        raise PermissionDenied("Complete your account setup before joining the workspace.")
    membership, _ = WorkspaceMembership.objects.get_or_create(
        workspace=invitation.workspace,
        user=user,
        defaults={"role": invitation.role, "phone_number": user.phone_number},
    )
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
                        "Sign in or create your account to accept. The link expires in seven days. "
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
        actor = workspace.memberships.get(user=request.user, state=WorkspaceMembership.State.ACTIVE)
        if not actor.has_permission("manage_members"):
            raise PermissionDenied("You do not have permission to invite workspace members.")
        email = serializers.EmailField().run_validation(request.data.get("email", "")).strip().lower()
        role = request.data.get("role", "MEMBER")
        if role not in ("ADMIN", "MEMBER"):
            raise ValidationError({"role": "Choose Member or Admin."})
        if role == "ADMIN" and actor.role != "OWNER":
            raise PermissionDenied("Only the workspace owner can invite an admin.")
        team_id = serializers.UUIDField(allow_null=True).run_validation(request.data.get("team_id"))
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
            raw = secrets.token_urlsafe(32)
            invitation = WorkspaceInvitation.objects.create(
                workspace=workspace, email=email, role=role, team=team, team_name=team.name if team else "",
                onboarding=True, invited_by=request.user, token_hash=token_hash(raw),
                expires_at=now + timedelta(days=7), delivery_state="PENDING", last_delivery_attempt_at=now,
            )
            record_audit(request, workspace, "workspace.invitation_created", "invitation", invitation.id, {"role": role, "team_id": str(team_id or "")})
        return Response(_mail_status(invitation, raw), status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("post",), url_path=r"invitations/(?P<invitation_id>[^/.]+)/resend", throttle_classes=(InvitationSendThrottle,))
    def resend_member_invitation(self, request, pk=None, invitation_id=None):
        workspace = self.get_object()
        actor = workspace.memberships.get(user=request.user, state=WorkspaceMembership.State.ACTIVE)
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
                response = Response({"email": invitation.email, "workspace": invitation.workspace.name,
                                     "team": invitation.team_name, "sign_in_required": existing})
                response["Cache-Control"] = "no-store"
                return response
            if existing:
                raise ValidationError({"detail": "Sign in with the invited email address to accept. Your existing password will not change."})
            form = InvitationProfileSerializer(data=request.data)
            form.is_valid(raise_exception=True)
            details = form.validated_data
            full_name = f"{details['first_name']} {details['last_name']}"
            candidate = User(email=invitation.email, full_name=full_name, first_name=details["first_name"], last_name=details["last_name"])
            try:
                validate_password(details["password"], user=candidate)
            except DjangoValidationError as exc:
                raise ValidationError({"password": list(exc.messages)}) from exc
            try:
                with transaction.atomic():
                    user = User.objects.create_user(email=invitation.email, password=details["password"], full_name=full_name,
                                                    first_name=details["first_name"], last_name=details["last_name"], phone_number=details["phone_number"])
            except IntegrityError as exc:
                raise ValidationError({"detail": "This account now exists. Reopen the invite and sign in."}) from exc
            membership = accept_membership(request, invitation, user)
            return Response({"workspace_id": str(membership.workspace_id)}, status=status.HTTP_201_CREATED)
