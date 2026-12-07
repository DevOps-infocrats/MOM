import json
import urllib.error
import urllib.parse
import urllib.request
from datetime import timedelta, timezone as datetime_timezone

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
from .integrations.security import decrypt, encrypt, fernet
from .models import HomeMeeting, IntegrationConnection, MicrosoftTeamsConnection
from .serializers import MeetingSerializer


GRAPH = "https://graph.microsoft.com/v1.0"
SCOPES = "openid profile email offline_access User.Read Calendars.ReadWrite"
TRANSCRIPT_SCOPES = ("OnlineMeetings.Read", "OnlineMeetingTranscript.Read.All")


class TeamsProviderError(APIException):
    status_code = status.HTTP_502_BAD_GATEWAY
    default_detail = "Microsoft Graph could not complete that request."
    default_code = "teams_provider_error"


class CalendarSyncInput(serializers.Serializer):
    start_at = serializers.DateTimeField()
    end_at = serializers.DateTimeField()

    def validate(self, attrs):
        start, end = attrs["start_at"], attrs["end_at"]
        if end <= start:
            raise serializers.ValidationError({"end_at": "End date must be after start date."})
        if end - start > timedelta(days=180):
            raise serializers.ValidationError({"end_at": "Sync a range of 180 days or less."})
        return attrs


class ScheduleMeetingInput(serializers.Serializer):
    title = serializers.CharField(max_length=200)
    starts_at = serializers.DateTimeField()
    ends_at = serializers.DateTimeField()
    participants = serializers.ListField(child=serializers.EmailField(), required=False, default=list)
    idempotency_key = serializers.UUIDField()

    def validate(self, attrs):
        if attrs["ends_at"] <= attrs["starts_at"]:
            raise serializers.ValidationError({"ends_at": "Meeting end must be after its start."})
        attrs["participants"] = list(dict.fromkeys(email.strip().lower() for email in attrs["participants"]))
        return attrs


# Compatibility helpers retained for older callers while all OAuth state and
# provider token lifecycle are now managed by the shared integration service.
def _fernet():
    return fernet()


def _configured():
    try:
        return providers.get("microsoft").configured() and bool(fernet())
    except (ValidationError, KeyError):
        return False


def _encrypt(value):
    return encrypt(value)


def _decrypt(value):
    return decrypt(value)


def _oauth_url():
    return providers.get("microsoft").token_url.rsplit("/", 1)[0] + "/"


def _post_form(url, values):
    try:
        return request_json("Microsoft", url, method="POST", form=dict(values), client_id=settings.MICROSOFT_CLIENT_ID, client_secret=settings.MICROSOFT_CLIENT_SECRET)
    except ProviderHTTPError:
        raise TeamsProviderError({"provider": "Microsoft identity", "code": "request_failed", "message": "Microsoft sign-in failed. Check the Entra app registration and permissions."}) from None


def _access_token(connection):
    return valid_access_token(
        connection.id,
        workspace_id=connection.workspace_id,
        user_id=connection.user_id,
        provider_name="microsoft",
    )


def _graph_request(connection, url, method="GET", payload=None):
    token = _access_token(connection)
    try:
        return request_json(
            "Microsoft Graph",
            url,
            method=method,
            payload=payload,
            access_token=token,
            timeout=30,
        )
    except ProviderHTTPError as error:
        if error.status_code == 401:
            message = "Microsoft rejected the saved permission. Reconnect your account and try again."
        elif error.status_code == 403:
            message = "Microsoft denied calendar access. Check the granted calendar permissions."
        else:
            message = "Microsoft Graph could not complete the request."
        raise TeamsProviderError({"provider": "Microsoft Graph", "code": error.code, "message": message}) from None


def _connection(request):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    connection = IntegrationConnection.objects.filter(
        workspace=workspace,
        user=request.user,
        provider="microsoft",
        status=IntegrationConnection.Status.ACTIVE,
    ).first()
    if not connection:
        raise ValidationError({"teams": "Connect a Microsoft Teams account first."})
    return connection


@api_view(("GET",))
@permission_classes((IsAuthenticated,))
def teams_status(request):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    connection = IntegrationConnection.objects.filter(workspace=workspace, user=request.user, provider="microsoft", status=IntegrationConnection.Status.ACTIVE).first()
    last_sync = HomeMeeting.objects.filter(workspace=workspace, owner=request.user, teams_event_id__isnull=False).order_by("-teams_last_synced_at").values_list("teams_last_synced_at", flat=True).first()
    return Response({
        "configured": _configured(),
        "redirect_uri": providers.get("microsoft").redirect_uri,
        "connected": bool(connection),
        "account": {"name": connection.display_name, "email": connection.external_account_email} if connection else None,
        "connected_at": connection.connected_at if connection else None,
        "last_synced_at": last_sync,
        "scopes": [scope for scope in (connection.scopes if connection else []) if scope in ("User.Read", "Calendars.ReadWrite", *TRANSCRIPT_SCOPES)],
        "transcripts_enabled": bool(connection and set(TRANSCRIPT_SCOPES) <= {scope.rsplit("/", 1)[-1] for scope in connection.scopes}),
    })


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
@throttle_classes((ScopedRateThrottle,))
def teams_connect(request):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    try:
        provider = providers.get("microsoft")
        scopes = (*provider.default_scopes, *TRANSCRIPT_SCOPES) if request.data.get("transcripts") is True else None
        authorization_url, _ = start_oauth("microsoft", workspace, request.user, scopes=scopes)
    except ValidationError:
        raise ValidationError({"teams": "Set Microsoft app credentials, a valid redirect URI, and connector token encryption on the server first."}) from None
    response = Response({"authorization_url": authorization_url})
    return attach_oauth_state_cookie(response, "microsoft", authorization_url)


@api_view(("GET",))
@permission_classes((AllowAny,))
@throttle_classes((ScopedRateThrottle,))
def teams_callback(request):
    raw_state = request.query_params.get("state", "")
    result = "expired"
    oauth_state = None
    if raw_state and not oauth_state_cookie_matches(request, "microsoft", raw_state):
        result = "state_error"
    elif raw_state:
        oauth_state = consume_oauth_state("microsoft", raw_state)
    if oauth_state:
        if request.query_params.get("error"):
            result = "cancelled"
        else:
            code = request.query_params.get("code")
            if code:
                try:
                    provider = providers.get("microsoft")
                    tokens = provider.exchange_code(code, oauth_state.code_verifier)
                    account = provider.fetch_account_info(tokens.access_token)
                    save_connection("microsoft", oauth_state, tokens, account)
                    result = "connected"
                except (ProviderHTTPError, ValidationError, KeyError, ValueError):
                    result = "connection_error"
            else:
                result = "cancelled"
    response = redirect(settings.FRONTEND_URL + f"/workspace/connectors?teams={result}")
    return clear_oauth_state_cookie(response, "microsoft", raw_state)


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
def teams_disconnect(request):
    workspace = active_workspace_for(request)
    active_membership_for(request, workspace)
    IntegrationConnection.objects.filter(workspace=workspace, user=request.user, provider="microsoft").delete()
    MicrosoftTeamsConnection.objects.filter(workspace=workspace, user=request.user).delete()
    return Response(status=status.HTTP_204_NO_CONTENT)


def _graph_datetime(value):
    parsed = parse_datetime(value)
    if parsed is None:
        raise TeamsProviderError({"provider": "Microsoft Graph", "code": "invalid_event_date", "message": "A calendar event returned an invalid date."})
    if timezone.is_naive(parsed):
        parsed = timezone.make_aware(parsed, datetime_timezone.utc)
    return parsed


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
def teams_sync_calendar(request):
    connection = _connection(request)
    serializer = CalendarSyncInput(data=request.data)
    serializer.is_valid(raise_exception=True)
    start_at, end_at = serializer.validated_data["start_at"], serializer.validated_data["end_at"]
    params = urllib.parse.urlencode({"startDateTime": start_at.isoformat(), "endDateTime": end_at.isoformat(), "$top": "1000"})
    url = f"{GRAPH}/me/calendarView?{params}"
    imported, updated = [], 0
    while url:
        page = _graph_request(connection, url)
        for event in page.get("value", []):
            online_meeting = event.get("onlineMeeting") or {}
            join_url = online_meeting.get("joinUrl") or event.get("onlineMeetingUrl") or ""
            is_teams_meeting = event.get("onlineMeetingProvider") == "teamsForBusiness" or join_url.lower().startswith("https://teams.microsoft.com/")
            if event.get("isCancelled") or not is_teams_meeting:
                continue
            starts_at = _graph_datetime(event["start"]["dateTime"])
            ends_at = _graph_datetime(event["end"]["dateTime"])
            participants = list(dict.fromkeys(
                attendee.get("emailAddress", {}).get("address", "").strip().lower()
                for attendee in event.get("attendees", [])
                if attendee.get("emailAddress", {}).get("address")
            ))
            defaults = {
                "title": event.get("subject") or "Teams meeting",
                "starts_at": starts_at,
                "ends_at": ends_at,
                "participants": participants,
                "teams_join_url": join_url,
                "teams_web_url": event.get("webLink", ""),
                "teams_last_synced_at": timezone.now(),
            }
            with transaction.atomic():
                meeting = HomeMeeting.objects.filter(workspace=connection.workspace, owner=connection.user, teams_event_id=event["id"]).first()
                if meeting:
                    for field, value in defaults.items():
                        setattr(meeting, field, value)
                    meeting.save(update_fields=tuple(defaults) + ("updated_at",))
                    updated += 1
                else:
                    meeting = HomeMeeting.objects.create(workspace=connection.workspace, owner=connection.user, teams_event_id=event["id"], notes=event.get("bodyPreview", "") or "", **defaults)
                    imported.append(meeting)
        url = page.get("@odata.nextLink")
    return Response({"imported": len(imported), "updated": updated, "meetings": MeetingSerializer(imported, many=True, context={"request": request}).data, "synced_at": timezone.now()})


@api_view(("POST",))
@permission_classes((IsAuthenticated,))
def teams_schedule_meeting(request):
    connection = _connection(request)
    serializer = ScheduleMeetingInput(data=request.data)
    serializer.is_valid(raise_exception=True)
    data = serializer.validated_data
    local_data = {key: request.data[key] for key in ("attendees", "time_zone", "location_or_link", "project_id", "template", "sharing", "capture_teams_notes") if key in request.data}
    local_data.update({key: data[key] for key in ("title", "starts_at", "ends_at", "participants")})
    local = MeetingSerializer(data=local_data, context={"request": request})
    local.is_valid(raise_exception=True)
    structured = local.validated_data.get("attendees")
    attendees = ([{"emailAddress": {"address": row["email"]}, "type": row["role"].lower()} for row in structured]
                 if structured is not None else [{"emailAddress": {"address": email}, "type": "required"} for email in data["participants"]])
    payload = {
        "subject": data["title"],
        "start": {"dateTime": data["starts_at"].astimezone(datetime_timezone.utc).isoformat(), "timeZone": "UTC"},
        "end": {"dateTime": data["ends_at"].astimezone(datetime_timezone.utc).isoformat(), "timeZone": "UTC"},
        "attendees": attendees,
        "isOnlineMeeting": True,
        "onlineMeetingProvider": "teamsForBusiness",
        "transactionId": str(data["idempotency_key"]),
    }
    event = _graph_request(connection, GRAPH + "/me/events", method="POST", payload=payload)
    with transaction.atomic():
        # Graph's transaction ID gets the same event on a retry. Avoid duplicate local records too.
        IntegrationConnection.objects.select_for_update().get(pk=connection.pk)
        meeting = HomeMeeting.objects.filter(workspace=connection.workspace, owner=connection.user, teams_event_id=event["id"]).first()
        if meeting is None:
            meeting = local.save(
                workspace=connection.workspace, owner=connection.user, teams_event_id=event["id"],
                teams_join_url=(event.get("onlineMeeting") or {}).get("joinUrl") or event.get("onlineMeetingUrl", ""),
                teams_web_url=event.get("webLink", ""), teams_last_synced_at=timezone.now(),
            )
    return Response(MeetingSerializer(meeting, context={"request": request}).data, status=status.HTTP_201_CREATED)


teams_connect.cls.throttle_scope = "oauth_connect"
teams_callback.cls.throttle_scope = "oauth_callback"
