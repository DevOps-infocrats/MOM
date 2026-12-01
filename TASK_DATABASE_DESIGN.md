# Task database design

**This is a proposed logical design, not a migration.** The current database schema is described first so new workflow data is additive and migrations can backfill existing records safely.

## Existing reusable entities

| Entity | Current relation/use |
|---|---|
| `authentication.User` | Canonical person identity. |
| `workspaces.Workspace` | Tenant root; owner and workspace audit trail. |
| `workspaces.WorkspaceMembership` | Unique workspace/user membership, OWNER/ADMIN/MEMBER and active/suspended. |
| `hierarchy.Space`, `Folder`, `WorkList`, `ListGroup` | Work organization; List is currently the closest existing project/list container. |
| `hierarchy.TaskListMembership` | Adds a task to extra Lists while retaining a home List. |
| `hierarchy.StatusOption`, `home.HomeTaskStatus` | List/Space statuses plus a Home workspace status contract. |
| `home.HomeTask` | Existing task; self-parent, user assignee M2M, `blocked_by` task M2M, due date, effort estimate, JSON tags/checklist. |
| `workspaces.AuditEvent` | Generic immutable audit record. |
| `home.HomeComment`, `HomeInboxItem`, `HomeMeeting` | Existing comments, personal Inbox items, workspace meetings. |

## Proposed logical ERD

```mermaid
erDiagram
  WORKSPACE ||--o{ TASK : contains
  WORKSPACE ||--|| TASK_SETTINGS : configures
  WORKSPACE ||--o{ WORK_CALENDAR : owns
  WORK_CALENDAR ||--o{ CALENDAR_RULE : defines
  WORK_CALENDAR ||--o{ CALENDAR_EXCEPTION : excludes
  USER ||--o{ TASK : creates
  TASK ||--o{ TASK_ASSIGNMENT : allocates
  USER ||--o{ TASK_ASSIGNMENT : performs
  TASK ||--o{ TASK_REVIEWER : reviews
  USER ||--o{ TASK_REVIEWER : assigned
  TASK ||--o{ CHECKPOINT : plans
  TASK ||--o{ PROGRESS_ENTRY : reports
  TASK ||--o{ PROGRESS_OVERRIDE : overrides
  TASK ||--o{ TASK_WORK_ITEM : decomposes
  TASK ||--o{ TASK_DEPENDENCY : predecessor
  TASK ||--o{ TASK_DEPENDENCY : successor
  TASK ||--o{ SCHEDULE_REVISION : forecasts
  TASK ||--o{ REVIEW_CYCLE : requests
  REVIEW_CYCLE ||--o{ REVIEW_DECISION : records
  TASK ||--o{ TIME_ENTRY : tracks
  TASK ||--o{ DEPLOYMENT_ATTEMPT : releases
  WORKSPACE ||--o{ AUDIT_EVENT : audits
  USER ||--o{ AUDIT_EVENT : acts
```

Names above describe proposed entities; actual Django naming should follow repo conventions and be settled in Phase 1 before migrations.

## Proposed tables and key fields

| Table | Core fields and constraints |
|---|---|
| `TaskWorkspaceSettings` | workspace PK/FK; checkpoint mode/default percentages; default calendar; default buffer; default approval/checkpoint policies; preferences/version. One row per workspace. |
| `TaskPriorityOption` / `TaskCategory` | Workspace-configurable option dictionaries where product policy requires; stable codes, display order, active/archive state and audit. Current priorities/task types remain valid defaults until migrated. |
| `WorkCalendar` | workspace FK; name/time zone; effective dates; active flag; version. Use one workspace default plus optional overrides if product requires. |
| `WorkCalendarRule` | calendar FK; weekday; work intervals (normalized rows rather than ambiguous JSON where practical). Check end > start; no overlapping intervals per day. |
| `WorkCalendarException` | calendar FK; date or UTC interval; holiday/nonworking/custom-hours kind; label. Unique calendar/date where one exception applies. |
| `HomeTask` extension | `planned_start_at`, `planned_duration_minutes`, baseline start/finish, forecast start/finish, actual start/finish, `calendar_id`, default inbound buffer minutes, remaining effort minutes, progress summary only if transactionally derived, plan version, optional `team_id` FK to canonical `workspaces.Team` (implemented). Keep existing `time_estimate_minutes` as estimated effort during migration; clarify/rename API field without data loss. |
| `TaskAssignment` | task FK, user FK, role=ASSIGNEE, allocated effort minutes or capacity percent, scheduled window, active/end timestamps, assigned_by. Unique active task/user/role; preserve removed assignment history. |
| `TaskReviewerAssignment` | task FK, user FK, sequence/position, active period, assigned_by. Reviewer remains distinct from assignee. Unique active task/user. |
| `TaskApprovalPolicy` | task or workspace default; mode ALL/ANY/QUORUM; quorum count; version; required flag. Check quorum within reviewer count when activated. |
| `TaskReviewCycle` | task FK, checkpoint/release stage, cycle number, policy snapshot, requested/closed timestamps, state. Preserve each resubmission cycle. |
| `TaskReviewDecision` | cycle FK, reviewer FK, decision APPROVED/CHANGES_REQUESTED, note/evidence reference, decided_at. Unique cycle/reviewer/decision sequence; never overwrite prior cycle decisions. |
| `TaskCheckpoint` | task FK, sequence, target_percent 1..100, target timestamp/offset, target work minutes, title/scope/evidence criteria, state, accepted_at. Unique task/sequence and task/target_percent. |
| `TaskProgressEntry` | task FK, checkpoint FK optional, actor FK, previous/new percent, update note, submitted/accepted time, evidence references, source; append-only. |
| `TaskProgressOverride` | task FK, calculated value snapshot, override value, reason, actor, created_at, superseded_at. Overrides require permission and a reason; calculated progress and prior override history remain available. |
| `TaskWorkItem` | task FK, title, weight basis, weight percent or planned effort, state/progress, acceptance criteria, sequence, parent item optional. Enforce total weight by service at plan activation. |
| `TaskDependency` | predecessor FK, successor FK, type (start FS; later SS/FF/SF), release condition COMPLETED/APPROVED/DEPLOYED, nullable buffer override minutes, active/version, created_by/created_at. Unique active edge. Check predecessor != successor; cycles are validated transactionally. Task-level inbound buffer remains on successor task. |
| `TaskScheduleRevision` | task FK, revision, baseline/forecast kind, old/new start/finish/duration, cause dependency/task/calendar, reason, actor, created_at. Unique task/revision. |
| `TaskTimeEntry` | task FK, user FK, start/end or duration, description, source TIMER/MANUAL, created_by, approved/billable fields only if required. Validate positive duration and workspace membership. |
| `TaskDeploymentAttempt` | task FK, environment, version, status, start/end, actor, result/URL/evidence, retry-of FK. Append-only attempts; final gate points to successful attempt. |
| `TaskDeploymentPolicy` | task/workspace policy for required deployment, environment, release condition and confirmation authority; snapshot the policy on an active task plan. |
| `TaskStatusHistory` | task FK, old/new status, actor, reason/source and timestamp; append-only. Preserve current generic audit event as a cross-module audit record. |
| `TaskAttachment` | task FK, uploader, storage reference, filename/content metadata, created_at; store file bytes in configured object storage, not in the relational row. |
| `TaskCustomFieldDefinition` / `TaskCustomFieldValue` | workspace/List-scoped schema and typed values; enforce field type, visibility, validation and workspace access. Avoid arbitrary unvalidated JSON as the long-term custom-field system. |
| `TaskSavedView` / `TaskViewFilter` | owner and optional shared scope, name, view type, pinned/order settings, validated filter/sort/group/column configuration and version. Keep personal view preferences separate from workspace-wide definitions. |
| `TaskNotificationPreference` | user/workspace/event preference only after event recipients and delivery channels are defined; do not create before outbox delivery semantics. |
| `TaskOutboxEvent` | transactionally committed event type, workspace, aggregate ID/version, payload, created/delivered timestamps and idempotency key; payload must avoid unnecessary private task text. |

The `workspaces` app is the source of truth for Team, TeamMembership and team-specific reporting hierarchy. Home stores only a nullable FK from HomeTask to that canonical Team and validates assignees/reviewers against active TeamMembership rows. Do not create duplicate Team or roster tables inside `home`. Per-person effort allocation, capacity reservations and workload snapshots remain future schema work.

## Relationship migration strategy

1. Keep the current `HomeTask.blocked_by` relation readable during transition.
2. Add `TaskDependency` table and backfill each existing M2M pair as a Finish-to-Start edge with no explicit lag and legacy release condition.
3. Compare counts, detect duplicates/cycles, and preserve UUID pairs. Do not remove the M2M until dual-read parity and rollback window are proven.
4. Add `TaskAssignment` rows from current `assignees` M2M; preserve the user IDs and mark source `LEGACY`. Then cut reads/writes over transactionally; only later remove M2M in a separate migration after data verification.
5. Add planned duration/start fields nullable. Existing due dates remain due dates; do not infer a false start or duration from `time_estimate_minutes`.
6. Add task/workspace defaults and checkpoints only when explicitly configured. Avoid fabricated historical checkpoint percentages.
7. All migrations additive and reversible where feasible; take a DB backup and measure row counts before destructive column removal.

## Indexes and constraints

- `HomeTask(workspace_id, status, due_at)` and `(workspace_id, planned_start_at, due_at)` for dashboards/schedule ranges.
- `TaskAssignment(user_id, active, task_id)` and `(task_id, active)` for My Tasks and task detail.
- `TaskCheckpoint(task_id, state, target_at)` and unique `(task_id, sequence)`.
- `TaskDependency(predecessor_id, active)` and `(successor_id, active)`; unique active edge.
- `TaskProgressEntry(task_id, created_at)`; `TaskReviewCycle(task_id, state)`; `TaskReviewDecision(cycle_id, reviewer_id)`.
- `TaskTimeEntry(task_id, user_id, started_at)` and workspace date query index through task join if reporting load needs it.
- Use check constraints for percent range, duration > 0, quorum > 0, and valid edge endpoints; application transaction validates cross-row conditions and acyclic graph.
- Keep tenant ID on high-volume history rows if it enables safe/fast scope filtering; validate it matches the referenced task in the service.

## Data semantics that need product approval

1. Are all task durations expressed in working hours/days or may they be elapsed duration?
2. Does 25% describe a checkpoint progress target, a weighted work slice, or a Scrum Sprint? This design defaults to checkpoints and explicitly distinguishes Scrum Sprints.
3. Is buffer a per-task default lag after every predecessor or a single reserve at the end of all prerequisites? The proposed model supports a task default with per-edge override and computes readiness as the maximum edge release time.
4. Does task `DONE` require reviewer acceptance, deployment success, both, or neither by default? Policy is configurable; default should not impose an undocumented gate.
5. How should parent progress be weighted when child effort estimates are absent?

6. Are checkpoint target offsets based on planned calendar working minutes (default in this design) or estimated person-effort minutes? Keep the two units separate; the request for a 10-day task suggests schedule offsets, while the prompt's 40-working-hour example is also consistent with that rule.
7. Should an assignee also be allowed to review the same task? Default recommendation: disallow self-approval and require reviewer independence unless a workspace owner explicitly changes policy.
8. Team assignment is optional. Team workload is currently an estimate from remaining task effort, dates and workspace availability; it does not reserve capacity or enforce a team-level allocation policy.

Related: [architecture](TASK_ARCHITECTURE.md), [API contracts](TASK_API_DESIGN.md), [flow guide](TASK_FLOW_GUIDE.md).
# Persistence implemented in the current task module

The running Django application currently persists these task-planning records (migrations through `home.0021_hometaskschedulerevision`): `HomeTask`, `HomeTaskStatus`, `HomeTaskDependency`, `HomeTaskScheduleRevision`, `HomeTaskDeploymentAttempt`, `HomeTaskCheckpoint`, `HomeTaskWorkItem`, `HomeTaskTimeEntry`, `HomeTaskTimer`, `HomeTaskProgressUpdate`, `HomeTaskReviewCycle`, `HomeTaskReviewDecision`, `HomeTaskFieldDefinition`, and `HomeTaskFieldValue`. Statuses carry a lifecycle category and color. Typed dependency edges carry relation, release condition and optional buffer; deployment attempts are manual outcome records and do not execute pipelines. Schedule revision rows preserve the original baseline and append plan or forecast snapshots. `HomeTaskTimer.user` is unique, enforcing one running timer per user; stopping it creates an immutable time entry. Review decisions are unique per reviewer and cycle. Field definitions are unique by workspace/name and each task has at most one value per field. Workspace calendar settings live on `Workspace`. Per-person capacity allocation and workload reservation tables remain target design, not implemented tables.

