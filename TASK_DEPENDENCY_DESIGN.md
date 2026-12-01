# Task dependency, readiness, and buffer design

## Current behavior

`HomeTask.blocked_by` remains a compatibility relation exposed as `dependency_ids`; typed `HomeTaskDependency` edges are authoritative for relation type, release condition, and optional per-edge buffer override. Existing edges were backfilled. The API limits candidates to visible tasks in the active workspace and rejects self-dependency/cycles. Start and direct completion transitions, manual progress updates, weighted work-item completion, and review requests enforce predecessor release conditions and buffer readiness. `progress_percent` is read-only on the task resource; progress changes must go through the audited progress-update or weighted-work-item endpoints. `HomeTaskDeploymentAttempt` stores append-only deployment outcomes. Readiness and forecast finish are derived from current predecessor state, latest approval/deployment outcome, and the successor's working calendar. A failed later release after work has started is surfaced as `CONFLICT` rather than silently erasing progress.

## Proposed semantics

- Edge direction is explicit: **predecessor blocks successor**.
- First release type: **Finish-to-Start (FS)**. Successor is not start-ready until every required predecessor satisfies the edge release condition.
- Initial release conditions: `PREDECESSOR_COMPLETE`; reserve `PREDECESSOR_APPROVED` and `PREDECESSOR_DEPLOYED` for configured workflows.
- Current status is user/business state. Readiness is a derived server-owned state (`READY`, `WAITING_DEPENDENCY`, `WAITING_BUFFER`, `CONFLICT`) with blocker IDs, next eligible time and explanation. A UI `Blocked` badge may represent `WAITING_DEPENDENCY`; a separate “Buffer”/“Handoff” state represents the period after release condition has passed but before buffer expires. API rejects incompatible manual transitions rather than trusting the label.
- Dependency cycles are prohibited. Phase 1 does not enable a user override that silently bypasses the graph; any future override must require explicit permission, reason and audit.

## Buffer rule

Each task may have a default inbound buffer; each edge may override it. The default belongs to the successor because it represents its preparation/handoff allowance. Effective edge lag is:

```text
effective_lag(edge) = edge.buffer_override if set else successor.default_buffer
edge_release_at = schedule_after(predecessor.release_at, effective_lag, successor.calendar)
successor_earliest_start = max(edge_release_at for each required predecessor)
```

For a positive buffer, begin accumulating minutes at the **next working interval after the release event**. Thus, if deployment succeeds Monday at 4 PM, the next shift is Tuesday at 9 AM, and the buffer is 4 working hours, the task becomes eligible Tuesday at 1 PM. A zero buffer makes the task eligible at the release timestamp. `schedule_after` then adds working time and skips configured nonworking intervals/holidays. Buffer is schedule lag, not assignee effort. Parallel prerequisites use the maximum edge eligibility time, not sum of buffers. A separate explicit contingency reserve could be added later; do not conflate schedule lag with slack/critical-path float.

Define the inclusive boundary in UX: if a predecessor completes at end of Day 12 and buffer is two full intervening workdays, the successor is scheduled at the start of Day 15. The API stores a duration unit/working calendar reference so “2 days” cannot ambiguously mean 48 elapsed hours.

## Completion and blocker policy

1. Create task with pending dependencies: readiness `WAITING_DEPENDENCY`; show predecessors and release condition. It may be planned but cannot start/progress beyond policy.
2. Attempted start/status/progress while dependency-waiting or buffer-waiting: return `409 TASK_BLOCKED_BY_DEPENDENCY` or `409 TASK_BUFFER_NOT_ELAPSED` with blocker/eligible-time details; UI offers open predecessor/request authorized override if policy permits.
3. On a valid predecessor completion/review/deployment event: determine release time, enter `WAITING_BUFFER` when positive lag applies, otherwise `READY`; schedule the buffer expiration and write schedule revision/outbox event.
4. At buffer expiration, recalculate readiness (all mandatory predecessor conditions must still hold) and transition to `READY` once, idempotently.
5. If a predecessor is reopened/revoked or deployment fails, re-evaluate successor readiness. Do not delete successor progress; flag active work as a planning conflict for a human.
6. Completion of a task with downstream successors is allowed; its release event is generated exactly once per workflow transition.
7. Reviewer/deployment policy is evaluated before the predecessor satisfies an edge configured with those release conditions.

## Propagation algorithm

1. Lock/version the workspace dependency graph for writes.
2. Validate all edge endpoints belong to the active workspace and the actor may edit both ends.
3. Build candidate graph and run cycle detection; reject with readable cycle path before writes.
4. Persist edge changes transactionally and calculate descendants in topological order.
5. For each task, compute the latest release time across required predecessor edges, plus effective lag, using the target's calendar.
6. Compute forecast end from successor planned working duration; preserve baseline dates.
7. If successor is untouched/unstarted, update forecast; if it has actual work or a manual date override, create a conflict proposal rather than silently moving it.
8. Persist schedule revision, audit record, and idempotent outbox events in the same transaction.

For large graphs, bound descendants per synchronous transaction; if asynchronous propagation is later required, use an outbox + idempotent job and expose `RECALCULATING` state. No background queue exists in current settings.

## Invariants

- No self-edge or cycle.
- Every edge has endpoints in the same workspace and visible/authorized by the actor.
- A hidden/private task ID must not leak through error messages.
- A task cannot progress/start/complete contrary to its release condition unless an explicit, permission-checked override is recorded.
- Buffer accrual/consumption uses the successor calendar; positive lag does not accrue before the next working interval following release. Store configured buffer, elapsed/consumed buffer, eligibility and actual start for reporting.
- Any forecast recalculation preserves the baseline and previous revision.
- Task duration is working duration; effort is person effort; lag/buffer is dependency schedule time; all are distinct.
- Repeated event delivery is idempotent and never duplicates notification, schedule revision, approval decision, or release event.

## Implemented coverage and remaining propagation work

The current API exposes `GET/POST/DELETE /tasks/{id}/dependency-edges/` and `GET/POST /tasks/{id}/deployments/`. Start attempts return HTTP 409 for dependency and buffer gates. Positive buffers use the successor workspace calendar; zero buffer releases immediately at the source event time. Latest review/deployment state is used, so a subsequently failed attempt or newer unapproved review revokes the gate. The detail UI can configure edge release condition and buffer override, view deployment history, and (for workspace owners/admins) record a manual result. This manual record does not execute a deploy pipeline.

Still open: forecast revision/baseline persistence, downstream topological propagation, impacted-successor preview and confirmation, automated release jobs/outbox, concurrent graph-write tests, and complete permission matrix. The current `forecast_end_at` is a read-time calculation, not a persisted forecast revision.

## Required tests in the later implementation phase

- Single FS predecessor; multiple predecessors where one is late; default and edge override buffers; holidays/weekend skipping; time-zone/DST boundary; predecessor early/late date moves; task without duration; successor already started; reopened predecessor; approval/deployment release condition; unauthorized/private cross-workspace edge; self/cycle; concurrent graph edit; nested descendants; rollback after scheduling error; idempotent duplicate event.

Related: [flow guide](TASK_FLOW_GUIDE.md), [database design](TASK_DATABASE_DESIGN.md), [API design](TASK_API_DESIGN.md).
