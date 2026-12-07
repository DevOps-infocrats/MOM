"""Extract explicit agenda cues from a scheduled Teams meeting after transcription."""
import hashlib
import html
import re
import urllib.error
from urllib.parse import quote, urlencode, urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener

from django.db import transaction
from django.db.models import Max
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.workspaces.audit import record_audit
from apps.workspaces.models import WorkspaceMembership
from .integrations.http import ProviderHTTPError, request_json
from .microsoft_teams import GRAPH, TRANSCRIPT_SCOPES, TeamsProviderError, _access_token
from .models import HomeMeeting, HomeMeetingAgendaItem, IntegrationConnection

CUE = re.compile(r"(?:^|(?<=[.!?]))\s*(?:please\s+)?note\s+it\b[\s,.:;!\u2013\u2014-]*", re.IGNORECASE)
TIME = re.compile(r"(?P<start>(?:\d{2,}:)?\d{2}:\d{2}\.\d{3})\s+-->\s+(?:\d{2,}:)?\d{2}:\d{2}\.\d{3}[^\n]*\n")
MAX_BYTES = 4_000_000
UNATTRIBUTED = "application/vnd.microsoft.graph.transcript+text"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def capture_cues(content, transcript_id):
    raw = content.replace("\r\n", "\n").replace("\r", "\n")
    spans = list(TIME.finditer(raw))
    for index, span in enumerate(spans):
        next_index = spans[index + 1].start() if index + 1 < len(spans) else len(raw)
        block = raw[span.end():next_index]
        block = re.sub(r"<[^>]*>", "", block)
        lines = [line.strip() for line in block.splitlines() if line.strip() and not line.strip().isdigit()]
        utterance = " ".join(html.unescape(" ".join(lines)).split())
        cues = list(CUE.finditer(utterance))
        for ordinal, cue in enumerate(cues):
            note = utterance[cue.end():cues[ordinal + 1].start() if ordinal + 1 < len(cues) else len(utterance)].strip()
            if not note or not any(character.isalnum() for character in note):
                continue
            start = span.group("start")
            key = hashlib.sha256(f"{transcript_id}:{start}:{ordinal}".encode()).hexdigest()
            yield key, start, note[:4000]


def graph_content(token, path):
    endpoint = GRAPH + path
    for accept in (UNATTRIBUTED, "text/vtt"):
        request = Request(endpoint, headers={"Authorization": "Bearer " + token, "Accept": accept})
        try:
            with build_opener(NoRedirect).open(request, timeout=15) as response:
                if response.headers.get_content_type() not in (UNATTRIBUTED, "text/vtt"):
                    raise ProviderHTTPError("Microsoft Graph", code="unsupported_format")
                data = response.read(MAX_BYTES + 1)
                if len(data) > MAX_BYTES:
                    raise ProviderHTTPError("Microsoft Graph", code="transcript_too_large")
                return data.decode("utf-8-sig")
        except urllib.error.HTTPError as exc:
            if accept == UNATTRIBUTED and exc.code in (406, 415):
                continue
            raise ProviderHTTPError("Microsoft Graph", exc.code) from None
        except (OSError, UnicodeDecodeError) as exc:
            raise ProviderHTTPError("Microsoft Graph", code="unavailable") from exc


def extract_from_graph(connection, join_url):
    token = _access_token(connection)
    scope_names = {scope.rsplit("/", 1)[-1] for scope in connection.scopes}
    if not set(TRANSCRIPT_SCOPES) <= scope_names:
        raise ValidationError({"transcript": "Ask your Entra admin to approve Teams transcript access, then reconnect with transcript permissions."})
    parsed = urlparse(join_url)
    if parsed.scheme != "https" or parsed.hostname not in {"teams.microsoft.com", "teams.cloud.microsoft"}:
        raise ValidationError({"transcript": "This meeting does not have a supported Teams join link."})
    filter_query = urlencode({"$filter": "JoinWebUrl eq '" + join_url.replace("'", "''") + "'"})
    def get(path):
        return request_json("Microsoft Graph", GRAPH + path, access_token=token, timeout=15)
    try:
        meetings = get("/me/onlineMeetings?" + filter_query).get("value", [])
        if len(meetings) != 1 or not meetings[0].get("id"):
            return False, []
        path = "/me/onlineMeetings/" + quote(meetings[0]["id"], safe="") + "/transcripts"
        metadata = get(path)
        # Current phase is bounded to a regular meeting with at most ten transcript segments.
        if metadata.get("@odata.nextLink") or len(metadata.get("value", [])) > 10:
            raise ValidationError({"transcript": "This meeting has too many transcript segments for this importer."})
        records = [row for row in metadata.get("value", []) if row.get("id")]
        captures = []
        for row in records:
            captures.extend(capture_cues(graph_content(token, path + "/" + quote(row["id"], safe="") + "/content"), row["id"]))
            if len(captures) > 200:
                raise ValidationError({"transcript": "The transcript has more than 200 agenda cues."})
        return bool(records), captures
    except ProviderHTTPError as exc:
        messages = {
            401: "Reconnect the organizer's Teams account to renew access.",
            403: "Microsoft denied transcript access. Check Entra consent and the Teams Graph transcript policy.",
            404: "Teams has not made the transcript available yet.",
            429: "Microsoft Graph is busy. Try again later.",
        }
        if exc.status_code == 404:
            return False, []
        raise TeamsProviderError({"transcript": messages.get(exc.status_code, "Unable to read the Teams transcript.")}) from None


def import_meeting_notes(meeting, *, request=None, automatic=False):
    if meeting.mom_status in (HomeMeeting.MomStatus.DRAFT, HomeMeeting.MomStatus.ARCHIVED, HomeMeeting.MomStatus.PUBLISHED):
        raise ValidationError({"transcript": "Only open scheduled meetings can import transcript points."})
    if not meeting.teams_event_id or not meeting.teams_join_url:
        raise ValidationError({"transcript": "Schedule this meeting in Teams first."})
    if meeting.ends_at > timezone.now():
        raise ValidationError({"transcript": "The transcript can be imported after the meeting ends."})
    if meeting.sharing != HomeMeeting.Sharing.ATTENDEES:
        raise ValidationError({"transcript": "Set sharing to Attendees only before importing transcript points."})
    if not WorkspaceMembership.objects.filter(workspace_id=meeting.workspace_id,user_id=meeting.owner_id,
                                             state=WorkspaceMembership.State.ACTIVE).exists():
        raise ValidationError({"transcript": "The organizer is no longer an active workspace member."})
    connection = IntegrationConnection.objects.filter(workspace_id=meeting.workspace_id, user_id=meeting.owner_id,
        provider="microsoft", status=IntegrationConnection.Status.ACTIVE).first()
    if connection is None:
        raise ValidationError({"transcript": "Connect the organizer's Teams account first."})
    ready, captures = extract_from_graph(connection, meeting.teams_join_url)
    with transaction.atomic():
        locked = HomeMeeting.objects.select_for_update().get(pk=meeting.pk)
        if (locked.sharing != HomeMeeting.Sharing.ATTENDEES or
            locked.teams_join_url != meeting.teams_join_url or locked.ends_at > timezone.now() or
            locked.mom_status in (HomeMeeting.MomStatus.DRAFT, HomeMeeting.MomStatus.ARCHIVED, HomeMeeting.MomStatus.PUBLISHED) or
            (automatic and not locked.capture_teams_notes)):
            raise ValidationError({"transcript": "Meeting settings changed; no points were saved."})
        existing = set(locked.agenda_items.exclude(capture_key__isnull=True).values_list("capture_key", flat=True))
        # Skip captured notes on retry. Nothing is created as a task automatically.
        position = (locked.agenda_items.aggregate(n=Max("position"))["n"] or 0) + 1
        added = 0
        for key, stamp, note in captures:
            if key in existing:
                continue
            HomeMeetingAgendaItem.objects.create(meeting=locked, position=position, title=note[:237]+"…" if len(note)>240 else note,
                details=note if len(note)>240 else "", capture_key=key, capture_timestamp=stamp)
            existing.add(key)
            added += 1
            position += 1
        if ready:
            locked.teams_notes_checked_at = timezone.now()
            locked.save(update_fields=("teams_notes_checked_at",))
        if request is not None:
            record_audit(request, locked.workspace, "meeting.teams_agenda_imported", "meeting", locked.id, {"added": added})
    return {"ready": ready, "matched": len(captures), "added": added}
