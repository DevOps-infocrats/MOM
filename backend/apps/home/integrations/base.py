from abc import ABC, abstractmethod
from dataclasses import dataclass
from urllib.parse import urlencode

from django.conf import settings

from .http import request_json


@dataclass(frozen=True)
class TokenSet:
    access_token: str
    refresh_token: str
    expires_in: int = 3600
    token_type: str = "Bearer"
    scopes: tuple[str, ...] = ()


@dataclass(frozen=True)
class ExternalAccount:
    id: str
    email: str = ""
    display_name: str = ""


class OAuthProvider(ABC):
    """Synchronous provider contract suitable for Django's synchronous DRF views."""
    name: str
    auth_url: str
    token_url: str
    default_scopes: tuple[str, ...]
    uses_pkce = True
    supports_revoke = False

    @property
    @abstractmethod
    def client_id(self): ...

    @property
    @abstractmethod
    def client_secret(self): ...

    @property
    @abstractmethod
    def redirect_uri(self): ...

    def configured(self):
        if not (self.client_id and self.client_secret and self.redirect_uri):
            return False
        if not settings.DEBUG and not self.redirect_uri.startswith("https://"):
            return False
        return True

    def build_authorize_url(self, state, code_challenge, scopes=None):
        params = {
            "client_id": self.client_id,
            "response_type": "code",
            "redirect_uri": self.redirect_uri,
            "state": state,
            "scope": " ".join(scopes or self.default_scopes),
        }
        if self.uses_pkce:
            params.update({"code_challenge": code_challenge, "code_challenge_method": "S256"})
        params.update(self.authorize_extras())
        return f"{self.auth_url}?{urlencode(params)}"

    def authorize_extras(self):
        return {}

    def exchange_code(self, code, code_verifier, scopes=None):
        form = {"grant_type": "authorization_code", "code": code, "redirect_uri": self.redirect_uri}
        if self.basic_token_auth:
            # Zoom requires the OAuth client identifier in the body for its PKCE flow;
            # confidential web apps still authenticate with Basic client credentials.
            form["client_id"] = self.client_id
        if code_verifier:
            form["code_verifier"] = code_verifier
        form.update(self.token_form_extras())
        return self._token_request(form, scopes)

    def refresh(self, refresh_token, scopes=None):
        form = {"grant_type": "refresh_token", "refresh_token": refresh_token}
        if self.basic_token_auth:
            form["client_id"] = self.client_id
        form.update(self.token_form_extras())
        return self._token_request(form, scopes)

    def _token_request(self, form, scopes=None):
        if scopes:
            form["scope"] = " ".join(scopes)
        payload = request_json(
            self.name,
            self.token_url,
            method="POST",
            form=form,
            client_id=None if self.basic_token_auth else self.client_id,
            client_secret=None if self.basic_token_auth else self.client_secret,
            basic_auth=self.basic_token_auth,
        )
        access = payload.get("access_token")
        if not access:
            raise ValueError(f"{self.name} did not return an access token")
        return TokenSet(
            access_token=access,
            refresh_token=payload.get("refresh_token", ""),
            expires_in=max(1, int(payload.get("expires_in", 3600))),
            token_type=payload.get("token_type", "Bearer"),
            scopes=tuple((payload.get("scope") or "").split()) or tuple(scopes or self.default_scopes),
        )

    @property
    def basic_token_auth(self):
        return False

    def token_form_extras(self):
        return {}

    @abstractmethod
    def fetch_account_info(self, access_token) -> ExternalAccount: ...

    def revoke(self, token):
        return None
