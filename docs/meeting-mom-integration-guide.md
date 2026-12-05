# Meeting MOM and Action Tracking: Implementation Guide

**Status:** Manual MOM workflow implemented. Microsoft Teams calendar connect, import, and scheduling are implemented. Zoom OAuth connection and scheduled-meeting import are implemented. Google Calendar/Meet and transcript import remain later phases.

## 1. Current application and the gap

The Meetings page now supports manual meeting creation, attendee names/emails, summary and discussion notes, agenda topics, decisions, action items, MOM status, and publishing. Each action can be assigned to a team, one or more team members, and reviewers; it can include target date, estimate, priority, and task dependencies. Converting an action item creates a normal workspace task and preserves those fields. The MOM keeps a live link to the task so status, progress, due date, and completion date remain owned by the task system. Meetings and their MOM records are scoped to the active workspace.

The best boundary is now in place: the meeting remains the source record for discussion and decisions, while converted action items become regular tasks in the existing task system. Task status and completion dates come from the task record; the MOM displays the linked task without maintaining a competing copy.

## Implemented first release

- **Meeting record:** title, start/end, attendee names or emails, summary, discussion notes, lifecycle status, publish timestamp.
- **Agenda:** ordered topics with optional detail, planned minutes, owner, and open/discussed/deferred state.
- **Decisions:** decision text, optional rationale, author, and optional agenda association.
- **Action items:** title/detail, team, multiple assignees and reviewers, due date, estimate, priority, dependencies, and open/converted/cancelled state.
- **Task conversion:** atomic, retry-safe endpoint creates a task once, maps assignment/date/estimate/priority/dependency data, and returns the existing task if retried. Converted action items are read-only; update the linked task instead.
- **Publishing:** an explicit publish action stores the publication timestamp. Archived meeting records and their child items are read-only.
- **Navigation:** a linked task can be opened from the MOM and shows its current status and completion date.

Initial API routes are `/home/meetings/`, `/home/meetings/{id}/publish/`, `/home/meeting-agenda-items/`, `/home/meeting-decisions/`, `/home/meeting-action-items/`, and `/home/meeting-action-items/{id}/create-task/`.

This release uses manual note entry. It does not record meetings, fetch provider transcripts, or generate summaries/actions with AI. Attendee entries are names/emails for MOM context; they are not login identities or task assignees. Only active workspace team members can be selected as action-item assignees and reviewers.



## Microsoft Teams calendar integration (implemented)

The first provider connection supports Entra OAuth authorization-code flow with PKCE. The browser is redirected to Microsoft sign-in; the callback validates a one-time, short-lived state and exchanges the code on the backend. The refresh token is encrypted with Fernet before storage. Access tokens, client secrets, and refresh tokens never go to the browser. Each connection is scoped to the signed-in user and active workspace.

On the **Connectors** page in the workspace sidebar, **Connect Microsoft Teams** links a Microsoft work/school account. The connector shows account, permission, and last-sync details and offers sync/disconnect controls. It syncs automatically when the page opens; **Sync calendar** imports Teams online events from 30 days in the past through 150 days ahead using Graph calendarView, including recurring event occurrences. Re-sync updates matching imported events instead of duplicating them. In **New meeting**, selecting “Schedule this meeting in Microsoft Teams” creates the Outlook calendar event as an online Teams meeting, invites the attendee email addresses, saves the event/join link into the MOM list, and displays links to join or open the calendar event. The scheduling request uses an idempotency transaction ID to reduce duplicate events on retries.

### Connector center and provider rollout

**Connectors** is a dedicated workspace sidebar destination. Microsoft Teams and Zoom have account connection and meeting import. Google Calendar/Meet is displayed as coming soon. Each provider uses its OAuth callback, scopes, sync adapter, provider event ID, and disconnect handling while mapping events into the shared meeting/MOM record. Accounts are per user and workspace; a member connects their own identity. A workspace-wide service account or admin-wide access would be a separate explicit enterprise setup.

### Microsoft Entra setup

1. Register a confidential web application in Microsoft Entra ID. Add this exact Web redirect URI (or the public HTTPS API equivalent in deployment): `http://127.0.0.1:8000/api/v1/home/teams/callback/`.
2. Create a client secret and add delegated Microsoft Graph permissions `User.Read` and `Calendars.ReadWrite`. Grant tenant consent if the tenant requires it. The app signs in users from the tenant configured below; `organizations` permits work/school tenants.
3. Set these **backend-only** environment variables. Keep the client secret out of source control and frontend build variables:

   - `MICROSOFT_TENANT_ID=organizations` (or the tenant ID for single-tenant deployment)
   - `MICROSOFT_CLIENT_ID=<application-client-id>`
   - `MICROSOFT_CLIENT_SECRET=<server-side-client-secret>`
   - `MICROSOFT_REDIRECT_URI=http://127.0.0.1:8000/api/v1/home/teams/callback/`
   - `MICROSOFT_TOKEN_ENCRYPTION_KEY=<Fernet key>`

   Generate the encryption key with `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`. Back it up in the deployment secret manager: losing it requires users to reconnect.
4. Apply Django migrations and restart the API. The Connectors sidebar page enables **Connect Microsoft Teams** when configuration is valid. After consent, the page syncs the calendar; schedule a Teams meeting from Meetings → **New meeting**.
5. For production, register the public HTTPS callback URI exactly as configured, use a secret manager, rotate client secrets, enforce HTTPS, and establish retention/access policy for attendee data. A user may disconnect at any time; disconnect removes this app’s locally stored refresh token, while existing MOM/calendar records remain.

### Zoom Marketplace setup

1. Create a user-managed OAuth app in the Zoom App Marketplace. Register `http://127.0.0.1:8000/api/v1/home/zoom/callback/` as the OAuth redirect URL, or use the matching public HTTPS API URL in deployment.
2. Add the user-level scopes `user:read:user` and `meeting:read:list_meetings` so the connector can identify the account and list the current user's scheduled meetings. The app does not request recording or transcript permissions.
3. Set backend-only `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`, and `ZOOM_REDIRECT_URI`. Use `CONNECTOR_TOKEN_ENCRYPTION_KEY` for the shared Fernet key; `MICROSOFT_TOKEN_ENCRYPTION_KEY` remains a backward-compatible fallback for existing Teams setup.
4. Apply migrations and restart the API. Connect Zoom from the Connectors sidebar page; the app will sync scheduled meetings and can be manually refreshed there.

Current permission scope is delegated calendar access for the signed-in user. This does not read Teams recordings or transcripts. Transcript ingestion is a distinct integration, needs additional Graph permissions and subscription/webhook lifecycle, and may be disabled by tenant policy. Notes and MOM creation remain available without a Teams connection.

## 2. Product goal and recommended user flow

1. Create a meeting in the app or link an existing Teams/Zoom meeting.
2. Add the meeting owner, attendees, agenda, and optional linked team/project/list.
3. Capture notes during or after the meeting. Manual notes must work even when recording or transcript access is unavailable.
4. Import the transcript after the meeting only when the user or organization has connected the provider and enabled the required permissions.
5. Generate a MOM draft containing summary, decisions, risks/questions, and proposed action items. Keep AI output in draft state until a person reviews it.
6. Edit and approve the MOM. For each action item, choose **Create task** and set the team/list, assignees, reviewers, target date, estimate, priority, and dependencies.
7. Create a task linked to that action item. Show its status and completion date in both the task and the MOM.
8. Reopen the meeting later to view the approved MOM, transcript/source links, and live state of its converted tasks.

```mermaid
flowchart TD
    A[Create meeting in app or link Teams/Zoom] --> B[Add owner, attendees, agenda, team or project]
    B --> C[Capture notes manually]
    B --> D{Provider connected and transcript available?}
    D -- No --> E[Continue with manual notes]
    D -- Yes --> F[Provider webhook signals transcript ready]
    F --> G[Verify event, fetch transcript, store private artifact]
    G --> H[Generate summary and proposed decisions/actions]
    E --> I[Edit MOM]
    H --> I
    I --> J[Review and approve MOM]
    J --> K{Action item?}
    K -- No --> L[Publish MOM]
    K -- Yes --> M[Configure team, assignee, reviewer, dates, estimate, priority, dependencies]
    M --> N[Create normal task and link it to action item]
    N --> O[Task workflow owns status, progress, due and completion dates]
    O --> P[Meeting MOM shows linked task state and opens task]
    P --> L
```

## 3. Meeting and MOM lifecycle

Use explicit states to make asynchronous transcript and review work understandable:

| State | Meaning |
|---|---|
| Preparing | Meeting exists; agenda and attendees can be edited. |
| In progress | Meeting is underway or notes are being captured. This state may be set manually or by a provider event if the integration can reliably identify it. |
| Processing transcript | Provider has ended the meeting; transcript retrieval or draft generation is underway. |
| Draft | Notes/MOM are editable and not yet approved. |
| In review | A reviewer or meeting owner is checking the MOM. |
| Published | MOM is the approved record; action items can still be tracked. |
| Archived | Meeting and MOM are read-only except for permitted admin/audit operations. |

Transcript processing must be asynchronous. A meeting can move directly from In progress to Draft if there is no transcript. Failures should leave manual notes available and present a retry action rather than blocking the meeting record.

## 4. MOM structure

Keep decisions and work items separate. Recommended sections:

- **Meeting header:** title, date/time/timezone, duration, organizer, attendees, provider, meeting link, team/project/list.
- **Purpose and agenda:** agenda topic, owner, planned time, state, linked notes.
- **Summary:** short, editable recap.
- **Discussion notes:** notes grouped by agenda topic, with author and timestamp when captured live.
- **Decisions:** decision text, owner/approver, timestamp, rationale, affected project/task links.
- **Risks and open questions:** description, owner, target date, resolution state.
- **Action items:** verb-first title, detail, owner, team, target date, priority, estimate, dependencies, status, and linked task.
- **Sources:** manual notes, imported transcript, recording link if allowed, and generated-draft metadata.
- **History:** who edited or approved the MOM and when; action-item task creation and link changes.

An imported transcript is source material, not the MOM itself. Keep attribution/timestamps where available and allow users to correct speaker mapping. Never silently turn an extracted sentence into an assigned task.

## 5. Teams and Zoom integration strategy

### Provider-neutral boundary

Implement one internal provider interface and separate connectors. Suggested operations:

- Connect/disconnect account and report permission health.
- Find or validate a meeting from provider ID or join URL.
- Receive and verify a provider webhook.
- Fetch the transcript/summary artifact using server-side credentials.
- Normalize provider metadata into the internal meeting and artifact records.

Store provider credentials encrypted on the server. Do not send refresh tokens, client secrets, webhook secrets, or transcript download URLs to the browser. Scope connections to the workspace and record who authorized them. Let an owner/admin disconnect a provider and define whether already-imported material is retained or deleted.

### Microsoft Teams

Use Microsoft Graph with Microsoft Entra OAuth. Start with **per-meeting resource-specific consent** where the Teams app is installed in the meeting; use organization-wide application access only if the customer explicitly needs centrally managed, tenant-wide ingestion and an administrator grants it. Minimize Graph permissions and explain consent during setup.

For scheduled meetings, Graph can notify the app when a transcript is available and then the app can fetch the transcript. The transcript notification subscription must be created before transcription starts. Transcript access is governed by tenant settings; a tenant admin can disable Graph transcript access, in which case the app must show a clear permission/availability state and continue with manual notes. Treat transcript readiness as post-meeting asynchronous processing, not a live transcript feed. Private-channel/channel-meeting support and permission behavior have documented limitations, so validate the exact meeting type and required permission mode during integration testing.

Suggested initial flow: user links an existing scheduled meeting or installs/authorizes the meeting app; backend stores organizer/meeting identifiers; webhook confirms the transcript is ready; worker downloads the VTT transcript and stores it as a protected artifact; the MOM draft generator creates an editable draft. Do not assume that a calendar event alone grants transcript access.

### Zoom

Use Zoom OAuth for workspace/account authorization, with the narrowest cloud-recording/transcript read scopes that meet the use case. Subscribe to Zoom recording/transcript completion events. When `recording.transcript_completed` arrives, verify the webhook signature, acknowledge promptly, enqueue a job, and fetch the transcript through the authenticated Zoom API. The account/user must have cloud recording and audio transcription enabled; if not, keep manual notes usable and tell the organizer why no transcript arrived. Zoom download URLs/tokens are credentials: download on the server and do not expose them in the client.

### What to integrate first

Recommended delivery order:

1. Manual meetings, agenda, structured notes, decisions, action items, MOM review/publish, and **Create task** links.
2. Microsoft Teams post-meeting transcript import as the first provider connector if the target customers use Microsoft 365; otherwise implement the provider with the highest actual customer demand first.
3. Zoom transcript webhook/import using the same internal artifact and draft pipeline.
4. Calendar event sync, meeting scheduling/creation, bot attendance, and live transcript capture only after the post-meeting workflow is stable.

This order delivers the meeting-to-task workflow without coupling it to external consent, recording plans, or provider uptime.

## 6. Data model proposal

Extend `HomeMeeting` or introduce a linked `MeetingRecord` without breaking current meeting records. Keep all records workspace-scoped.

- **Meeting:** workspace, owner, title, starts/ends, timezone, status, notes/summary, linked team/list/project, provider, external meeting ID, join URL, organizer ID, created/updated metadata.
- **MeetingParticipant:** meeting, optional workspace member, display name/email, provider participant ID, role (organizer/attendee), attendance times if available, speaker alias/consent metadata.
- **MeetingAgendaItem:** meeting, title, description, owner, planned duration, sort order, state.
- **MeetingDecision:** meeting, optional agenda item, decision, rationale, author, timestamps, optional links to affected tasks.
- **MeetingActionItem:** meeting, optional agenda item, title, description, owner/member, team, target date, estimate, priority, dependency references, state, optional unique `task_id`, created/approved metadata.
- **MeetingArtifact:** meeting, provider, artifact type (transcript/summary/recording link/attachment), protected storage key, provider artifact ID, content type, checksum, language, processing state/error, retention timestamp.
- **MeetingIntegration:** workspace, provider, external tenant/account identity, encrypted credentials, scopes, connection state, webhook/subscription IDs and expiry, last health check.
- **MeetingEvent / audit:** append-only record of ingestion, edits, approvals, and task conversion.

Enforce unique provider artifact identity per integration, unique action-item-to-task conversion, same-workspace references, and task access checks. Store transcripts in private object storage or protected database storage; avoid putting transcript text or secrets in application logs. Add retention and deletion policies before enabling recording/transcript ingestion.

## 7. Task conversion rules

The action item is the draft/workflow wrapper until a task is created. Conversion should:

1. Require a non-empty action title and an authorized MOM editor.
2. Require the user to resolve assignee and team membership; allow unassigned creation only when they choose it explicitly.
3. Create a regular `HomeTask` in the same workspace and map the selected team/list, assignees, reviewers, target date, estimate, priority, description, and dependencies.
4. Link the action item to the new task and record the actor/time. Make conversion idempotent so retries cannot create duplicate tasks.
5. Show **Open task** and live status/progress/target/completion dates on the MOM.
6. Treat task status and completion as task-owned after conversion. The action item can be marked cancelled, but task completion must be changed through the task workflow so dependency and review rules still apply.
7. Support converting multiple selected action items, with a preview and per-row validation, only after single-item conversion has proven reliable.

If task creation fails, keep the action item intact and retryable. If a linked task is archived/deleted, show a broken-link state and let an authorized user reconnect or close the action item.

## 8. UX screens and permissions

- **Meetings list:** upcoming/past filters, search, status, provider, owner, team, transcript/MOM state, and a clear **New meeting** action.
- **Meeting detail:** header and provider state; agenda and notes; decisions and action items; transcript panel; review/publish controls; linked tasks with live status.
- **Action-item conversion drawer:** task name/description, workspace/team/list, assignees, reviewers, due/target date, estimate units, priority, dependencies, and preview of the destination.
- **Integration settings:** connect/disconnect, provider account/tenant, granted scopes, webhook status, transcript availability, test connection, last sync/error, retention policy.

Meeting visibility should follow workspace membership and team/project access. Editing notes, approving/publishing, managing integrations, viewing transcripts, and creating tasks can be separate permissions. A transcript may contain sensitive personal information; default transcript access should be at least as restrictive as meeting access. Record access and export/delete actions in the audit log where policy requires it.

## 9. Suggested API and background jobs

Workspace-scoped API examples (adjust names to the existing DRF router conventions):

- `GET/POST /home/meetings/` — list/create meeting.
- `GET/PATCH /home/meetings/{id}/` — details and edits.
- `POST /home/meetings/{id}/agenda/`, `/decisions/`, `/actions/` — structured meeting sections.
- `POST /home/meetings/{id}/actions/{action_id}/create-task/` — idempotent task conversion.
- `POST /home/meetings/{id}/approve/` and `/publish/` — review lifecycle.
- `POST /workspace/integrations/{provider}/connect/`, `/disconnect/`, `/health/` — provider connection controls.
- `POST /integrations/{provider}/webhook/` — public provider callback; verify signature/validation token before accepting.
- Background jobs: refresh Graph subscriptions; fetch and checksum artifacts; parse transcript; generate draft; retry transient failures; apply retention deletion.

Webhook endpoints should do minimal synchronous work: verify the callback, persist a deduplicated event, enqueue a job, and return the provider-required success response quickly. Make job retries idempotent and observable. Never let an unverified webhook directly create a task.

## 10. Implementation phases and acceptance criteria

### Phase 1 — Manual MOM and task links (implemented)

Agenda, decisions, action items, meeting statuses, attendee context, a meeting detail page, and publish are implemented. Action-item conversion uses the existing task serializer and remains safe on retries. Current task and workspace access rules apply.

**Acceptance path:** create a meeting, capture minutes, add an action, create its task, open that task, and follow its live status and completion date from the meeting. Connector-specific review/approval remains later work.

### Phase 2 — Calendar provider connectors (implemented)

The Connectors sidebar page supports per-user, per-workspace OAuth connections for Microsoft Teams and Zoom. Teams calendar import and Teams online-meeting scheduling are available. Zoom imports scheduled meetings hosted by the connected account. Google Calendar/Meet remains the next provider.

**Acceptance path:** connect a provider account, sync its calendar/meeting list, verify a provider event appears once in the Meetings page, and open the source meeting link. Live provider verification requires configured developer app credentials.

### Phase 3 — Provider-neutral transcript artifacts

Add artifact storage, webhook event persistence, signature verification, job queue, health/error states, and retention controls. Build transcript connectors after the provider calendar links are stable.

**Accept when:** duplicate, delayed, and invalid webhooks cannot create duplicate records or tasks; a failed transcript job does not lose manual notes; access checks prevent cross-workspace retrieval; authorized transcripts appear as editable MOM drafts.

### Phase 4 — Google provider and advanced automation

Add Google Calendar/Meet, then evaluate meeting scheduling, attendance, and optional AI task extraction. Keep transcript and recording access separate from basic calendar connection.

### Required tests

- Meeting CRUD migration/backward compatibility, timezone and DST behavior.
- Agenda/decision/action permissions and workspace isolation.
- Task creation mapping, task dependency validation, idempotent retry, duplicate conversion prevention, and linked status/completion updates.
- Webhook signature/token validation, duplicate/out-of-order events, expired Graph subscriptions, Zoom retries, provider 429/5xx, revoked consent, and transcript disabled by admin.
- Transcript storage permissions, retention/deletion, export restrictions, PII redaction in logs, and audit history.
- UI flows for manual-only meetings, transcript-ready, transcript-unavailable, draft review, publish, create task, and reopen linked task.

## 11. Provider reference links

- [Microsoft Graph: fetch Teams meeting transcripts and recordings](https://learn.microsoft.com/en-us/microsoftteams/platform/graph-api/meeting-transcripts/overview-transcripts)
- [Microsoft Graph: transcript and recording change notifications](https://learn.microsoft.com/en-us/graph/teams-changenotifications-callrecording-and-calltranscript)
- [Microsoft Graph: list transcripts for an online meeting](https://learn.microsoft.com/en-us/graph/api/onlinemeeting-list-transcripts?view=graph-rest-1.0)
- [Zoom: meeting webhooks and transcript completion events](https://developers.zoom.us/docs/api/meetings/events/)
- [Zoom: get meeting transcript and cloud recording files](https://developers.zoom.us/docs/api/meetings/)
- [Zoom: webhook verification and delivery expectations](https://developers.zoom.us/docs/api/webhooks/)

Provider requirements change and can vary by tenant/account settings. Re-check these official docs and the actual customer tenant's consent/recording policy before enabling a connector in production.
