import uuid

from django.contrib.auth.models import AbstractBaseUser, PermissionsMixin
from django.db import models
from django.utils import timezone

from .managers import UserManager


class User(AbstractBaseUser, PermissionsMixin):
    class Role(models.TextChoices):
        ADMIN = "ADMIN", "Admin"
        MEMBER = "MEMBER", "Member"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    email = models.EmailField(unique=True, db_index=True)
    full_name = models.CharField(max_length=180)
    first_name = models.CharField(max_length=150, blank=True)
    last_name = models.CharField(max_length=150, blank=True)
    phone_number = models.CharField(max_length=32, blank=True)
    role = models.CharField(max_length=16, choices=Role.choices, default=Role.MEMBER)
    avatar_url = models.URLField(max_length=500, blank=True)
    password_setup_required = models.BooleanField(default=False)
    password_setup_expires_at = models.DateTimeField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    is_staff = models.BooleanField(default=False)
    date_joined = models.DateTimeField(default=timezone.now, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    objects = UserManager()

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ["full_name"]

    class Meta:
        ordering = ["email"]
        indexes = [models.Index(fields=["is_active", "role"], name="auth_user_active_role_idx")]

    def __str__(self):
        return self.email

class VerifiedLoginPhone(models.Model):
    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="verified_login_phone")
    number = models.CharField(max_length=16, unique=True)
    verified_at = models.DateTimeField(default=timezone.now)


class SmsCodeChallenge(models.Model):
    key = models.CharField(max_length=64, primary_key=True)
    public_id = models.UUIDField(default=uuid.uuid4, unique=True)
    # Invite challenges exist before the invited user has an account.
    user = models.ForeignKey(User, on_delete=models.CASCADE, null=True)
    number = models.CharField(max_length=16)
    digest = models.CharField(max_length=64)
    updated_at = models.DateTimeField(default=timezone.now, db_index=True)
    expires_at = models.DateTimeField()
    consumed = models.BooleanField(default=False)
    delivery_payload = models.BinaryField(default=bytes, blank=True)
    delivery_pending = models.BooleanField(default=False, db_index=True)


class SmsRateBucket(models.Model):
    key = models.CharField(max_length=64, primary_key=True)
    started_at = models.DateTimeField(default=timezone.now, db_index=True)
    hits = models.PositiveIntegerField(default=0)
