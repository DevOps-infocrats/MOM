import urllib.parse
from datetime import date, datetime, time, timedelta, timezone as utc_timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.conf import settings
from django.db import transaction
from django.shortcuts import redirect
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework import serializers, status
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
from .models import HomeMeeting, IntegrationConnection
from .serializers import MeetingSerializer


CALENDAR_API = "https://www.googleapis.com/calendar/v3"
PROVIDER = "google-calendar"


class GoogleCalendarProviderError(APIException):
    status_code = status.HTTP_502_BAD_GATEWAY
    default_detail = "Google Calendar could not complete that request."
    default_code = "google_calendar_provider_error"


class CalendarSyncInput(serializers.Serializer):
    start_at = serializers.DateTimeField()
    end_at = serializers.DateTimeField()

    def validate(self, attrs):
        if attrs["end_at"] <= attrs["start_at"]:
            raise serializers.ValidationError({"end_at": "End date must be after start date."})
        if attrs["end_at"] - attrs["start_at"] > timedelta(days=180):
            raise serializers.ValidationError({"end_at": "Sync a range of 180 days or less."})
        return attrs


def _configured():
    try:
        return providers.get(PROVIDER).configured() and bool(fernet())
    except (ValidationError, KeyError):
        return False


def _calendar_request(connection, url, method="GET", payload=None):
    token = valid_access_token(
        connection.id,
        workspace_id=connection.workspace_id,
        user_id=connection.user_id,
        provider_name=PROVIDER,
    )
    try:
        return request_json("Google Calendar", url, method=method, payload=payload, access_token=token, timeout=30)
    except ProviderHTTPError as error:
        if error.status_code == 401:
            message = "Google rejected the saved permission. Reconnect your account and try again."
        elif error.status_code == 403:
            message = "Google denied calendar access. Check the granted Calendar permissions."
        else:
            message = "Google Calendar could not complete the request."
        raise GoogleCalendarProviderError({"provider": "Google Calendar", "code": error.code, "message": message}) from None


def _connection(request):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    connection = IntegrationConnection.objects.filter(
        workspace=workspace,
        user=request.user,
        provider=PROVIDER,
        status=IntegrationConnection.Status.ACTIVE,
    ).first()
    if not connection:
        raise ValidationError({"google_calendar": "Connect a Google Calendar account first."})
    return connection


@api_view(("GET",))
@permission_classes((IsAuthenticated,))
def google_calendar_status(request):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    connection = IntegrationConnection.objects.filter(
        workspace=workspace,
        user=request.user,
        provider=PROVIDER,
        status=IntegrationConnection.Status.ACTIVE,
    ).first()
    last_sync = HomeMeeting.objects.filter(
        workspace=workspace,
        owner=request.user,
        google_event_id__isnull=False,
    ).order_by("-google_last_synced_at").values_list("google_last_synced_at", flat=True).first()
    return Response({
        "configured": _configured(),
        "redirect_uri": providers.get(PROVIDER).redirect_uri,
        "connected": bool(connection),
        "account": {"name": connection.display_name, "email": connection.external_account_email} if connection else None,
        "connected_at": connection.connected_at if connection else None,
        "last_synced_at": last_sync,
        "scopes": connection.scopes if connection else [],
    })


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
@throttle_classes((ScopedRateThrottle,))
def google_calendar_connect(request):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    try:
        authorization_url, _ = start_oauth(PROVIDER, workspace, request.user)
    except ValidationError:
        raise ValidationError({"google_calendar": "Set Google OAuth credentials, an authorized redirect URI, and connector token encryption on the server first."}) from None
    response = Response({"authorization_url": authorization_url})
    return attach_oauth_state_cookie(response, PROVIDER, authorization_url)


@api_view(("GET",))
@permission_classes((AllowAny,))
@throttle_classes((ScopedRateThrottle,))
def google_calendar_callback(request):
    raw_state = request.query_params.get("state", "")
    oauth_state = None
    result = "expired"
    if raw_state and not oauth_state_cookie_matches(request, PROVIDER, raw_state):
        result = "state_error"
    elif raw_state:
        oauth_state = consume_oauth_state(PROVIDER, raw_state)
    if oauth_state:
        if request.query_params.get("error"):
            result = "cancelled"
        else:
            code = request.query_params.get("code")
            if code:
                try:
                    provider = providers.get(PROVIDER)
                    tokens = provider.exchange_code(code, oauth_state.code_verifier)
                    account = provider.fetch_account_info(tokens.access_token)
                    save_connection(PROVIDER, oauth_state, tokens, account)
                    result = "connected"
                except (ProviderHTTPError, ValidationError, KeyError, ValueError):
                    result = "connection_error"
            else:
                result = "cancelled"
    response = redirect(f"{settings.FRONTEND_URL}/workspace/connectors?google-calendar={result}")
    return clear_oauth_state_cookie(response, PROVIDER, raw_state)


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
def google_calendar_disconnect(request):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    connection = IntegrationConnection.objects.filter(
        workspace=workspace,
        user=request.user,
        provider=PROVIDER,
    ).first()
    if connection:
        disconnect_connection(connection)
    return Response(status=status.HTTP_204_NO_CONTENT)


def _event_datetime(value, zone_name=None):
    if value.get("dateTime"):
        parsed = parse_datetime(value["dateTime"])
        if parsed is None:
            return None
        if timezone.is_naive(parsed):
            try:
                parsed = parsed.replace(tzinfo=ZoneInfo(zone_name or settings.TIME_ZONE))
            except (ZoneInfoNotFoundError, TypeError):
                parsed = timezone.make_aware(parsed, utc_timezone.utc)
        return parsed
    if value.get("date"):
        try:
            day = date.fromisoformat(value["date"])
            zone = ZoneInfo(zone_name or settings.TIME_ZONE)
        except (ValueError, ZoneInfoNotFoundError, TypeError):
            zone = utc_timezone.utc
            try:
                day = date.fromisoformat(value["date"])
            except ValueError:
                return None
        return datetime.combine(day, time.min, tzinfo=zone)
    return None


def _event_meet_url(event):
    conference = event.get("conferenceData") or {}
    for entry in conference.get("entryPoints", []):
        if entry.get("entryPointType") == "video" and entry.get("uri"):
            return entry["uri"]
    return event.get("hangoutLink", "") or ""


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
def google_calendar_sync(request):
    connection = _connection(request)
    serializer = CalendarSyncInput(data=request.data)
    serializer.is_valid(raise_exception=True)
    start_at, end_at = serializer.validated_data["start_at"], serializer.validated_data["end_at"]
    params = {
        "timeMin": start_at.astimezone(utc_timezone.utc).isoformat(),
        "timeMax": end_at.astimezone(utc_timezone.utc).isoformat(),
        "maxResults": 2500,
        "singleEvents": "true",
        "orderBy": "startTime",
    }
    page_token = ""
    imported, updated = [], 0
    while True:
        query = dict(params)
        if page_token:
            query["pageToken"] = page_token
        page = _calendar_request(connection, f"{CALENDAR_API}/calendars/primary/events?{urllib.parse.urlencode(query)}")
        for event in page.get("items", []):
            if event.get("status") == "cancelled" or not event.get("id"):
                continue
            starts_at = _event_datetime(event.get("start", {}), event.get("start", {}).get("timeZone"))
            ends_at = _event_datetime(event.get("end", {}), event.get("end", {}).get("timeZone") or event.get("start", {}).get("timeZone"))
            if not starts_at or not ends_at or ends_at <= starts_at:
                continue
            participants = list(dict.fromkeys(
                attendee.get("email", "").strip().lower()
                for attendee in event.get("attendees", [])
                if attendee.get("email")
            ))
            defaults = {
                "title": event.get("summary") or "Google Calendar event",
                "starts_at": starts_at,
                "ends_at": ends_at,
                "participants": participants,
                "google_meet_url": _event_meet_url(event),
                "google_last_synced_at": timezone.now(),
            }
            with transaction.atomic():
                meeting = HomeMeeting.objects.filter(
                    workspace=connection.workspace,
                    owner=connection.user,
                    google_event_id=event["id"],
                ).first()
                if meeting:
                    for field, value in defaults.items():
                        setattr(meeting, field, value)
                    meeting.save(update_fields=tuple(defaults) + ("updated_at",))
                    updated += 1
                else:
                    meeting = HomeMeeting.objects.create(
                        workspace=connection.workspace,
                        owner=connection.user,
                        google_event_id=event["id"],
                        **defaults,
                    )
                    imported.append(meeting)
        page_token = page.get("nextPageToken", "")
        if not page_token:
            break
    return Response({
        "imported": len(imported),
        "updated": updated,
        "meetings": MeetingSerializer(imported, many=True, context={"request": request}).data,
        "synced_at": timezone.now(),
    })


google_calendar_connect.cls.throttle_scope = "oauth_connect"
google_calendar_callback.cls.throttle_scope = "oauth_callback"
