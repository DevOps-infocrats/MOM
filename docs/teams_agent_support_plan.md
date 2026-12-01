# Team agent support: implementation contract

## Current state

The Teams directory, charts, member profiles, task assignment, review decisions, workload and timesheets use distinct human and agent identity types. The agent identity stage is implemented as `workspaces.WorkspaceAgent`, separate from login users, with workspace-scoped reads, owner/admin-only create/update/retire, case-insensitive workspace name uniqueness, lifecycle audit events, and typed frontend API methods. All People has a Human/Agent/Both account filter with agent-specific status and team filters, distinct agent cards, and CSV export. Workspace and team charts have People and AI agents visibility controls and display people and agents in a unified hierarchy. Workspace-wide and team-level reporting support human-to-human, agent-to-agent, human-to-agent, and agent-to-human manager links with combined cycle validation.

Migrations `workspaces.0015_workspaceagent`, `0016_teamagentmembership`, and `home.0024_task_agent_assignments` add workspace agents, team rosters, and distinct task allocations. Owner/admin API support adds/removes agents in a team and configures team-specific reporting links with cycle rejection; ordinary members can read the agent roster only when they belong to that team. Workspace and team chart manager selectors now support cross-type reporting, and Classic and By levels layouts draw people and agents together. Task details and the My Tasks create form can assign active team agents. Task creation splits the 100% allocation evenly across selected human and agent assignees; task details can adjust each share. The API checks workspace state and team roster and persists a distinct assignment row. Assignment create/change audit events retain before/after team, human assignee, reviewer, agent, and allocation snapshots; Task Details now displays this history with actor and timestamp, and task visibility scoping protects the endpoint. The Team Workload view lists agent-assigned tasks separately from human capacity. Reviewers remain human-only. Agent assignments do not yet drive an execution runtime or timesheets and have no capacity calendars.

## Actor model

An agent must be a first-class workspace actor, not a synthetic login. Keep `authentication.User` for human identities and add a workspace-scoped agent identity with:

- UUID, workspace, display name, description, avatar, lifecycle state, created/updated timestamps, and creator.
- Runtime configuration reference and capability metadata. Provider credentials must remain in a server-side secrets store; the model stores only a non-secret reference.
- Explicit enabled/paused/retired state. Retired agents remain visible in historical task and activity records but cannot receive new work.
- Optional manager/reporting relationship with same-workspace and cycle validation.

Do not use `User.is_active`, fake email addresses, or password fields to represent agents. This avoids allowing an AI actor to authenticate as a person and preserves human-only workspace membership semantics.

## Team and task connections

Add agent membership without weakening the current human foreign keys:

- `TeamAgentMembership(team, agent, added_at, manager)` with uniqueness on `(team, agent)` and validation that the agent and team share a workspace.
- Agent task assignment records separate from human `HomeTask.assignees`, containing task, agent, allocation percentage, assignment state, and timestamps. Enforce same-workspace and selected-team roster membership in the task write transaction.
- Human and agent allocation percentages must be validated together and total 100% when explicitly configured. Workload calculations need an agent capacity calendar; until that exists, show assigned effort and capacity as “not configured” rather than counting agent effort as human capacity.
- Agent execution results are activity events with task, run ID, start/end, outcome, and sanitized summary. They are not human timesheet entries and must not inflate worked-time or billable totals.
- Keep reviewers human for the first release. Review decisions and approvals remain attributable to an authenticated human; do not let agent output auto-approve itself.

## Team UI and API behavior

1. Workspace agent profile management and the combined All People account filter/cards/export are implemented. Agent cards omit human-only email and presence fields.
2. Workspace and team charts render unified human and agent hierarchies with actor visibility controls, cross-type manager selection, Classic and By levels layouts, and cycle validation across the combined actor graph.
3. Team roster management adds/removes agents separately and supports agent-to-agent and cross-type reporting links. Preserve the existing protection against removing an assigned actor from open work. Task details now supports separate human and agent selectors, active team agent eligibility, and combined allocations.
4. Assignment history is implemented in Task Details; include agents in Teams priorities only after priority ownership and capacity semantics are defined. The create form and task detail support assignments and percentages; Team Workload visibility is implemented, while agent capacity remains explicitly unconfigured. Execution requires a configured agent runtime; creating a directory record alone does not execute tasks.
5. Team activity may show agent run events. Priorities and reviewer lists remain human-owned. Timesheet and presence analytics must exclude agents unless a separately specified metric says otherwise.

## Delivery and acceptance order

1. **Identity and authorization:** agent model, workspace-scoped CRUD, secrets references, audit events, migrations, serializer and permissions. Verify tenant isolation, creator ownership, pause/retire rules, and no authentication path for agents.
2. **Team roster and hierarchy:** agent roster endpoints, manager cycle checks, Team-tab add/remove/reporting controls, All People account filtering, distinct agent cards, chart actor visibility controls, and workspace/team unified cross-type hierarchies are implemented. Verify filtering, empty states, chart zoom/layout, and cross-workspace rejection.
3. **Task assignment:** typed assignees and persisted allocation shares, team roster validation under transaction locks, historical assignment/activity records, and task detail controls. Verify mixed human/agent allocation totals, reassignment, archived tasks, and removal protection.
4. **Runtime and reporting:** provider/runtime adapters, queued execution, run history, capacity configuration, workload contribution, and explicit time-reporting semantics. Verify retries/failure, permissions, sanitized logs, capacity forecasts, and that run duration never becomes billable human time.

The Agents management view represents agent identity and team membership; task assignment and mixed team reporting are implemented. The Teams page must not imply that AI task execution or agent capacity forecasting is available until those stages pass. Authentication, tenant isolation, real runtime execution, capacity, and accountability are required; a visually similar card is not functional parity.

