from django.urls import path

from .views import email_settings, email_test, oauth_settings

urlpatterns = [
    path("email/", email_settings, name="portal-email-settings"),
    path("email/test/", email_test, name="portal-email-test"),
    path("oauth/<str:provider>/", oauth_settings, name="portal-oauth-settings"),
]
