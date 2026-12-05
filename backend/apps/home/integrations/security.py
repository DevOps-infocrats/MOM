import base64
import hashlib
import secrets

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from django.conf import settings
from rest_framework.exceptions import ValidationError


def fernet():
    raw_keys = getattr(settings, "CONNECTOR_TOKEN_ENCRYPTION_KEYS", "")
    if not raw_keys:
        raw_keys = getattr(settings, "CONNECTOR_TOKEN_ENCRYPTION_KEY", "") or getattr(settings, "MICROSOFT_TOKEN_ENCRYPTION_KEY", "")
    keys = [item.strip() for item in raw_keys.split(",") if item.strip()]
    if not keys:
        raise ValidationError("Connector token encryption is not configured.")
    try:
        return MultiFernet([Fernet(key.encode("ascii")) for key in keys])
    except (ValueError, UnicodeEncodeError):
        raise ValidationError("Connector token encryption keys are invalid.")


def encrypt(value):
    return fernet().encrypt(value.encode("utf-8")).decode("ascii")


def decrypt(value):
    try:
        return fernet().decrypt(value.encode("ascii")).decode("utf-8")
    except (InvalidToken, UnicodeEncodeError):
        raise ValidationError("A saved connector token cannot be decrypted. Reconnect the account.")


def new_pkce_pair():
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    return verifier, challenge


def hash_state(raw_state):
    return hashlib.sha256(raw_state.encode("utf-8")).hexdigest()
