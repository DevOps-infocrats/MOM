from .base import ExternalAccount, OAuthProvider, TokenSet
from .http import request_json
from apps.portal_settings.services import oauth_application_configuration


class MicrosoftProvider(OAuthProvider):
    name = "microsoft"
    default_scopes = ("openid", "profile", "email", "offline_access", "User.Read", "Calendars.ReadWrite")
    supports_revoke = False

    @property
    def client_id(self): return oauth_application_configuration(self.name)["client_id"]

    @property
    def client_secret(self): return oauth_application_configuration(self.name)["client_secret"]

    @property
    def redirect_uri(self): return oauth_application_configuration(self.name)["redirect_uri"]

    @property
    def tenant(self): return oauth_application_configuration(self.name)["tenant_id"] or "organizations"

    @property
    def auth_url(self): return f"https://login.microsoftonline.com/{self.tenant}/oauth2/v2.0/authorize"

    @property
    def token_url(self): return f"https://login.microsoftonline.com/{self.tenant}/oauth2/v2.0/token"

    def authorize_extras(self): return {"response_mode": "query", "prompt": "select_account"}

    def fetch_account_info(self, access_token):
        profile = request_json(self.name, "https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName", access_token=access_token)
        return ExternalAccount(str(profile["id"]), profile.get("mail") or profile.get("userPrincipalName", ""), profile.get("displayName", ""))


class ZoomProvider(OAuthProvider):
    name = "zoom"
    auth_url = "https://zoom.us/oauth/authorize"
    token_url = "https://zoom.us/oauth/token"
    default_scopes = ("user:read:user", "meeting:read:list_meetings")
    supports_revoke = True

    @property
    def client_id(self): return oauth_application_configuration(self.name)["client_id"]

    @property
    def client_secret(self): return oauth_application_configuration(self.name)["client_secret"]

    @property
    def redirect_uri(self): return oauth_application_configuration(self.name)["redirect_uri"]

    @property
    def basic_token_auth(self): return True

    def refresh(self, refresh_token, scopes=None):
        # Zoom refresh grants use the scope set from the original consent.
        return super().refresh(refresh_token, None)

    def fetch_account_info(self, access_token):
        profile = request_json(self.name, "https://api.zoom.us/v2/users/me", access_token=access_token)
        return ExternalAccount(str(profile["id"]), profile.get("email", ""), profile.get("display_name", ""))

    def revoke(self, token):
        from urllib.parse import urlencode
        request_json(self.name, "https://zoom.us/oauth/revoke?" + urlencode({"token": token}), method="POST", client_id=self.client_id, client_secret=self.client_secret, basic_auth=True)


class GoogleCalendarProvider(OAuthProvider):
    name = "google-calendar"
    auth_url = "https://accounts.google.com/o/oauth2/v2/auth"
    token_url = "https://oauth2.googleapis.com/token"
    default_scopes = (
        "openid",
        "email",
        "profile",
        "https://www.googleapis.com/auth/calendar.events.readonly",
    )
    supports_revoke = True

    @property
    def client_id(self): return oauth_application_configuration(self.name)["client_id"]

    @property
    def client_secret(self): return oauth_application_configuration(self.name)["client_secret"]

    @property
    def redirect_uri(self): return oauth_application_configuration(self.name)["redirect_uri"]

    def authorize_extras(self):
        return {"access_type": "offline", "include_granted_scopes": "true", "prompt": "consent"}

    def fetch_account_info(self, access_token):
        profile = request_json(
            self.name,
            "https://openidconnect.googleapis.com/v1/userinfo",
            access_token=access_token,
        )
        return ExternalAccount(str(profile["sub"]), profile.get("email", ""), profile.get("name", ""))

    def revoke(self, token):
        request_json(
            self.name,
            "https://oauth2.googleapis.com/revoke",
            method="POST",
            form={"token": token},
        )


class GmailProvider(GoogleCalendarProvider):
    name = "gmail"
    default_scopes = ("openid", "email", "profile", "https://www.googleapis.com/auth/gmail.metadata")

    def authorize_extras(self):
        return {"access_type": "offline", "include_granted_scopes": "false", "prompt": "consent"}

    def verify_connection(self, access_token):
        # Request only account identity. Do not read messages, headers, or labels.
        request_json(self.name, "https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress", access_token=access_token)


class GitHubProvider(OAuthProvider):
    name = "github"
    auth_url = "https://github.com/login/oauth/authorize"
    token_url = "https://github.com/login/oauth/access_token"
    default_scopes = ("offline_access",)

    @property
    def client_id(self): return oauth_application_configuration(self.name)["client_id"]

    @property
    def client_secret(self): return oauth_application_configuration(self.name)["client_secret"]

    @property
    def redirect_uri(self): return oauth_application_configuration(self.name)["redirect_uri"]

    def fetch_account_info(self, access_token):
        profile = request_json(self.name, "https://api.github.com/user", access_token=access_token)
        return ExternalAccount(str(profile["id"]), profile.get("email") or "", profile.get("name") or profile["login"])

    def verify_connection(self, access_token):
        self.fetch_account_info(access_token)


class OutlookProvider(MicrosoftProvider):
    """Independent read-only delegated connection for one Outlook product."""
    def __init__(self, name, permission, verification_url):
        self.name = name
        self.default_scopes = ("openid", "profile", "offline_access", "User.Read", permission)
        self.verification_url = verification_url

    @property
    def tenant(self):
        return oauth_application_configuration(self.name)["tenant_id"] or "common"

    def verify_connection(self, access_token):
        # Check that the permitted resource exists without retrieving its contents.
        request_json(self.name, self.verification_url, access_token=access_token)


class FigmaProvider(OAuthProvider):
    name = "figma"
    auth_url = "https://www.figma.com/oauth"
    token_url = "https://api.figma.com/v1/oauth/token"
    default_scopes = ("current_user:read",)

    @property
    def client_id(self): return oauth_application_configuration(self.name)["client_id"]

    @property
    def client_secret(self): return oauth_application_configuration(self.name)["client_secret"]

    @property
    def redirect_uri(self): return oauth_application_configuration(self.name)["redirect_uri"]

    def _token_request(self, form, scopes=None):
        values = dict(form)
        url = self.token_url
        if values.get("grant_type") == "refresh_token":
            url = "https://api.figma.com/v1/oauth/refresh"
            values = {"refresh_token": values["refresh_token"]}
        payload = request_json(
            self.name, url, method="POST", form=values,
            client_id=self.client_id, client_secret=self.client_secret, basic_auth=True,
        )
        return TokenSet(
            payload["access_token"], payload.get("refresh_token", ""),
            max(1, int(payload["expires_in"])), payload.get("token_type", "Bearer"),
            tuple(scopes or self.default_scopes),
        )

    def fetch_account_info(self, access_token):
        profile = request_json(self.name, "https://api.figma.com/v1/me", access_token=access_token)
        return ExternalAccount(str(profile["id"]), profile.get("email") or "", profile.get("handle") or "")

    def verify_connection(self, access_token):
        self.fetch_account_info(access_token)
