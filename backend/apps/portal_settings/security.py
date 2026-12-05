from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from django.conf import settings


class PortalSettingsEncryptionError(Exception):
    pass


def _fernet():
    raw_keys = getattr(settings, "PORTAL_SETTINGS_ENCRYPTION_KEYS", "")
    keys = [item.strip() for item in raw_keys.split(",") if item.strip()]
    if not keys:
        raise PortalSettingsEncryptionError("PORTAL_SETTINGS_ENCRYPTION_KEYS is not configured.")
    try:
        return MultiFernet([Fernet(key.encode("ascii")) for key in keys])
    except (ValueError, UnicodeEncodeError) as exc:
        raise PortalSettingsEncryptionError("Portal settings encryption keys are invalid.") from exc


def encrypt_secret(value):
    if not value:
        return ""
    try:
        return _fernet().encrypt(value.encode("utf-8")).decode("ascii")
    except PortalSettingsEncryptionError:
        raise


def decrypt_secret(value):
    if not value:
        return ""
    try:
        return _fernet().decrypt(value.encode("ascii")).decode("utf-8")
    except PortalSettingsEncryptionError:
        raise
    except (InvalidToken, UnicodeEncodeError) as exc:
        raise PortalSettingsEncryptionError("A saved portal secret cannot be decrypted. Check the encryption key configuration.") from exc
