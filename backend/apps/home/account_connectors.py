"""Account-only connector endpoints. No email or repository content is imported."""
from django.conf import settings
from django.shortcuts import redirect
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes, throttle_classes
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle

from apps.workspaces.context import active_membership_for, active_workspace_for
from .integrations.http import ProviderHTTPError
from .integrations.registry import providers
from .integrations.security import fernet
from .integrations.service import (
    attach_oauth_state_cookie, clear_oauth_state_cookie, consume_oauth_state,
    disconnect_connection, oauth_state_cookie_matches, save_connection, start_oauth,
    valid_access_token,
)
from .models import IntegrationConnection


def _provider(name):
    if name not in ("gmail", "github", "figma", "outlook-calendar", "outlook-mail"):
        raise NotFound()
    return providers.get(name)


def _configured(provider):
    try:
        return provider.configured() and bool(fernet())
    except ValidationError:
        return False


def _connection(request, provider):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    return workspace, IntegrationConnection.objects.filter(
        workspace=workspace, user=request.user, provider=provider.name,
    ).first()


@api_view(("GET",))
@permission_classes((IsAuthenticated,))
def account_status(request, provider_name):
    provider = _provider(provider_name)
    _, row = _connection(request, provider)
    connected = row is not None and row.status == IntegrationConnection.Status.ACTIVE
    return Response({
        "configured": _configured(provider), "redirect_uri": provider.redirect_uri,
        "connected": connected, "connected_at": row.connected_at if connected else None,
        "account": {"name": row.display_name, "email": row.external_account_email} if connected else None,
        "last_synced_at": None, "scopes": row.scopes if connected else [],
    })


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
@throttle_classes((ScopedRateThrottle,))
def account_connect(request, provider_name):
    provider = _provider(provider_name)
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    if not _configured(provider):
        raise ValidationError({provider.name: "Configure the application, callback and token encryption first."})
    url, _ = start_oauth(provider.name, workspace, request.user)
    return attach_oauth_state_cookie(Response({"authorization_url": url}), provider.name, url)


@api_view(("GET",))
@permission_classes((AllowAny,))
@throttle_classes((ScopedRateThrottle,))
def account_callback(request, provider_name):
    provider = _provider(provider_name)
    state = request.query_params.get("state", "")
    result = "expired"
    if state and not oauth_state_cookie_matches(request, provider.name, state):
        result = "state_error"
    elif state:
        ticket = consume_oauth_state(provider.name, state)
        if ticket:
            code = request.query_params.get("code")
            if request.query_params.get("error") or not code:
                result = "cancelled"
            else:
                try:
                    tokens = provider.exchange_code(code, ticket.code_verifier)
                    if not tokens.refresh_token:
                        raise ValueError("No renewable provider authorization was returned.")
                    account = provider.fetch_account_info(tokens.access_token)
                    if provider.name in ('gmail', 'outlook-calendar', 'outlook-mail'):
                        provider.verify_connection(tokens.access_token)
                    save_connection(provider.name, ticket, tokens, account)
                    result = "connected"
                except (ProviderHTTPError, ValidationError, KeyError, TypeError, ValueError):
                    result = "connection_error"
    response = redirect(f"{settings.FRONTEND_URL}/workspace/connectors?{provider.name}={result}")
    return clear_oauth_state_cookie(response, provider.name, state)


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
def account_disconnect(request, provider_name):
    provider = _provider(provider_name)
    _, row = _connection(request, provider)
    if row:
        disconnect_connection(row)
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
@throttle_classes((ScopedRateThrottle,))
def account_check(request, provider_name):
    provider = _provider(provider_name)
    workspace, row = _connection(request, provider)
    if not row:
        raise ValidationError({provider.name: "Connect your account first."})
    token = valid_access_token(row.id, workspace_id=workspace.id, user_id=request.user.id, provider_name=provider.name)
    try:
        provider.verify_connection(token)
    except ProviderHTTPError as exc:
        if exc.status_code in (401, 403):
            raise ValidationError({provider.name: "The provider rejected access. Reconnect and review its permissions."}) from None
        return Response({"detail": "The provider is temporarily unavailable."}, status=status.HTTP_502_BAD_GATEWAY)
    return Response({"verified": True})


account_connect.cls.throttle_scope = "oauth_connect"
account_callback.cls.throttle_scope = "oauth_callback"
account_check.cls.throttle_scope = "oauth_connect"
