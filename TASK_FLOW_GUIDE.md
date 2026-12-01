# My Tasks — Complete task planning and execution flow

**Purpose:** define how a task is created, planned across working time, allocated to a team and people, updated through percentage checkpoints, held behind prerequisites, buffered after delays, reviewed, and reported in the Home → My Tasks surface.

**Status:** Weighted work plans and persisted schedule history are implemented in task details. A task editor can generate progress slices at a selected percentage interval, with targets spread using the planned working duration or the workspace working days between the selected dates. The first planned snapshot is stored as a baseline; date, duration, buffer, dependency, release, and forecast changes append revisions. Forecasts are projected through the downstream dependency chain without changing planned dates. Reviewer acceptance per slice, target regeneration after later schedule changes, effort allocation, active-plan conflict proposals and confirmed plan movement remain future work. Generated slices are weighted work items, not a separate Scrum Sprint entity. See [TASK_IMPLEMENTATION_TRACKER.md](TASK_IMPLEMENTATION_TRACKER.md) for delivery state.

## Product model: keep four different measures separate

| Measure | Meaning | Example for a 10-working-day task |
|---|---|---|
| Planned duration | Calendar/work schedule span from planned start to forecast finish. | 10 working days, Mon–Fri calendar. |
| Estimated effort | Person-hours expected to perform the work. It can be less than, equal to, or greater than elapsed scheduled hours when several assignees work in parallel. | 48 person-hours. |
| Actual effort | Time entries recorded by contributors. | 17.5 person-hours logged by Day 3. |
| Work progress | Evidence-based completion of planned work/checkpoints. It is not elapsed days or time logged divided by estimate. | 25% accepted after checkpoint 1 scope is delivered. |

Do not call each 25% checkpoint an Agile Sprint. A Sprint is a separately time-boxed iteration that can contain many tasks. In this workflow, use **task progress checkpoints** (optionally grouped into sprint/iteration records later) so a 10-day task can have 25%, 50%, 75%, and 100% targets.

## End-to-end user journey

### 1. Open My Tasks and choose where work belongs

From Home → My Tasks, the user sees their personalized cards. `Create task` starts a task in a chosen workspace location. The task creator must choose one of:

- **Work task:** a Space/List (the app's current project-like hierarchy), optionally a Folder/Group and parent task.
- **Personal List task:** personal work outside the shared hierarchy, with explicit sharing/move-to-List later.

Never silently create shared project work in a private Personal List or vice versa. The selected workspace is the tenant boundary; its active membership determines selectable Lists and people.

### 2. Create the task draft

The creator enters title, description/acceptance criteria, task type, priority, tags, attachments, work location, parent/subtask, and status. Save a draft without scheduling if planning information is not ready. Required fields and allowed status/priority values come from configuration, not frontend constants.

### 3. Plan the schedule and effort

Capture planned start, planned duration in working time, workspace calendar/time zone, estimated person-hours, and optionally an explicit due date. Keep duration and effort as distinct fields.

The schedule preview computes the end from the selected calendar. If both duration and due date are entered, show any mismatch and ask which field is authoritative; do not silently overwrite user intent. Record a baseline when the user activates the plan. Later date changes create schedule revisions and update forecast separately from baseline.

### 4. Define progress checkpoints/work slices

#### Available now: weighted work plan

Task details now support weighted work items with a title, weight, optional target date, and complete/reopen state. Progress is the sum of completed work-item weights; target dates are informational and never increase progress automatically. Work item weights must be positive and the plan cannot exceed 100%. A task using a work plan can be marked complete only when the plan totals 100% and all planned weight is complete. Manual percentage updates are disabled after a plan is started, to avoid mixing two progress sources. Existing tasks with nonzero manual progress must begin with manual updates or be explicitly migrated before they can use weighted work items.

For a new task without manual progress or an existing weighted plan, choose a slice percentage (25% by default) and generate the plan. A 25% interval creates four weighted work items; 30% creates 30/30/30/10. When planned duration and start are set, target timestamps are computed against the workspace's working hours, weekdays and holidays. If only start/end dates are available, targets are distributed over the working days in that date range. Marking a slice complete records progress; target dates alone never do. Existing work plans are preserved and must be edited manually rather than replaced.

This is a deliberately smaller first implementation than the future accepted-checkpoint flow below: work item completion is not yet an independent reviewer approval, and target dates do not recalculate when the schedule changes.

Select workspace defaults or a task override:

- Interval: every 25%, producing 25/50/75/100 checkpoints.
- Custom: for example 15/35/60/85/100.

For a 10-working-day plan, interval checkpoints target roughly Day 2.5, 5, 7.5, and 10. Round a fractional working day forward to the next valid work boundary: approximately the end of Day 3, Day 5, Day 8, and Day 10. Show exact date/time in the selected time zone, skip non-working time, and allow an authorized plan editor to adjust a target with a recorded reason.

The checkpoint target offset is based on **planned working-calendar duration**, not estimated person-effort. Example: with a 10-day planned duration and a 25% interval, target offsets are 2.5, 5, 7.5 and 10 planned working days. A contributor may submit a real update on Day 2 or 3; the system records reported evidence and actual progress without automatically awarding 25% just because a target date has arrived.

Each checkpoint describes deliverable/scope, target percentage, target time/date, evidence/acceptance criteria, owner/contributors, and state (`UPCOMING`, `IN_PROGRESS`, `SUBMITTED`, `ACCEPTED`, `CHANGES_REQUESTED`, `SKIPPED`). The 100% checkpoint is the final acceptance gate.

At each checkpoint a contributor submits percentage achieved, work items completed, actual time (or timer entries), a short update, and evidence/links. Progress should be computed from completed weighted work items or accepted checkpoints. A reviewer can accept or request changes if review is required. Persist every submitted value and decision as history; edits do not erase the previous report.

### 5. Allocate a team and people

Select an optional canonical team from the workspace Teams module. Then select one or more active team members as assignees. Team-linked tasks validate that assignees and reviewers belong to that team's active roster. Active team members can see team-linked tasks in the shared task surfaces; their access to tasks in a List still follows List permissions. Assignment configuration supports:

- Individual role and planned person-hours or allocation percent.
- Assignment start/end window and optional per-day work allocation.
- Any number of assignees and any number of reviewers can be configured. Prevent duplicate active entries for the same task/person/role; show each person's allocation so a multi-person task does not accidentally exceed capacity.
- A task owner/creator distinct from contributors.
- Multiple reviewers, distinct from contributors, with configurable `ALL`, `ANY`, or quorum threshold.

The task's Team link is optional. Workspace access and Team membership are distinct; adding someone to a Team does not grant workspace access. Team hierarchy is stored separately from workspace reporting lines. Current workload is an estimate, not a capacity reservation; per-person effort allocations remain future work.

### 6. Add prerequisites and dependency buffers

Choose prerequisite task(s), starting with Finish-to-Start (FS) semantics. Each dependency edge can carry an optional buffer/lag override; the task can set a default buffer used when an edge has no override.

Before a successor can start/progress, all required predecessors must satisfy their configured release condition. While waiting, show a derived blocked reason and the blocking tasks. Completion of the last required predecessor triggers a readiness calculation, schedule forecast update, and notification/audit event.

**Implemented now:** start and direct completion status transitions, manual progress updates, weighted work-item completion, and review requests are rejected while a prerequisite or buffer is outstanding. Task progress cannot be changed through the generic task PATCH route; callers must use the progress history or weighted-work-item APIs. Forecasts are calculated from current task data, projected through forecastable predecessors, and appended to schedule history when plan inputs or downstream release forecasts change. Planned dates are never automatically moved; active-task conflicts are surfaced and a reviewable conflict proposal remains planned work.

For a predecessor delayed by `d` working hours, recalculate its downstream chain. Successor forecast start is the maximum of each predecessor's actual release time or forecast finish plus the effective lag for that edge, respecting work calendars and holidays. Parallel prerequisites use the latest readiness time (max), not the sum of their buffers. The implementation preserves the original baseline and appends revised forecasts through reachable successors. Planned dates remain unchanged. If a successor is already started, show the conflict state; a reviewable conflict proposal and confirmed plan movement remain future work.

### 7. Review, approval and release

When progress reaches a review-required checkpoint, move it to `SUBMITTED` and notify the configured reviewers. `ALL` requires all reviewers, `ANY` accepts the first valid approval, and quorum requires the configured number. A change request reopens only the targeted checkpoint, preserves earlier accepted progress, records comments, and notifies assignees.

If deployment is required, an accepted 100% checkpoint is not equivalent to deployed. Capture environment, deployment attempt, actor, time, version/URL, success/failure, and confirmation evidence. A release condition can keep task completion pending until deployment succeeds.

### 8. Monitor and update from Home → My Tasks

The user's dashboard provides:

- Recents and Personal List context.
- Agenda schedule and checkpoint due dates.
- My Work sections (`To Do`, `Done`, `Delegated`) grouped by Today/Overdue/Next/Unscheduled.
- Assigned to me with filters, status, progress, checkpoint, assignees, reviewer state, due date, and blocker indicator.
- A task detail drawer for plan, updates, time, dependencies, review history, and activity.
- Workload/analytics entry points for allocation, remaining effort, schedule variance, and blocked work.

Filters, grouping, list options, card layout, and saved views should be user-configurable. The backend remains the source of truth across cards, List/Board/Table/Calendar/Timeline/Gantt and Team views.

## Example: 10 working-day task, 25% checkpoints, 2-day lag

Assume Monday 1 June, 8-hour workdays Mon–Fri, no holidays; planned duration = 10 working days, estimated effort = 48 person-hours, progress checkpoints = 25/50/75/100, task starts with one team and two contributors. These dates are illustrative; actual dates must use the workspace's calendar/time zone.

| Target | Approximate plan point | Contributor update | Gate/next action |
|---|---|---|---|
| 25% | End of Day 3 | Report deliverable 1, actual hours, evidence, blockers. | Reviewers accept/request changes; accepted progress becomes 25%. |
| 50% | End of Day 5 | Report second work slice; update forecast if effort/scope changed. | Review and retain the schedule baseline. |
| 75% | End of Day 8 | Report integration/testing slice and remaining work. | Notify successor owners if forecast shifts. |
| 100% | End of Day 10 | Submit final scope/evidence. | Required approvals and deployment gate must pass before closed/completed. |

If a prerequisite slips two working days, the dependent task moves according to the dependency buffer and working calendar. Example: predecessor finishes Day 12 with a configured 2-day buffer; successor forecast start is Day 15 (the third workday after the finish boundary if buffer means two full intervening working days). The UI must name buffer semantics explicitly (`lag after completion`, inclusive/exclusive boundary) and use one shared scheduling function everywhere.

## Progress calculation rules

1. Store `progress_percent` as a current materialized value only if it can be recomputed from durable work/checkpoint records.
2. Prefer work-item weights that total 100. If a work item is 25% of planned scope, it moves progress by 25 only after its configured acceptance rule.
3. If deriving progress from checkpoints, use accepted checkpoints and an explicit policy for partial progress between gates; never divide elapsed duration by total duration.
4. Keep status (`IN_PROGRESS`, `BLOCKED`, `IN_REVIEW`, `DONE`) separate from numeric percentage.
5. Preserve a manual override only as an auditable event with actor, reason, timestamp, previous value, and resulting value.
6. Parent task progress rolls up from weighted children by planned effort where available; if effort is missing, require an explicit equal-weight or manual policy and display which policy was applied.

## Failure/edge-case behavior

- Missing calendar or checkpoint default: require configuration in the plan wizard or explicitly save as an unscheduled draft.
- Cycle/invalid dependency: reject with a readable cycle path; leave the existing graph unchanged.
- Predecessor reopened or failed: recompute readiness and forecast; do not erase successor progress. If a successor is already active, flag a conflict for an authorized planner.
- Overlapping assignment/capacity: warn and show utilization; block only if a workspace policy requires it.
- Reviewer removed mid-cycle: keep their historical decision; assign a replacement to the active cycle and record why.
- User leaves team/workspace: preserve history and require reassignment; never cascade-delete approval/progress history.
- Non-working day/timezone/DST: calculate from workspace calendar and store timestamps in UTC plus the relevant calendar/time-zone context.
- Retargeted checkpoint or changed estimate: preserve the original planned target and append a revised forecast/version.

## Flow diagram

```mermaid
flowchart TD
  M[Home → My Tasks] --> L{Work location?}
  L -->|Shared work| W[Choose Workspace / Space / List]
  L -->|Private work| P[Personal List]
  W --> D[Draft task + acceptance criteria]
  P --> D
  D --> S[Schedule: start + working duration + effort]
  S --> C[Generate/override percentage checkpoints]
  C --> A[Select team + multiple assignees + effort allocations]
  A --> R[Select multiple reviewers + ALL / ANY / quorum]
  R --> X[Connect dependencies + effective buffer]
  X --> V[Preview baseline, forecast, workload, conflicts]
  V --> Q{Save draft or activate plan?}
  Q -->|Draft| D
  Q -->|Activate| G{All prerequisites released?}
  G -->|No| B[Blocked: show reasons and expected readiness]
  B --> G
  G -->|Yes| I[Work; log time and evidence]
  I --> K[Submit checkpoint/progress update]
  K --> J{Review configured?}
  J -->|Yes| H[Reviewer approval / changes requested]
  H -->|Changes| I
  H -->|Accepted| Z{Final checkpoint?}
  J -->|No| Z
  Z -->|No| I
  Z -->|Yes| U{Deployment required?}
  U -->|Yes| E[Record deployment attempt and confirmation]
  E --> F{Successful?}
  F -->|No| E
  F -->|Yes| N[Complete; release downstream tasks]
  U -->|No| N
```

## ClickUp behavior vs custom workflow

ClickUp My Tasks natively emphasizes configurable cards, Recents, Agenda, My Work, Assigned to me, reminders, assigned comments, priorities, and AI StandUp ([My Tasks documentation](https://help.clickup.com/hc/en-us/articles/18944788880791-My-Tasks-page-formerly-Home)). Its task fields include assignees, dates, time estimates, dependencies, and optionally Sprint Points ([task fields](https://help.clickup.com/hc/en-us/articles/34958796358039-Task-fields-and-the-task-description)). ClickUp can schedule durations on working calendars and reschedule dependency chains ([scheduling](https://help.clickup.com/hc/en-us/articles/29661121592087-Intro-to-scheduling), [dependency rescheduling](https://help.clickup.com/hc/en-us/articles/6304547785367-Rescheduling-dependencies)). The requested fixed percentage checkpoints, per-edge business buffers, reviewer policy engine, automatic blocked-state gate, and deployment gate are explicit project extensions described here; do not mislabel them as existing ClickUp native features.

## Next decision

Please review this flow and the Phase 0 audit package. Implementation should start only after approval, one phase at a time, as required by the supplied instructions. See [TASK_IMPLEMENTATION_TRACKER.md](TASK_IMPLEMENTATION_TRACKER.md).
