import hmac
import secrets
from datetime import timedelta
from urllib.parse import parse_qs, urlsplit

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from ..models import IntegrationConnection, IntegrationOAuthState
from apps.workspaces.models import WorkspaceMembership
from .http import ProviderHTTPError
from .registry import providers
from .security import decrypt, encrypt, hash_state, new_pkce_pair


STATE_TTL = timedelta(minutes=10)
TOKEN_REFRESH_MARGIN = timedelta(minutes=2)


def start_oauth(provider_name, workspace, user, scopes=None):
    provider = providers.get(provider_name)
    if not provider.configured():
        raise ValidationError({provider_name: "Provider credentials, a valid redirect URI, and token encryption must be configured."})
    raw_state = secrets.token_urlsafe(48)
    verifier, challenge = new_pkce_pair()
    IntegrationOAuthState.objects.create(
        provider=provider.name,
        state_hash=hash_state(raw_state),
        workspace=workspace,
        user=user,
        code_verifier=verifier,
        expires_at=timezone.now() + STATE_TTL,
    )
    selected_scopes = tuple(scopes or provider.default_scopes)
    return provider.build_authorize_url(raw_state, challenge, selected_scopes), selected_scopes


def _oauth_state_cookie_name(provider_name, raw_state):
    provider_key = provider_name.replace("-", "_")
    return f"workboard_oauth_{provider_key}_{hash_state(raw_state)[:16]}"


def attach_oauth_state_cookie(response, provider_name, authorization_url):
    """Bind the OAuth callback to the browser that initiated the flow."""
    raw_state = parse_qs(urlsplit(authorization_url).query).get("state", [""])[0]
    if not raw_state:
        return response
    provider = providers.get(provider_name)
    callback_path = urlsplit(provider.redirect_uri).path or "/"
    response.set_cookie(
        _oauth_state_cookie_name(provider_name, raw_state),
        raw_state,
        max_age=int(STATE_TTL.total_seconds()),
        httponly=True,
        secure=not settings.DEBUG,
        samesite="Lax",
        path=callback_path,
    )
    return response


def oauth_state_cookie_matches(request, provider_name, raw_state):
    if not raw_state:
        return False
    cookie_state = request.COOKIES.get(_oauth_state_cookie_name(provider_name, raw_state), "")
    return bool(cookie_state) and hmac.compare_digest(cookie_state, raw_state)


def clear_oauth_state_cookie(response, provider_name, raw_state):
    if not raw_state:
        return response
    provider = providers.get(provider_name)
    response.delete_cookie(
        _oauth_state_cookie_name(provider_name, raw_state),
        path=urlsplit(provider.redirect_uri).path or "/",
        samesite="Lax",
    )
    return response


def consume_oauth_state(provider_name, raw_state):
    if not raw_state:
        return None
    with transaction.atomic():
        state = IntegrationOAuthState.objects.select_for_update().filter(
            provider=provider_name,
            state_hash=hash_state(raw_state),
        ).first()
        if not state or state.expires_at <= timezone.now():
            if state:
                state.delete()
            return None
        state.delete()
        return state


def save_connection(provider_name, state, tokens, account):
    if not state.user.is_active or not WorkspaceMembership.objects.filter(
        workspace=state.workspace,
        user=state.user,
        state=WorkspaceMembership.State.ACTIVE,
    ).exists():
        raise ValidationError({provider_name: "This account no longer has access to the selected workspace."})
    if not tokens.access_token or not tokens.refresh_token:
        raise ValueError(f"{provider_name} did not return the tokens required for a renewable connection")
    return IntegrationConnection.objects.update_or_create(
        workspace=state.workspace,
        user=state.user,
        provider=provider_name,
        defaults={
            "external_account_id": account.id,
            "external_account_email": account.email,
            "display_name": account.display_name,
            "scopes": list(tokens.scopes),
            "access_token_encrypted": encrypt(tokens.access_token),
            "refresh_token_encrypted": encrypt(tokens.refresh_token),
            "expires_at": timezone.now() + timedelta(seconds=tokens.expires_in),
            "token_type": tokens.token_type,
            "status": IntegrationConnection.Status.ACTIVE,
            "last_refreshed_at": timezone.now(),
            "last_error": "",
        },
    )


def valid_access_token(connection_id, *, workspace_id, user_id, provider_name):
    """Return a cached access token; lock through refresh to protect rotating tokens."""
    refresh_failure = ""
    access_token = ""
    with transaction.atomic():
        connection = IntegrationConnection.objects.select_for_update().filter(
            id=connection_id,
            workspace_id=workspace_id,
            user_id=user_id,
            provider=provider_name,
        ).first()
        if not connection or connection.status != IntegrationConnection.Status.ACTIVE:
            raise ValidationError({provider_name: "Reconnect this provider before continuing."})
        if connection.expires_at and connection.expires_at > timezone.now() + TOKEN_REFRESH_MARGIN and connection.access_token_encrypted:
            return decrypt(connection.access_token_encrypted)
        provider = providers.get(provider_name)
        try:
            token_set = provider.refresh(decrypt(connection.refresh_token_encrypted), connection.scopes)
        except ProviderHTTPError as error:
            if error.status_code in (400, 401):
                connection.status = IntegrationConnection.Status.EXPIRED
                connection.last_error = "token_refresh_failed"
                connection.save(update_fields=("status", "last_error", "updated_at"))
                refresh_failure = "expired"
            else:
                refresh_failure = "temporary"
        except (ValidationError, ValueError):
            connection.status = IntegrationConnection.Status.ERROR
            connection.last_error = "token_refresh_failed"
            connection.save(update_fields=("status", "last_error", "updated_at"))
            refresh_failure = "error"
        if not refresh_failure:
            access_token = token_set.access_token
            connection.access_token_encrypted = encrypt(access_token)
            if token_set.refresh_token:
                connection.refresh_token_encrypted = encrypt(token_set.refresh_token)
            connection.expires_at = timezone.now() + timedelta(seconds=token_set.expires_in)
            connection.token_type = token_set.token_type
            if token_set.scopes:
                connection.scopes = list(token_set.scopes)
            connection.last_refreshed_at = timezone.now()
            connection.last_error = ""
            connection.save(update_fields=("access_token_encrypted", "refresh_token_encrypted", "expires_at", "token_type", "scopes", "last_refreshed_at", "last_error", "updated_at"))
    if refresh_failure == "temporary":
        raise ValidationError({provider_name: "The provider is temporarily unavailable. Try again shortly."})
    if refresh_failure:
        raise ValidationError({provider_name: "The saved authorization expired. Reconnect this provider."})
    return access_token


def disconnect_connection(connection):
    provider = providers.get(connection.provider)
    if provider.supports_revoke:
        try:
            provider.revoke(decrypt(connection.refresh_token_encrypted))
        except Exception:
            # Local disconnect must still complete; tokens are never exposed in logs.
            pass
    connection.delete()
