from datetime import timedelta

from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.contrib.auth.tokens import PasswordResetTokenGenerator
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.utils import timezone
from django.utils.encoding import force_str
from django.utils.http import urlsafe_base64_decode
from rest_framework import generics, permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView

from .serializers import (
    AccountSetupSerializer,
    LoginSerializer,
    PasswordResetConfirmSerializer,
    PasswordResetRequestSerializer,
    RegisterSerializer,
    UserProfileUpdateSerializer,
    UserProfileSerializer,
)
from .services.member_setup import generate_temporary_password, send_member_setup_email
from .services.password_reset import request_password_reset_email, token_generator
from .throttles import (
    LoginThrottle,
    PasswordResetConfirmThrottle,
    PasswordResetThrottle,
    RegisterThrottle,
    TokenRefreshThrottle,
)

User = get_user_model()


class LoginView(TokenObtainPairView):
    permission_classes = (permissions.AllowAny,)
    throttle_classes = (LoginThrottle,)
    serializer_class = LoginSerializer


class RegisterView(generics.CreateAPIView):
    permission_classes = (permissions.AllowAny,)
    throttle_classes = (RegisterThrottle,)
    serializer_class = RegisterSerializer


class MeView(generics.RetrieveAPIView):
    serializer_class = UserProfileSerializer
    permission_classes = (permissions.IsAuthenticated,)

    def get_object(self):
        return self.request.user

    def patch(self, request):
        changes = UserProfileUpdateSerializer(data=request.data)
        changes.is_valid(raise_exception=True)
        user = self.get_object()
        for field, value in changes.validated_data.items():
            setattr(user, field, value)
        user.save(update_fields=(*changes.validated_data, "updated_at"))
        return Response(self.get_serializer(user).data)


class LogoutView(APIView):
    def post(self, request):
        raw_refresh = request.data.get("refresh")
        if not isinstance(raw_refresh, str) or not raw_refresh:
            return Response({"refresh": ["This field is required."]}, status=status.HTTP_400_BAD_REQUEST)
        try:
            RefreshToken(raw_refresh).blacklist()
        except (TokenError, TypeError, ValueError):
            return Response({"refresh": ["This refresh token is invalid or expired."]}, status=status.HTTP_400_BAD_REQUEST)
        return Response(status=status.HTTP_204_NO_CONTENT)


class PasswordResetRequestView(APIView):
    permission_classes = (permissions.AllowAny,)
    throttle_classes = (PasswordResetThrottle,)

    def post(self, request):
        serializer = PasswordResetRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        email = serializer.validated_data["email"].strip().lower()
        user = User.objects.filter(email__iexact=email, is_active=True).first()
        if user:
            if user.password_setup_required:
                temporary_password = generate_temporary_password()
                user.set_password(temporary_password)
                user.password_setup_expires_at = timezone.now() + timedelta(hours=24)
                user.save(update_fields=("password", "password_setup_expires_at", "updated_at"))
                send_member_setup_email(user, temporary_password)
            else:
                request_password_reset_email(user)
        return Response(
            {"detail": "If an active account matches that email, password reset instructions have been sent."},
            status=status.HTTP_200_OK,
        )


class PasswordResetConfirmView(APIView):
    permission_classes = (permissions.AllowAny,)
    throttle_classes = (PasswordResetConfirmThrottle,)

    @transaction.atomic
    def post(self, request):
        serializer = PasswordResetConfirmSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            user_id = force_str(urlsafe_base64_decode(serializer.validated_data["uid"]))
            user = User.objects.select_for_update().get(pk=user_id, is_active=True)
        except (TypeError, ValueError, OverflowError, User.DoesNotExist):
            return Response({"detail": "This password reset link is invalid or expired."}, status=status.HTTP_400_BAD_REQUEST)
        if not token_generator.check_token(user, serializer.validated_data["token"]):
            return Response({"detail": "This password reset link is invalid or expired."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            validate_password(serializer.validated_data["password"], user=user)
        except DjangoValidationError as exc:
            return Response({"password": list(exc.messages)}, status=status.HTTP_400_BAD_REQUEST)
        user.set_password(serializer.validated_data["password"])
        user.save(update_fields=["password", "updated_at"])
        for outstanding in OutstandingToken.objects.filter(user=user):
            BlacklistedToken.objects.get_or_create(token=outstanding)
        return Response({"detail": "Your password has been reset. You can now sign in."}, status=status.HTTP_200_OK)


class AccountSetupView(APIView):
    permission_classes = (permissions.AllowAny,)
    throttle_classes = (PasswordResetConfirmThrottle,)

    def post(self, request):
        serializer = AccountSetupSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        details = serializer.validated_data
        invalid_setup = Response(
            {"detail": "The temporary password is invalid or expired. Ask your workspace administrator to resend the setup email."},
            status=status.HTTP_400_BAD_REQUEST,
        )
        with transaction.atomic():
            user = User.objects.select_for_update().filter(
                email__iexact=details["email"], is_active=True, password_setup_required=True,
            ).first()
            if (
                not user
                or not user.password_setup_expires_at
                or user.password_setup_expires_at <= timezone.now()
                or not user.check_password(details["temporary_password"])
            ):
                return invalid_setup
            try:
                validate_password(details["password"], user=user)
            except DjangoValidationError as exc:
                return Response({"password": list(exc.messages)}, status=status.HTTP_400_BAD_REQUEST)

            user.first_name = details["first_name"]
            user.last_name = details["last_name"]
            user.phone_number = details.get("phone_number", "")
            user.full_name = f"{user.first_name} {user.last_name}".strip()
            user.set_password(details["password"])
            user.password_setup_required = False
            user.password_setup_expires_at = None
            user.save(update_fields=(
                "first_name", "last_name", "phone_number", "full_name", "password",
                "password_setup_required", "password_setup_expires_at", "updated_at",
            ))
            if user.phone_number:
                from apps.workspaces.models import WorkspaceMembership
                WorkspaceMembership.objects.filter(user=user).update(phone_number=user.phone_number)
            for outstanding in OutstandingToken.objects.filter(user=user):
                BlacklistedToken.objects.get_or_create(token=outstanding)
        return Response({"detail": "Your account is ready. Sign in with your email and new password."}, status=status.HTTP_200_OK)


class RefreshView(TokenRefreshView):
    permission_classes = (permissions.AllowAny,)
    throttle_classes = (TokenRefreshThrottle,)
