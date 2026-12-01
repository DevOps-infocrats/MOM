# Task module audit

> Historical baseline: this file records the Home/task audit before the Teams module and task-to-team integration were implemented. For current delivery status, see [the phase tracker](TASK_IMPLEMENTATION_TRACKER.md) and [project roadmap](docs/roadmap_status.md).

**Audit status:** Phase 0 review draft, based on the current repository and the connected ClickUp workspace on 27 November 2026. **No task feature implementation is started by this audit.**

## Executive summary

The application already has a functioning task foundation: workspace-scoped tasks, Lists and nested hierarchy, custom statuses, priorities, multiple assignees, subtasks, task-to-task dependency links, time estimates, checklists, tags, comments, soft archive, and a Home My Tasks dashboard. The current dashboard is a useful starting point, but it is not yet the complete planning and execution flow requested here.

The requested capabilities that are not currently implemented include working calendars and planned duration, schedule baselines/forecasts, configurable percentage checkpoints, recorded progress history, weighted progress, actual time entries, per-person allocation, reviewer assignments and approval cycles, dependency readiness enforcement, dependency lag/buffers, automatic downstream rescheduling, deployment gates/history, team hierarchy, workload capacity, and advanced timeline/Gantt/reporting views.

The existing `dependency_ids` relation records which tasks block another task and rejects a detected cycle during serializer validation. The current API does **not** automatically set a task to blocked, prevent it from progressing/completing, schedule it after its predecessors, or add buffer time. Those behaviors must be implemented in a transactional scheduling/workflow service, not assumed from the existing relationship.

## Current application evidence

### Home navigation and related module audit

The Home navigation currently routes Overview, Inbox, Replies, Assigned Comments, Posts, Meetings, My Tasks, Spaces, and People. The rail also shows Spaces, Chat, Planner, AI, Teams, Docs, More and Help; several of these controls explicitly display “coming soon” behavior rather than opening implemented modules. The My Tasks shortcuts route to Assigned to me, Today & Overdue and Personal List filters, but these are query filters over the current task list rather than separate backed domain features. The workspace shell has collapsible navigation and a local light/dark preference. These findings matter because task design should integrate with the existing shell and not imply the future Team/Chat/Docs/Planner modules already exist.

The current task record can be linked to an existing `WorkList` and `ListGroup`, and hierarchy provides Space/Folder/List/Group plus private-scope access. There is no distinct Project entity or Team app among installed backend apps. Reuse existing hierarchy and membership records; let a product decision clarify what “Project” means before adding a new canonical entity.

| Area | Existing implementation | Material gap for requested flow |
|---|---|---|
| Frontend | React 19, TypeScript, Vite, React Router, TanStack Query, Lucide, CSS modules/global CSS; `/workspace/*` loads `WorkspaceHome`. | `WorkspaceHome` is a large multi-page component; task composer/editing logic is inline. No reusable task detail workspace, planning wizard, work calendar editor, Gantt engine, or workload planner. |
| Home My Tasks | `MyTasksDashboard.tsx` renders Recents, Agenda, My Work tabs, and Assigned to me. Cards can be shown/hidden via local storage. It calls task, meeting, Space, and List APIs. | Card preferences are local to one browser; no server-saved/shared configuration, drag reordering, or resizing. Recents only uses loaded tasks. Agenda uses due dates and workspace meetings, not a full calendar integration. |
| Existing task views | `/workspace/my-tasks?view=all` keeps a basic List, Board, and month Calendar plus create/status controls. | No Table, Timeline, Gantt, workload, saved views, filters engine, bulk actions, or progress/checkpoint column. |
| Task composer | Inline form captures title, description, status, priority, task type, due date, estimate in minutes, tags, checklist, dependencies, and “assign to me”. Edit modal captures description, priority, task type, due date, estimate, tags, checklist, member assignees, and dependencies. | Not a structured create/plan/review flow. No start date, planned duration, working calendar, buffer, team, reviewer, per-assignee effort, checkpoint plan, release conditions, deployment, or plan preview. |
| API | Django REST Framework routers in `apps.home`; JWT `IsAuthenticated`; workspace is selected by `X-Workspace-ID` through `active_workspace_for`. | No dedicated planning, schedule, checkpoint, progress, review, allocation, or deployment endpoints/services. |
| Task model | `HomeTask`: workspace, owner, optional home List/group, title/description, status, priority, type, due date, `time_estimate_minutes`, JSON tags/checklist, self M2M `blocked_by`, M2M assignees, optional parent, completion/archive timestamps. | No planned start, planned duration, schedule version/baseline, actual effort/time entries, percentage progress, checkpoint records, team relation, reviewer relation, or buffer fields. `time_estimate_minutes` is effort/estimate, not elapsed calendar duration. |
| Hierarchy | `Workspace → Space → Folder → WorkList → ListGroup`; task can have a home List and membership in additional Lists. Scope visibility/access grants are implemented. | There is no Project model: a project-like unit must currently be a List or another existing hierarchy concept. Do not introduce a duplicate project concept without a product decision. |
| Identity and allocation | Custom `authentication.User`; `WorkspaceMembership` has OWNER/ADMIN/MEMBER and ACTIVE/SUSPENDED. Task assignees can be multiple active workspace members. | No task assignment role, allocation percentage/person-hours, reviewer/approver role, capacity profile, or team/team-member model. Workspace role is not the future team hierarchy. |
| Dependencies | `blocked_by` is a directed self-referential M2M. Serializer limits candidates to visible tasks in active workspace, rejects self/cycles on update. | No edge metadata (type, release rule, lag, override buffer); no runtime blocking or automatic readiness/rescheduling; a status can currently be changed independently of dependency completion. |
| Audit/security | Workspace `AuditEvent` captures task created/updated/archived and actor metadata. Visibility checks combine active workspace and hierarchy access. | No durable domain history for checkpoint edits, schedule revisions, assignment changes, approvals, progress reports, or dependency-triggered changes. Audit event is not a substitute for typed workflow records. |
| Background work | Settings/repository show no Celery, Redis, Django Channels, or task scheduler configuration. | Recalculation can initially run synchronously in a transaction. Notifications and long-running recalculations need a transactional outbox/job worker once the existing infrastructure is selected. |
| Database | PostgreSQL configured in Django; migrations live per app. Home migration history currently ends at `0008_hometask_work_group_hometask_work_list`. | All new persistence must use additive Django migrations and data-preserving backfill for the current dependency M2M. |

### Backend/API and integration detail

- Home routes are DRF router resources for tasks, task statuses, inbox, posts, meetings and comments, plus `/overview/`. Authentication is `IsAuthenticated`; workspace context comes from validated `X-Workspace-ID` membership. Task reads additionally apply private hierarchy visibility.
- Task create/update/archive writes a generic Workspace `AuditEvent`. Task updates check edit access; status completion timestamp is managed on update. The current API has no optimistic plan version or atomic planning command, and generic status updates do not enforce dependency readiness.
- Dependency candidates are scoped to visible active tasks in the selected workspace and serializer validation rejects self/cycle references during update. Since cycle validation runs before saving through serializer validation, concurrent edge updates need a later serialized graph-write rule.
- `HomeInboxItem` and assigned `HomeComment` exist, but no reliable outbox/worker or task-event notification dispatch was found. Inbox is not yet an integrated notification pipeline for task lifecycle events.
- Existing backend test coverage is concentrated in `backend/apps/home/tests.py`; frontend tests include `MyTasksDashboard.test.tsx` and `WorkspaceHome.test.tsx`. The later implementation phases must add domain/service/API/browser-level coverage for the new schedule, progress, approval and graph invariants; no test was run as part of this documentation-only audit.
- Existing task attachments, custom task-field definitions/values, saved view persistence and activity history are not present as dedicated records in `HomeTask` or adjacent Home models. Comments and the generic audit log are not substitutes for those product capabilities.

## Live ClickUp My Tasks observations

The connected workspace shows **Home → My Tasks** as a configurable card canvas, not a single task table. The live page includes Recents, Agenda, My Work (`To Do`, `Done`, `Delegated`), Assigned to me, Personal List, Assigned comments, Priorities, and AI StandUp. The Home sidebar also exposes `Assigned to me`, `Today & Overdue`, and `Personal List` under My Tasks. The live Assigned to me page provides status grouping, subtask display options, filters, a closed-task toggle, search, task actions, and configurable columns.

Official ClickUp documentation corroborates card add/hide/reorder/resize and the card inventory ([My Tasks page](https://help.clickup.com/hc/en-us/articles/18944788880791-My-Tasks-page-formerly-Home)), plus filters, grouping, subtasks, closed tasks, and task actions on Assigned to me ([Assigned to me card](https://help.clickup.com/hc/en-us/articles/17890219292823-Use-the-Assigned-to-me-card-in-My-Tasks)). The user's project-specific sprint checkpoints, reviewer approval rules, and task buffers are additional workflow capabilities, not claims about native ClickUp My Tasks cards.

## ClickUp concept mapping

| ClickUp concept/evidence | How this project should use it | Custom extension required |
|---|---|---|
| My Tasks is a configurable canvas of cards; Assigned to me is due-date-oriented. | Keep My Tasks as a personal execution surface and retain an Assigned to me view with grouping, task actions, filters, and closed/subtask controls. | Persist preferences and expose progress/checkpoints/blockers without turning the page into an uncustomizable dense report. |
| ClickUp time estimates represent expected work effort and can feed Workload. | Keep estimated effort/person-hours separate from planned duration and actual recorded time. | Add scheduled working duration, per-day workload allocation, actual entries, capacity. |
| ClickUp Sprint Points estimate effort and can be distributed by assignee. | Optionally support points later as an effort unit. | A 25/50/75/100% task plan should be named **progress checkpoints** (or work slices); it is not an Agile Sprint object. |
| ClickUp scheduling can use duration, dates, working days, and dependency rescheduling. | Adopt working-calendar scheduling, dependency edges, and traceable downstream date updates. | User-configured lag/buffer and hard readiness/approval gates require project-specific rules. |
| ClickUp's progress bar for subtasks is a completion rollup. | Show child completion as one progress signal. | Also support a distinct, audited weighted-work percentage; do not infer work completion from calendar time or status alone. |

Sources: [ClickUp scheduling](https://help.clickup.com/hc/en-us/articles/29661121592087-Intro-to-scheduling), [dependency rescheduling](https://help.clickup.com/hc/en-us/articles/6304547785367-Rescheduling-dependencies), [Sprint Points](https://help.clickup.com/hc/en-us/articles/6303883602327-Use-Sprint-Points), [time estimates](https://help.clickup.com/hc/en-us/articles/7257011414807-See-time-estimates-in-tasks-views-and-Dashboard-cards), [subtask progress](https://help.clickup.com/hc/en-us/articles/29665922829335-Work-with-subtasks-from-tasks).

## Security and data integrity findings

- Keep all reads/writes under authenticated workspace context; do not trust a client-supplied workspace/team/member identifier without re-validating membership.
- Assignment and reviewer candidates must be active workspace members and later must be authorized team members for the selected team.
- Preserve task, assignment, reviewer, progress, schedule, approval, dependency, and deployment history. Prefer soft removal/end timestamps over hard deletes for workflow records.
- Status changes, dependency graph edits, progress updates, approval decisions, and schedule propagation must run through domain services and transactions. Views must not bypass them.
- Avoid setting `DONE` from an elapsed-time calculation. Completion should be a human/automation event governed by required checklist, dependency, approval, and deployment gates.
- Potential issue to re-check in Phase 1: current task dependency cycle validation runs in serializer validation without serializing concurrent graph edits. The new dependency service should lock/version the workspace graph while validating and persisting.

## Cross-module dependency map

```mermaid
flowchart LR
  AUTH[Authentication / User] -->|identity and active membership| TASK[Home Tasks]
  WS[Workspace] -->|tenant scope and roles| TASK
  HIER[Spaces / Folders / Lists / Groups / statuses / access grants] -->|work location and visibility| TASK
  TASK -->|counts and derived metrics| OVER[Home Overview / Reports]
  TASK -->|planned dates and checkpoints| CAL[Agenda / Calendar]
  TASK -->|future event delivery via outbox| INBOX[Home Inbox / Notifications]
  TEAM[Future Team module] -->|canonical hierarchy / members / capacity| ADAPTER[Team integration boundary]
  ADAPTER --> TASK
  TASK -->|per-person allocations| LOAD[Workload / Gantt / Timeline]
  TASK -->|audit metadata| AUDIT[Workspace AuditEvent]
```

The arrows are proposed contracts, not claims of current integrations. Existing live connections are workspace/authentication, hierarchy/scope access, audit events, and Home page queries for task/agenda/overview data. Team, reports, reliable inbox notifications, workload capacity and schedule-driven calendar events need implementation.

## Risk assessment

| Risk | Why it matters | Mitigation / decision gate |
|---|---|---|
| Duration, person effort and progress are conflated | A 10-day task can have several people and far fewer/more effort hours; percentage would become misleading. | Store scheduled working minutes, estimated/actual person-minutes, remaining effort, and progress separately; label each clearly. |
| Calendar and timezone edge cases | Weekends, shifts, holidays, daylight-saving changes and handoff boundaries can move target dates. | One backend scheduling engine, calendar fixtures and explicit timezone/buffer boundary rules. |
| Dependency graph races or cycles | Concurrent edge changes can create a cycle or inconsistent forecasts. | Serialize workspace graph writes, validate under lock/version, and commit edges, schedule revisions and events atomically. |
| Forecast propagation silently overwrites active work | Moving a started successor can falsify dates and progress history. | Auto-shift only not-started work; create an explicit conflict proposal for started/manual-override tasks. |
| Review and deployment gates are bypassed | Direct status updates could release downstream work incorrectly. | Centralize state transitions in domain services; enforce the configured release condition server-side. |
| Tenant/private scope leakage | IDs for tasks, members or lists could reveal hidden workspace data. | Revalidate every foreign key against active workspace, memberships and hierarchy access; use non-disclosing 404 behavior. |
| Future Team schema is unknown | Premature local team tables will duplicate canonical membership and complicate migration. | Keep nullable integration contract/adapter; do not invent hierarchy; integrate after Team module API exists. |
| Notifications are not reliably delivered today | Triggering reminders directly during writes can lose or duplicate messages. | Transactional outbox + idempotent dispatcher; use existing Inbox as target only once delivery/recipient rules are designed. |
| Large task graphs and dashboard queries | Eager nested task trees and cascaded recalculations can grow expensive. | Bounded/paginated APIs, indexed query paths, bounded synchronous graph updates, profile before async jobs. |
| Scope breadth and migration risk | Views, checkpoints, calendars, assignments, review, deployment and analytics span many phases. | Phase gates; additive migrations; backfill existing assignments/dependencies; no fabricated historical schedules/progress. |

## Requirement coverage and implementation gate

The supplied master prompt's mandatory acceptance scenarios are transcribed into the phase tracker as not-yet-run future tests. The current documentation describes the intended semantics for all major requested modules; exact policy defaults remain open and are listed in the database design. This is a design/audit package, not evidence those features exist or passed tests.

## Scope and decision gate

This audit leads into [the end-to-end flow guide](TASK_FLOW_GUIDE.md) and the architecture/database/API/UI/dependency designs. The supplied project instructions require presentation of the Phase 0 audit and approval before implementation begins. Therefore the implementation tracker remains in review; no migrations, API changes, or task-feature code are included in this audit package.
