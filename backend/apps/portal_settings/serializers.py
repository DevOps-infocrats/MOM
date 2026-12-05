from rest_framework import serializers
from django.core.validators import validate_email
from email.utils import parseaddr


class EmailConfigurationInputSerializer(serializers.Serializer):
    host = serializers.CharField(max_length=255, trim_whitespace=True)
    port = serializers.IntegerField(min_value=1, max_value=65535)
    username = serializers.CharField(max_length=255, allow_blank=True, required=False, default="")
    password = serializers.CharField(max_length=2048, allow_blank=True, required=False, write_only=True, trim_whitespace=False)
    use_tls = serializers.BooleanField(default=True)
    use_ssl = serializers.BooleanField(default=False)
    from_email = serializers.CharField(max_length=255, trim_whitespace=True)

    def validate(self, attrs):
        if attrs["use_tls"] and attrs["use_ssl"]:
            raise serializers.ValidationError({"use_ssl": "Choose either TLS or SSL, not both."})
        if not attrs["host"].strip():
            raise serializers.ValidationError({"host": "Enter the SMTP server host."})
        return attrs

    def validate_from_email(self, value):
        address = parseaddr(value)[1]
        try:
            validate_email(address)
        except Exception as exc:
            raise serializers.ValidationError("Enter a valid sender email address, optionally with a display name.") from exc
        return value


class OAuthConfigurationInputSerializer(serializers.Serializer):
    client_id = serializers.CharField(max_length=255, allow_blank=True, required=False, default="")
    client_secret = serializers.CharField(max_length=2048, allow_blank=True, required=False, write_only=True, trim_whitespace=False)
    tenant_id = serializers.CharField(max_length=255, allow_blank=True, required=False, default="")
