import re

from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer

User = get_user_model()


class UserProfileSerializer(serializers.ModelSerializer):
    permissions = serializers.SerializerMethodField()
    verified_login_phone = serializers.CharField(source='verified_login_phone.number', read_only=True, default='', allow_null=True)

    class Meta:
        model = User
        fields = ("id", "email", "full_name", "first_name", "last_name", "phone_number", "verified_login_phone", "role", "avatar_url", "permissions", "created_at")
        read_only_fields = fields

    def get_permissions(self, user):
        base = ["profile:read", "auth:logout"]
        if user.role == User.Role.ADMIN or user.is_superuser:
            return base + ["admin:access", "users:manage"]
        return base


class UserProfileUpdateSerializer(serializers.Serializer):
    full_name = serializers.CharField(max_length=180, allow_blank=False, required=False)
    phone_number = serializers.CharField(max_length=32, allow_blank=True, required=False)

    def validate_phone_number(self, value):
        number = re.sub(r"[ ()-]", "", value)
        if number and not re.fullmatch(r"(?:[0-9]{10}|\+[1-9][0-9]{7,14})", number):
            raise serializers.ValidationError("Enter a 10-digit number or include a country code, such as +91.")
        if value and not number:
            raise serializers.ValidationError("Enter a valid phone number.")
        return number

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError("Enter a display name or phone number to update.")
        return attrs


class LoginSerializer(TokenObtainPairSerializer):
    def validate(self, attrs):
        data = super().validate(attrs)
        if self.user.password_setup_required:
            raise serializers.ValidationError({"detail": "This account needs setup. Use the invitation email to set your name and choose a password."})
        data["user"] = UserProfileSerializer(self.user).data
        return data


class RegisterSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True, trim_whitespace=False, style={"input_type": "password"})
    password_confirm = serializers.CharField(write_only=True, trim_whitespace=False, style={"input_type": "password"})

    class Meta:
        model = User
        fields = ("id", "email", "full_name", "password", "password_confirm")
        read_only_fields = ("id",)

    def validate_email(self, value):
        normalized = value.strip().lower()
        if User.objects.filter(email__iexact=normalized).exists():
            raise serializers.ValidationError("An account with this email already exists.")
        return normalized

    def validate(self, attrs):
        if attrs["password"] != attrs["password_confirm"]:
            raise serializers.ValidationError({"password_confirm": "The passwords do not match."})
        candidate = User(email=attrs.get("email", ""), full_name=attrs.get("full_name", ""))
        try:
            validate_password(attrs["password"], user=candidate)
        except DjangoValidationError as exc:
            raise serializers.ValidationError({"password": list(exc.messages)}) from exc
        return attrs

    def create(self, validated_data):
        password = validated_data.pop("password")
        validated_data.pop("password_confirm")
        return User.objects.create_user(password=password, role=User.Role.MEMBER, **validated_data)


class PasswordResetRequestSerializer(serializers.Serializer):
    email = serializers.EmailField()


class PasswordResetConfirmSerializer(serializers.Serializer):
    uid = serializers.CharField()
    token = serializers.CharField()
    password = serializers.CharField(write_only=True, trim_whitespace=False)
    password_confirm = serializers.CharField(write_only=True, trim_whitespace=False)

    def validate(self, attrs):
        if attrs["password"] != attrs["password_confirm"]:
            raise serializers.ValidationError({"password_confirm": "The passwords do not match."})
        return attrs


class AccountSetupSerializer(serializers.Serializer):
    email = serializers.EmailField()
    temporary_password = serializers.CharField(write_only=True, trim_whitespace=False, max_length=128)
    first_name = serializers.CharField(max_length=150)
    last_name = serializers.CharField(max_length=150)
    phone_number = serializers.CharField(max_length=32)
    password = serializers.CharField(write_only=True, trim_whitespace=False, max_length=128)
    password_confirm = serializers.CharField(write_only=True, trim_whitespace=False, max_length=128)

    def validate_email(self, value):
        return value.strip().lower()

    def validate_first_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Enter your first name.")
        return value

    def validate_last_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Enter your last name.")
        return value

    def validate_phone_number(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Enter your phone number.")
        return value

    def validate(self, attrs):
        if attrs["password"] != attrs["password_confirm"]:
            raise serializers.ValidationError({"password_confirm": "The passwords do not match."})
        if attrs["password"] == attrs["temporary_password"]:
            raise serializers.ValidationError({"password": "Choose a new password different from the temporary password."})
        return attrs
