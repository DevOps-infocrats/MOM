# Task architecture design

## Current baseline

- **Frontend:** React + TypeScript + Vite; React Router; TanStack Query; Axios HTTP client; feature folders under `frontend/src/features`.
- **Backend:** Django 5.2 + Django REST Framework; app modules `authentication`, `workspaces`, `hierarchy`, and `home`; JWT authentication.
- **Database:** PostgreSQL, Django ORM/migrations.
- **Tenant context:** active workspace membership resolved by `X-Workspace-ID` (`active_workspace_for`). Task queries also apply `visible_task_filter` for private hierarchy visibility.
- **Team/background services:** no Team Django app, Celery/Redis worker, or Channels/WebSocket dependency was found in the current source/settings. Do not assume they exist.

## Proposed modular shape (no code changes yet)

Keep `home` as the task domain boundary initially because current HomeTask and routes are there. Add internal modules under `backend/apps/home` only when each phase is approved:

```text
backend/apps/home/
  api/                 # DRF serializers/viewsets, versioned request/response contracts
  domain/              # task transitions, assignments, review policy, dependency rules
  scheduling/          # calendar, duration arithmetic, forecast/revisions
  progress/            # checkpoint plans, updates, weighted rollups
   integrations/        # Inbox/outbox and adapters over canonical workspace modules
  models.py            # current records; proposed records can later split by Django app
  migrations/
  tests/
frontend/src/features/tasks/
  api/                 # task and plan API clients/contracts
  components/          # TaskRow, TaskDetailsDrawer, AssigneePicker, ProgressBar
  hooks/               # query/mutation hooks, workspace-aware invalidation
  pages/               # MyTasks, AssignedToMe, AllTasks
  views/               # List, Board, Table, Calendar, Timeline, Gantt, Workload
  planning/            # task plan wizard and preview
  styles/
```

The existing app can be refactored gradually. Do not move or rewrite all of `WorkspaceHome` as unrelated cleanup. Extract only domain-safe components with regression coverage and route the existing Home wrapper to feature-owned page modules.

## Service boundaries

| Service | Owns | Must not own |
|---|---|---|
| Task application service | Create/update/archive, hierarchy, field validation, state transitions, transactional audit. | Browser layout or ad hoc date arithmetic. |
| Assignment service | Active workspace/team membership validation; multiple assignees/reviewers and review policy. | Per-person effort allocations and assignment history are not yet stored. |
| Scheduling service | Workspace calendar/time zone, duration arithmetic, baseline/forecast, dependency impact and conflict proposal. | Editing task records outside an atomic workflow command. |
| Dependency service | Typed edges, cycle validation, readiness conditions, topological propagation. | Treating a relationship link as permission to complete blocked work. |
| Progress service | Checkpoint plans, evidence submissions, accepted progress, weighted rollups, history. | Using elapsed time or status as a fake percentage. |
| Review/deployment services | Policy evaluation and immutable decisions/attempts. | Editing assignee records to represent a reviewer. |
| Team integration | Resolve canonical teams, members and team reporting hierarchy from `workspaces`; compute current task load from Home tasks and workspace calendar settings. | Duplicate Team/roster storage in Home; capacity booking is not implemented. |

## Request/event flow

```mermaid
flowchart LR
  UI[My Tasks / task views] --> API[Authenticated DRF API]
  API --> TENANT[Workspace + hierarchy access]
  TENANT --> APP[Task application services]
  APP --> TX[(PostgreSQL transaction)]
  APP --> SCHED[Schedule / dependency / progress services]
  SCHED --> TX
  TX --> AUDIT[AuditEvent + typed history]
  TX --> OUTBOX[Transactional event/outbox, proposed]
  OUTBOX --> INBOX[Home Inbox/notifications, later integration]
   TEAM[Workspace Teams API] --> ADAPTER[Team integration]
  ADAPTER --> APP
  TX --> READ[Shared task read/query services]
  READ --> VIEWS[List / Board / Table / Calendar / Gantt / Workload]
```

Keep business rules in application/domain services. DRF serializers validate shape and resolve authorized references; viewsets delegate commands. Every view reads the same canonical task records and uses the same workspace visibility and status logic.

## Cross-module contracts

- **Workspace/Identity:** canonical `User`, `WorkspaceMembership`, workspace ID header and access grants remain authoritative.
- **Hierarchy:** current `Space`, `Folder`, `WorkList`, `ListGroup`, `TaskListMembership`, and `StatusOption` are reused. If stakeholders mean Project differently from a List, decide before adding a Project entity.
- **Inbox:** emit task/review/dependency events through an outbox; notification delivery is not currently implemented as a reliable event bus. Existing `HomeInboxItem` can be a presentation target only after idempotency and recipient rules are designed.
- **Overview/Reports:** query persisted task/checkpoint/time/schedule records; do not duplicate progress or workload formulas in Overview components.
- **Calendar:** use task planned dates and checkpoint events. Existing HomeMeeting is a separate entity; a future external-calendar integration is not present.
- **Team:** the workspace Team API supplies canonical team/member choices and manager relationships. Tasks stores a nullable Team reference and task assignees/reviewers, not a second hierarchy. Active members of a linked team can discover its tasks through the shared task visibility rule; List scope continues to govern edits. Workload capacity is currently derived and informational.

## Execution and consistency

1. Use a DB transaction for each planning command and for graph changes + schedule revisions + audit/outbox rows.
2. Serialize dependency graph edits for a workspace (workspace row lock or graph version/advisory lock), re-run cycle detection under that lock, and persist atomically.
3. Persist baseline separately from forecast. Recompute downstream tasks in topological order and create one schedule revision per recalculation run.
4. Use optimistic versions/ETags for plan and task edits so a concurrent reviewer or planner does not overwrite newer state.
5. Recalculate derived current progress/workload from authoritative history or a clearly defined materialized summary updated transactionally.
6. Start with synchronous bounded propagation. Add a worker/outbox delivery only after a real background-job runtime is selected; write idempotent handlers before enabling asynchronous delivery.

## Security and operability

- All endpoints use authentication and active workspace resolution; every referenced task, person, team, list, reviewer and predecessor is scoped to an authorized workspace/scope.
- Apply least-privilege permissions per action: view, edit plan, allocate, submit progress, review, approve, deploy, configure calendar/status.
- Write actor, source, timestamp, prior/new values, reason and correlation ID for important transitions.
- Avoid logging descriptions, private comments, tokens, or unnecessary personal data in diagnostic logs.
- Use PostgreSQL constraints and indexes; profile real query counts for dashboard cards and nested task read shapes.

Related: [database design](TASK_DATABASE_DESIGN.md), [API design](TASK_API_DESIGN.md), [dependency design](TASK_DEPENDENCY_DESIGN.md), [flow guide](TASK_FLOW_GUIDE.md).
