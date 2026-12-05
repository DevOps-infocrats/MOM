import urllib.error
import urllib.parse
import urllib.request
from datetime import timedelta, timezone as utc_timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.conf import settings
from django.db import transaction
from django.shortcuts import redirect
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes, throttle_classes
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle

from apps.workspaces.context import active_membership_for, active_workspace_for
from .integrations.http import ProviderHTTPError, request_json
from .integrations.registry import providers
from .integrations.service import attach_oauth_state_cookie, clear_oauth_state_cookie, consume_oauth_state, disconnect_connection, oauth_state_cookie_matches, save_connection, start_oauth, valid_access_token
from .integrations.security import fernet
from .models import HomeMeeting, IntegrationConnection, ZoomConnection
from .serializers import MeetingSerializer


ZOOM_AUTH = "https://zoom.us/oauth/authorize"
ZOOM_TOKEN = "https://zoom.us/oauth/token"
ZOOM_API = "https://api.zoom.us/v2"
ZOOM_SCOPES = "user:read:user meeting:read:list_meetings"


class ZoomProviderError(APIException):
    status_code = status.HTTP_502_BAD_GATEWAY
    default_detail = "Zoom could not complete that request."
    default_code = "zoom_provider_error"


def _configured():
    try:
        return providers.get("zoom").configured() and bool(fernet())
    except (ValidationError, KeyError):
        return False


def _token(payload):
    """Compatibility wrapper for callers that need a Zoom token exchange."""
    try:
        return request_json(
            "Zoom",
            ZOOM_TOKEN,
            method="POST",
            form=dict(payload),
            client_id=settings.ZOOM_CLIENT_ID,
            client_secret=settings.ZOOM_CLIENT_SECRET,
            basic_auth=True,
        )
    except ProviderHTTPError:
        raise ZoomProviderError({"provider": "Zoom", "message": "Zoom sign-in failed. Check the Marketplace app credentials, redirect URL, and granted scopes."}) from None


def _request(connection, path):
    access_token = valid_access_token(
        connection.id,
        workspace_id=connection.workspace_id,
        user_id=connection.user_id,
        provider_name="zoom",
    )
    try:
        return request_json("Zoom", ZOOM_API + path, access_token=access_token, timeout=30)
    except ProviderHTTPError as error:
        message = "Zoom denied meeting access. Reconnect and approve meeting read access." if error.status_code in (401, 403) else "Zoom could not load your meetings."
        raise ZoomProviderError({"provider": "Zoom", "status": error.status_code, "message": message}) from None


def _connection(request):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    connection = IntegrationConnection.objects.filter(workspace=workspace, user=request.user, provider="zoom", status=IntegrationConnection.Status.ACTIVE).first()
    if not connection:
        raise ValidationError({"zoom": "Connect a Zoom account first."})
    return connection


@api_view(("GET",))
@permission_classes((IsAuthenticated,))
def zoom_status(request):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    connection = IntegrationConnection.objects.filter(workspace=workspace, user=request.user, provider="zoom", status=IntegrationConnection.Status.ACTIVE).first()
    last_sync = HomeMeeting.objects.filter(workspace=workspace, owner=request.user, zoom_meeting_id__isnull=False).order_by("-zoom_last_synced_at").values_list("zoom_last_synced_at", flat=True).first()
    return Response({
        "configured": _configured(),
        "redirect_uri": providers.get("zoom").redirect_uri,
        "connected": bool(connection),
        "account": {"name": connection.display_name, "email": connection.external_account_email} if connection else None,
        "connected_at": connection.connected_at if connection else None,
        "last_synced_at": last_sync,
        "scopes": connection.scopes if connection else [],
    })


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
@throttle_classes((ScopedRateThrottle,))
def zoom_connect(request):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    try:
        authorization_url, _ = start_oauth("zoom", workspace, request.user)
    except ValidationError:
        raise ValidationError({"zoom": "Set Zoom app credentials, a valid redirect URI, and connector token encryption on the server first."}) from None
    response = Response({"authorization_url": authorization_url})
    return attach_oauth_state_cookie(response, "zoom", authorization_url)


@api_view(("GET",))
@permission_classes((AllowAny,))
@throttle_classes((ScopedRateThrottle,))
def zoom_callback(request):
    raw_state = request.query_params.get("state", "")
    result = "expired"
    oauth_state = None
    if raw_state and not oauth_state_cookie_matches(request, "zoom", raw_state):
        result = "state_error"
    elif raw_state:
        oauth_state = consume_oauth_state("zoom", raw_state)
    if oauth_state:
        if request.query_params.get("error"):
            result = "cancelled"
        else:
            code = request.query_params.get("code")
            if code:
                try:
                    provider = providers.get("zoom")
                    tokens = provider.exchange_code(code, oauth_state.code_verifier)
                    account = provider.fetch_account_info(tokens.access_token)
                    save_connection("zoom", oauth_state, tokens, account)
                    result = "connected"
                except (ProviderHTTPError, ValidationError, KeyError, ValueError):
                    result = "connection_error"
            else:
                result = "cancelled"
    response = redirect(settings.FRONTEND_URL + f"/workspace/connectors?zoom={result}")
    return clear_oauth_state_cookie(response, "zoom", raw_state)


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
def zoom_disconnect(request):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    connection = IntegrationConnection.objects.filter(workspace=workspace, user=request.user, provider="zoom").first()
    if connection:
        disconnect_connection(connection)
    ZoomConnection.objects.filter(workspace=workspace, user=request.user).delete()
    return Response(status=status.HTTP_204_NO_CONTENT)


def _meeting_datetime(value, zone_name):
    parsed = parse_datetime(value or "")
    if parsed is None:
        return None
    if timezone.is_naive(parsed):
        try:
            parsed = parsed.replace(tzinfo=ZoneInfo(zone_name))
        except (ZoneInfoNotFoundError, TypeError):
            parsed = timezone.make_aware(parsed, utc_timezone.utc)
    return parsed


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
def zoom_sync_meetings(request):
    connection = _connection(request)
    workspace, owner = connection.workspace, connection.user
    imported, updated, next_page = [], 0, ""
    while True:
        query = urllib.parse.urlencode({"type": "scheduled", "page_size": 300, **({"next_page_token": next_page} if next_page else {})})
        result = _request(connection, "/users/me/meetings?" + query)
        for event in result.get("meetings", []):
            start = _meeting_datetime(event.get("start_time"), event.get("timezone", "UTC"))
            if not start:
                continue
            end = start + timedelta(minutes=int(event.get("duration", 0) or 0))
            defaults = {"title": event.get("topic") or "Zoom meeting", "starts_at": start, "ends_at": end, "notes": event.get("agenda", "") or "", "zoom_join_url": event.get("join_url", ""), "zoom_last_synced_at": timezone.now()}
            with transaction.atomic():
                meeting = HomeMeeting.objects.filter(workspace=workspace, owner=owner, zoom_meeting_id=str(event["id"])).first()
                if meeting:
                    for field, value in defaults.items():
                        setattr(meeting, field, value)
                    meeting.save(update_fields=tuple(defaults) + ("updated_at",))
                    updated += 1
                else:
                    meeting = HomeMeeting.objects.create(workspace=workspace, owner=owner, zoom_meeting_id=str(event["id"]), **defaults)
                    imported.append(meeting)
        next_page = result.get("next_page_token", "")
        if not next_page:
            break
    return Response({"imported": len(imported), "updated": updated, "meetings": MeetingSerializer(imported, many=True, context={"request": request}).data, "synced_at": timezone.now()})


zoom_connect.cls.throttle_scope = "oauth_connect"
zoom_callback.cls.throttle_scope = "oauth_callback"
