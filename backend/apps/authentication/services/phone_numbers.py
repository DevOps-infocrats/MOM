"""Canonical form for Indian mobile numbers used as sign-in identifiers."""
import re


def normalize_login_phone(value):
    if not re.fullmatch(r"[+0-9 ()-]{10,24}", value):
        return None
    digits = re.sub(r"[ ()-]", "", value)
    if re.fullmatch(r"[6-9][0-9]{9}", digits):
        digits = "+91" + digits
    elif re.fullmatch(r"91[6-9][0-9]{9}", digits):
        digits = "+" + digits
    return digits if re.fullmatch(r"\+91[6-9][0-9]{9}", digits) else None
