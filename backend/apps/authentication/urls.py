from django.urls import path
from .views import (
    LoginView,
    AccountSetupView,
    LogoutView,
    MeView,
    PasswordResetConfirmView,
    PasswordResetRequestView,
    RegisterView,
    RefreshView,
)

from .otp_views import SmsLoginRequest, SmsLoginVerify, SmsPhoneRequest, SmsPhoneStatus, SmsPhoneVerify

from .recovery_views import RecoveryCodeConfirm, RecoveryCodeRequest

app_name = "authentication"

urlpatterns = [
    path("otp/request/", SmsLoginRequest.as_view(), name="otp-request"),
    path("otp/verify/", SmsLoginVerify.as_view(), name="otp-verify"),
    path("phone/request/", SmsPhoneRequest.as_view(), name="phone-request"),
    path("phone/status/<uuid:challenge_id>/", SmsPhoneStatus.as_view(), name="phone-status"),
    path("phone/verify/", SmsPhoneVerify.as_view(), name="phone-verify"),
    path("login/", LoginView.as_view(), name="login"),
    path("account-setup/", AccountSetupView.as_view(), name="account-setup"),
    path("register/", RegisterView.as_view(), name="register"),
    path("token/refresh/", RefreshView.as_view(), name="token-refresh"),
    path("logout/", LogoutView.as_view(), name="logout"),
    path("me/", MeView.as_view(), name="me"),
    path("password-reset/code/", RecoveryCodeRequest.as_view(), name="recovery-code-request"),
    path("password-reset/code/confirm/", RecoveryCodeConfirm.as_view(), name="recovery-code-confirm"),
    path("password-reset/", PasswordResetRequestView.as_view(), name="password-reset"),
    path("password-reset/confirm/", PasswordResetConfirmView.as_view(), name="password-reset-confirm"),
]
