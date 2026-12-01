# Task API design

**Status:** this is the proposed surface plus the implemented slice documented below. Task schedule history is currently available through `GET /api/v1/home/tasks/{id}/schedule-revisions/`.

## Existing API surface

Mounted at `/api/v1/home/` with JWT authentication and `X-Workspace-ID` tenant context:

| Endpoint | Current behavior |
|---|---|
| `GET/POST /tasks/` | List visible active workspace tasks / create task owned by the caller. Serializer supports existing task fields, assignees, dependency IDs, List/group, tags/checklist, subtasks. |
| `GET/PATCH/DELETE /tasks/{id}/` | Read/update/soft archive a visible task. Update requires edit access. Status completion timestamp is updated; dependency completion gates are not enforced. |
| `POST /tasks/{id}/subtasks/` | Create a child in parent's workspace/List/group. |
| `POST /tasks/{id}/add-to-list/`, `/remove-from-list/` | Add/remove multi-List membership with write permission checks. |
| `GET/POST /task-statuses/`, `PATCH/DELETE /task-statuses/{id}/` | Workspace statuses; configuration mutations require owner/admin. |
| `GET /overview/` | Workspace-scoped summary counts, recent tasks/meetings, task statuses. |
| `GET/POST /comments/`, task-specific read/resolve actions | Existing task comments and assigned comment flows. |
| `/inbox/`, `/meetings/`, `/posts/` | Existing adjacent Home resources. |

## Proposed API contracts by phase

Reuse `/home/tasks/` and `/home/tasks/{id}/` for core task reads/writes. Put planning transitions in explicit actions/services so generic PATCH cannot bypass rules.

### Plan preview and activation

- `POST /api/v1/home/task-plans/preview/`: validate proposed task, work calendar, duration/start, checkpoint settings, dependency edges, buffer, allocation, reviewer policy; return computed dates, checkpoints, critical conflicts, workload warnings. Does not persist.
- `POST /api/v1/home/tasks/`: create a draft or active task with a validated plan in one transaction; response includes canonical task and plan/version.
- `POST /api/v1/home/tasks/{id}/activate/`: snapshot baseline and activate only if required configuration is complete.
- `GET /api/v1/home/tasks/{id}/plan/`: current baseline, forecast, checkpoint schedule, dependencies and warnings.
- `PATCH /api/v1/home/tasks/{id}/plan/`: planner-authorized update with `If-Match`/version; creates a revision and recalculates impacted successors.

### Assignees and reviewers

- `GET/PUT /tasks/{id}/assignments/`: read or replace active assignee allocations. Each entry `{user_id, role, allocation_percent, estimated_effort_minutes, starts_at, ends_at}`; the backend validates workspace/team membership and allocation totals/policy.
- `GET/PUT /tasks/{id}/reviewers/`: configure any number of active reviewers, their order/role, and the review policy (`ALL`, `ANY`, or quorum). Assignees and reviewers are separate roles; a person may hold both only if workspace policy permits it. Preserve ended assignments and review-cycle history.
- `DELETE /tasks/{id}/assignments/{assignment_id}/`: end assignment (preserve its historical row), audit reason; not hard delete.
- `GET /tasks/{id}/review-cycles/`, `POST /tasks/{id}/review-cycles/`: request/resubmit a review cycle after a checkpoint is submitted.
- `POST /review-cycles/{id}/decisions/`: reviewer decision (`APPROVED`/`CHANGES_REQUESTED`) with note; server checks actor is an active assigned reviewer and cycle remains open.

### Checkpoints and progress

- `GET/PUT /tasks/{id}/checkpoint-plan/`: read/configure interval/custom percentage plan, targets and acceptance criteria. Plan changes create a revision.
- `GET/POST /tasks/{id}/checkpoints/`: list or append checkpoints; no silent replacement of an accepted checkpoint.
- `POST /tasks/{id}/progress-entries/`: submit `{checkpoint_id?, percent, work_item_ids?, actual_minutes?, note, evidence[]}`; server validates range, policy, actor assignment, checkpoint order, and records history.
- `GET /tasks/{id}/progress-entries/`: paginated audit history, visibility checked.
- `GET/POST /tasks/{id}/time-entries/`: manual or timer entries; maintain actor, duration, date/time, source and edit history.

### Dependencies and scheduling

- `GET/PUT /tasks/{id}/dependencies/`: return or replace edge set. Edge `{predecessor_id, type, release_condition, buffer_minutes_override?}`; validates tenant, visibility, cycle, permissions, and schedule impact.
- `POST /tasks/{id}/dependencies/preview/`: explain earliest successor readiness and downstream forecast changes before confirmation.
- `GET /schedule/calendars/`, `GET/POST /schedule/calendars/{id}/exceptions/`, `GET/PATCH /workspaces/{id}/task-settings/`: manage schedule config under workspace admin permission.
- `GET /workload/summary/?from=&to=&team_id=&user_id=`: team/person capacity and allocated effort. Team fields stay optional until canonical Team API exists.
- `GET /my-tasks/summary/` or a composed dashboard endpoint: My Work, Assigned to me, agenda, recents and card summaries, all reusing shared permission/query rules; avoid one API request per card.
- `GET/POST/PATCH/DELETE /task-views/`: saved personal/shared view configuration (view type, columns, filters, sort/group, pin/order and version), after scope/permission validation.
- `GET/POST/PATCH/DELETE /custom-field-definitions/` and task custom-field value actions: typed field metadata and task values, with validation against field definition and scope.
- `GET/POST /tasks/{id}/attachments/` and `DELETE /tasks/{id}/attachments/{attachment_id}/`: metadata plus storage-provider reference; upload URL/signing follows the chosen object storage and must enforce task scope.
- `GET /tasks/calendar/`, `/tasks/timeline/`, `/tasks/workload/`, and `/tasks/reports/`: bounded, filterable query APIs; they return the canonical tasks and derived aggregates, not separate view-specific state.

## Common contract requirements

- Use stable UUIDs; timestamps ISO-8601 UTC with explicit workspace time-zone in schedule responses.
- Preserve DRF error shape `{field: [message]}` for validation; add stable machine-readable `code` for blocked/conflict/cycle/quorum errors.
- Suggested codes: `TASK_DEPENDENCY_CYCLE`, `TASK_BLOCKED_BY_DEPENDENCY`, `TASK_REVIEW_REQUIRED`, `TASK_DEPLOYMENT_REQUIRED`, `SCHEDULE_CONFLICT`, `ALLOCATION_OVER_CAPACITY`, `PLAN_VERSION_CONFLICT`.
- Use `400` for malformed/invalid plan, `401` unauthenticated, `403` permission/membership denied, `404` invisible/missing object (avoid revealing private records), `409` concurrent version or state conflict, `422` domain policy violation only if adopted consistently, `429` only via configured throttling.
- Every mutation scopes task and every foreign reference to the active workspace and private hierarchy visibility.
- Require idempotency keys for retryable create/decision/deployment commands where duplicate side effects are possible.
- Use optimistic concurrency (`If-Match` or explicit plan version) for task/plan mutations that could overwrite another user's update.
- Include actor, reason, affected task IDs, old/new schedule, version, and audit correlation in successful state-change response when useful.
- List endpoints need pagination/filter/order bounds; do not return recursively unbounded full task trees in dashboard calls.

## Event integration contract

Domain services write typed audit + outbox rows in the same transaction: task created/assigned, checkpoint due/submitted/accepted, review requested/decided, dependency blocked/unblocked, schedule forecast changed, deployment succeeded/failed. An idempotent dispatcher can later create Inbox records and reminders. Current code has no worker/outbox; do not promise asynchronous notification delivery until one is selected and tested.

Related: [database design](TASK_DATABASE_DESIGN.md), [architecture](TASK_ARCHITECTURE.md), [dependency design](TASK_DEPENDENCY_DESIGN.md).
# Implemented slice (current)

The following task-detail endpoints are implemented in the current application. They are a subset of the proposed API below. Typed dependency edges and manual deployment outcome records now exist; scheduling preview, workload allocation, automated pipeline integration and capacity-based activation gates remain design-only.

- `GET/POST /api/v1/home/tasks/{id}/timer/`: read the caller's active timer or start one. A caller may have only one active timer at a time.
- `DELETE /api/v1/home/tasks/{id}/timer/`: stop the active timer for that task and create a time-entry record using elapsed minutes rounded up.
- `GET/POST /api/v1/home/task-fields/`: list or define workspace-wide typed task fields (`TEXT`, `NUMBER`, `DATE`, `DROPDOWN`, `CHECKBOX`). Updates/deletion require an owner or admin.
- `GET/POST /api/v1/home/tasks/{id}/custom-fields/`: read field definitions with this task's values or validate and upsert a typed value.
- `GET/POST /api/v1/home/tasks/{id}/time-entries/`, `checkpoints/`, `progress-updates/`, `work-items/`, and `reviews/`.
- `POST /api/v1/home/tasks/{id}/work-plan/generate/` accepts `slice_percent` (1–100) and an optional paired `start_date`/`end_date`. It atomically creates weighted work slices summing to 100%; target timestamps follow the task's planned working duration and workspace calendar when available. It refuses to replace an existing plan or convert nonzero manual progress. Completion still flows through the individual work-item endpoint so progress history and dependency gates remain authoritative.
- `PATCH /api/v1/home/tasks/{id}/checkpoints/` updates a checkpoint target date while preserving its unique task order and target percentage.
- `POST /api/v1/home/tasks/{id}/review-cycles/{cycle_id}/decision/`: record an authorized reviewer decision and close the cycle when its ANY/ALL/QUORUM rule is met.
- `GET/POST /api/v1/home/tasks/{id}/dependency-edges/` and `DELETE .../{edge_id}/`: manage typed FS dependencies with COMPLETE/APPROVED/DEPLOYED release conditions and an optional edge buffer. Start/direct completion transitions, progress changes, weighted work-item completion, and review requests are rejected with HTTP 409 while release conditions or buffers remain unmet. `progress_percent` is read-only on the task resource so history and weighted plans remain authoritative.
- `GET/POST /api/v1/home/tasks/{id}/deployments/`: read or append a manual deployment outcome (owner/admin only). These records can release a dependency configured for `DEPLOYED`; they do not run or verify a CI/CD pipeline.
- `GET /api/v1/home/tasks/{id}/schedule-revisions/`: list baseline, plan-change, and forecast snapshots for a visible task. Revision records are append-only and include the changed plan inputs, buffer, forecast start/finish, cause, actor, and timestamp.

