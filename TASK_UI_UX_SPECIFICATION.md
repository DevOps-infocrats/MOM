# My Tasks UI/UX specification

## Reference analysis

The connected ClickUp Home → My Tasks page uses a configurable personal card canvas. Observed cards: Recents, Agenda, My Work (`To Do`, `Done`, `Delegated`), Assigned to me, Personal List, Assigned comments, Priorities, and AI StandUp. The sidebar gives direct links to My Tasks, Assigned to me, Today & Overdue, and Personal List. ClickUp's documentation describes card management/reordering/resizing and Assigned to me's grouping, filtering, subtasks, closed tasks and list options ([My Tasks](https://help.clickup.com/hc/en-us/articles/18944788880791-My-Tasks-page-formerly-Home), [Assigned to me](https://help.clickup.com/hc/en-us/articles/17890219292823-Use-the-Assigned-to-me-card-in-My-Tasks)).

The local app already has a personalized dashboard with Recents, Agenda, My Work and Assigned to me. Keep this familiar structure; avoid replacing it with a generic metrics-only admin dashboard.

## Page hierarchy

### Home → My Tasks canvas

- Workspace-aware header, user greeting with hide/show setting, search/quick-create entry point.
- Configurable cards with add/hide, drag reorder and resize; preferences persisted per-user and optionally shared at workspace level.
- Responsive two-column desktop and one-column mobile layout; card states: loading, permission-aware empty, error/retry, populated.
- Recents uses actual recently opened/accessed objects (task, List, Doc etc. where supported), not merely newest task updates.
- Agenda supports day/week/month or compact list, working calendar, tasks, checkpoint dates, reminders, workspace meetings, and future authorized external-calendar events.
- My Work offers To Do/Done/Delegated and collapsible Today/Overdue/Next/Unscheduled groups. Task rows show status, progress, checkpoint, due date, blocker, assignees, review state.
- Assigned to me supports status grouping, filters/search, closed tasks, subtask display, selectable columns, location breadcrumb, quick status/subtask/task actions, sorting by due date.
- Personal List remains private by default; sharing/moving work must be explicit and authorized.
- Assigned comments remains a distinct attention card; a mention alone is not equivalent to an assigned review/action.
- Priorities and AI StandUp appear only when their underlying capability exists; no fake AI content or actions.

### Task creation/planning wizard

1. **Details:** title, description/acceptance criteria, type, priority, tags, attachment, workspace location/Personal List, parent/subtask.
2. **Schedule:** workspace calendar/time zone, start, working duration, effort estimate, due date, duration/date conflict resolution.
3. **Checkpoints:** interval/custom percent, generated target dates, scope/evidence, work items, workspace default override.
4. **Dependencies:** predecessors, FS relationship first, release condition, default buffer/effective edge override, impact preview.
5. **Allocation:** canonical Team selector; multiple active team-member assignees, allocation, effort per person, assignment window. Team membership remains separate from workspace membership.
6. **Review/release:** reviewer list, ALL/ANY/quorum, required review points, deployment environment and required flag.
7. **Plan preview:** baseline, forecast, checkpoints, critical path/warnings, blocked dates, buffer, workload/capacity, approvals. Save draft or activate.

Show progress through clear wizard stages. Retain in-progress form state on back/forward. Avoid creating partial linked rows until final save; save an explicit draft if the user chooses to preserve the plan.

### Task detail drawer/page

Use a structured header and tabs/sections: Overview, Plan & progress, Assignees, Dependencies, Reviews, Deployments, Comments/activity. Show:

- Status and policy-allowed actions.
- Planned start/duration/finish, baseline vs forecast and schedule variance.
- Actual progress with source and timestamp; checkpoint history.
- Estimated vs actual effort and per-person allocation.
- Team, assignees, reviewers and policy.
- Dependency graph/release state/buffer explanation.
- Review decisions, deployment attempts, attachments, comments, audit timeline.

## Interactive rules

- `100%` progress does not silently change status to Done if review/deployment policy remains unsatisfied.
- A blocked task row shows the actual predecessor/reason and a direct view link.
- Dependency-affecting date changes call preview/confirm; no browser-only date cascade.
- Task detail opens from Recents, agenda, list row, assigned task and all task views with the same ID and state.
- Inline updates display pending/error feedback and support retry without duplicating events.
- Disabled actions explain whether restriction is due to permission, dependency, review gate, deployment gate, or a missing setting.
- Filters/sort/group state belongs to saved view preferences; card visibility/reorder persists server-side when user identity is present.

## View behavior required by the task specification

All views use the same query, visibility and task-transition services. The selected view may change presentation and saved settings, but it must not invent separate task state.

| View | Required interaction and task data |
|---|---|
| List | Configurable task ID/title/status/priority/assignees/reviewers/team/start/due/duration/effort/actual effort/progress/checkpoint/dependencies/deployment/custom-field columns; inline edit, subtask expand, selection/bulk actions, sort/filter/group, pagination or virtualization, valid reorder, resize/hide columns and task drawer. |
| Board | Group by status/priority/assignee/team/category; drag between columns only if backend transition rules allow; card shows progress, assignees, priority, due date, blocker and review state. |
| Table | Spreadsheet-like configurable columns, custom fields, inline/bulk edit, sort/filter/group and permission-checked export. |
| Calendar | Day/week/month; planned dates and checkpoint events; working days, weekend rules, assignee/team/priority filters; drag-to-reschedule runs schedule preview and server validation. |
| Timeline / Gantt | Task/parent bars, start/finish, baseline and forecast, progress, milestones, dependency lines, blockers, buffers, zoom day/week/month/quarter; dependency creation and date drag go through the scheduling engine. Critical path appears only when calculated correctly. Timeline also groups by assignee/team. |
| Workload / Team | Team views currently use canonical Team and task records, with planned-effort capacity estimates, task progress, due dates, dependency blockers, workspace hours, holidays and time off. Actual logged time is available in the team Timesheet. Per-person effort allocations, reservation-based capacity, persisted workload snapshots and full cross-view drill-down remain open. |
| Overview / Reports | Actual API-derived counts, progress/effort, checkpoint adherence, schedule variance, deadlines, bottlenecks, buffer consumption and workload; each metric has a definition and a drill-down to source records. |

List, Board and Calendar currently provide the basic task navigation and editing flows. A first Table view now supports task name, status, priority, due date and progress, with status changes persisted through the task API. Workspace task statuses can be created, renamed, recolored and assigned a lifecycle category; sort and closed-task controls are available in the list area. Team integration is implemented for task ownership and Team workload/timesheet surfaces. These controls are an initial cut: configurable columns, bulk edits, saved views, drag-to-reschedule and analytic calculations are not implemented. Timeline, richer Gantt interactions and saved workload views remain design requirements.

## Accessibility and responsive behavior

- Keyboard-operable drag/reorder alternatives, focus management for drawers/dialogs, visible focus, labels for icon-only controls, and `aria-live` feedback for updates.
- Status and dependency meaning uses text/icon plus color, never color alone.
- On narrow screens: filters move into a drawer, dense columns hide behind user-selected properties, dependency graph becomes a readable predecessor list, and planning steps remain a single-column form.
- Respect existing light/dark theme tokens and avoid fixed card heights that clip task detail.

## Local product gap summary

The current local page has a subset of these cards and basic list/board/month-calendar views. Its Manage cards is localStorage show/hide only; it does not yet match card add/reorder/resize or server persistence. Current creation/edit flows are not the requested wizard. See [TASK_AUDIT.md](TASK_AUDIT.md) for code evidence.
