from django.contrib.auth import get_user_model
from django.contrib.auth.backends import ModelBackend


class EmailBackend(ModelBackend):
    """Authenticate by normalized, case-insensitive email address."""

    def authenticate(self, request, username=None, password=None, **kwargs):
        email = kwargs.get("email", username)
        if not email or password is None:
            return None
        user = get_user_model()._default_manager.filter(email__iexact=email.strip()).first()
        if user and user.check_password(password) and self.user_can_authenticate(user):
            return user
        return None
