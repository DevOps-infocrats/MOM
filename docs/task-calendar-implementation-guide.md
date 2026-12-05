# Task Calendar: Analysis and Implementation Guide

**Status:** Implemented first delivery; remaining interaction items are listed below.

## 1. What the calendar does today

The My Tasks page has a Calendar view implemented in `frontend/src/features/workspace-shell/pages/WorkspaceHome.tsx`.

Current behavior:

- The calendar receives `rootTasks`, which filters out child tasks with a parent. Subtasks are shown in the parent task detail, not as calendar entries.
- A task is placed in a day cell only when `due_at` is present. The day is selected by comparing the first ten characters of the timestamp to the cell's `YYYY-MM-DD` date.
- Tasks without `due_at` are placed in a separate **Unscheduled** section below the month grid.
- The calendar shows a month grid only. The toolbar changes months or returns to the current month.
- Search, status, priority, closed-task, and the current My Tasks scope filters are applied before tasks reach the calendar.
- Calendar task cards reuse the shared task-row renderer, which hides several controls at the calendar's compact size.

The screenshot shows one task, **DMS Enhancement**, with no target/due date. That is why the December grid is empty and the task appears in **Unscheduled 1** below it. The task is not being lost from the filtered result; the current placement rule has no date with which to put it in December.

Relevant source locations:

- `WorkspaceHome.tsx`: filtered task selection, root-task selection, calendar rendering, and `TaskCalendar` date placement.
- `frontend/src/features/styles/index.css`: `.task-calendar`, `.calendar-grid`, `.calendar-day`, and `.calendar-unscheduled` layout.
- `frontend/src/features/home/homeService.ts`: task date fields (`due_at`, `planned_start_date`, `planned_start_at`, `planned_duration_minutes`, `forecast_start_at`, and `forecast_end_at`).
- `backend/apps/home/models.py`: persisted task schedule and target date fields.

## 2. Calendar data rules to approve

The calendar needs one documented rule for each schedule field. Proposed priority:

1. **Planned span:** if a task has a planned start and target/due date, display a multi-day task bar from the planned start through the target date.
2. **Target date only:** if only `due_at` is set, show a one-day item on its workspace-local due date.
3. **Planned start only:** show a one-day item on its planned start date and label it **No target date**. Keep it visible in the calendar until a target date is set.
4. **Forecast only:** if a task has forecast start/end but no explicit plan, show a visually distinct forecast span. Forecast dates must not be written back as planned dates.
5. **No usable date:** keep the task in **Unscheduled**. Show a concise reason where available, such as “Add a target date” or “Waiting for dependency schedule.”

Target/due date is the committed date users manage. Forecast dates are calculated guidance. A calendar display must distinguish them so users do not mistake an estimate for a commitment.

All-day dates must be interpreted in the active workspace timezone. `due_at` is a timestamp while `planned_start_date` is a date-only value; do not compare UTC timestamp text to local calendar dates. Reuse the workspace date utilities where suitable and add a shared calendar date conversion helper if needed.

## 3. Proposed experience

### Month view (first delivery)

- Keep the familiar month grid and previous, next, and Today controls.
- Render date-scheduled tasks in their day cells, with clear status color and readable task title.
- Render a planned multi-day task as a continuous bar across its scheduled dates, including month boundaries.
- Show compact status, priority, assignee initials, and a blocked/dependency indicator when space allows. Keep title and status legible at small widths.
- If a day has more items than fit, show a `+N more` control that opens that day's task list rather than clipping tasks invisibly.
- Make a task item open the existing task detail view. Keep calendar navigation and the visible filters intact when returning from task details.
- Keep an **Unscheduled** tray, but make it a first-class, collapsible region with a count. Each row should state why it has no calendar position and provide a direct action to set a target date.
- Add a visually distinct **Today** treatment and a clear empty state when the selected month has no scheduled work.

### Task and subtask inclusion

- Include top-level tasks and subtasks that match the active filters. The current root-only behavior hides nested task dates from the calendar.
- Indent or group subtasks under the parent when they share a day. If a parent has an explicit span, show the parent bar and child task entries as separate work items.
- Avoid double-counting a parent's estimated duration as child effort. The calendar visualizes work records; it should not create extra work records.
- Archived and closed tasks follow the existing Show closed control. Dependencies remain indicators on their own tasks; a blocked task should still appear on its planned/target dates.

### Filters and task actions

For the initial delivery, preserve the existing search, status, priority, scope, sort, and Show closed filters. Confirm whether the calendar should also add team and assignee filters; these are useful for team planning but are not required to explain or fix the screenshot's unscheduled task.

Clicking an empty date should open task creation with that date prefilled as the target date. A future reschedule interaction may allow dragging a task to another day, with a clear confirmation/update state and the same dependency validation as editing the target date. Drag rescheduling is proposed as a follow-up, not a requirement for the first delivery.

## 4. Implementation plan

### Phase A — date normalization and calendar model

- Build calendar event records from the filtered tasks, retaining task ID, parent ID, title, status, priority, assignees, target date, planned dates, forecast dates, and dependency/readiness state.
- Normalize date-only and timestamp fields using the active workspace timezone.
- Map each event into one of: planned span, target-date item, start-only item, forecast span, or unscheduled.
- Keep the current filter behavior as the source of truth so calendar counts do not diverge from My Tasks.

### Phase B — month rendering

- Render the normalized event model into date cells, supporting spans across weeks and month boundaries.
- Replace CSS clipping with an overflow disclosure such as `+N more`.
- Style task cards around status, retain accessible labels, and preserve dark-mode behavior.
- Add explicit empty-month and unscheduled states.

### Phase C — subtasks and interactions

- Include child tasks and visually group them with their parent.
- Open the existing task detail when selecting an event.
- Add date-click task creation with the selected target date prefilled.
- Keep drag-to-reschedule optional until the first two phases are reviewed and working.

### Phase D — verification

- Unit-check date normalization for UTC timestamps, workspace-local dates, daylight-saving boundaries, date-only starts, cross-month spans, and null dates.
- Check filtering and inclusion of both parent tasks and subtasks.
- Check that dependency-blocked work remains visible and that scheduling edits use existing dependency and buffer rules.
- Verify month navigation, Today, overflow disclosure, opening task details, and date-prefilled task creation in the running app.
- Review at desktop and narrow widths, plus light and dark themes.

## 5. Acceptance criteria

- A task with only a target date appears on that date in the workspace timezone.
- A task with planned start and target date appears across the planned span.
- A task with planned start but no target date is visible on the start date and still identified as lacking a target.
- Forecast-only tasks are visually distinguishable from explicitly planned tasks.
- A task without any usable schedule remains accessible from the Unscheduled tray and can be scheduled directly from there.
- Matching subtasks are visible in the calendar without duplicating task records or counted effort.
- Tasks exceeding a day cell's display capacity remain reachable through an overflow control.
- Existing filters, task detail navigation, and dependency blocking behavior remain consistent.
- Date placement does not shift by one day when browser and workspace timezones differ.

## 6. Delivery defaults used

The first delivery uses these rules so calendar placement stays consistent with task scheduling:

- Planned start through target date is rendered as a span; target-only is a single date.
- Subtasks appear as independent selectable items, indented in labels, with the same task detail workflow.
- Forecast-only schedules are shown with a dashed, lower-emphasis style.
- Task creation from a calendar day and drag-to-reschedule remain follow-up work. Calendar schedule changes open task details, preserving the existing dependency and buffer validation path.
- Team and assignee filters are follow-up; current My Tasks search, status, priority, closed-task, and scope filters apply to subtasks as well as parent tasks.

## 7. Implemented first delivery

- Calendar events are built from top-level tasks and nested subtasks and use the active workspace timezone for timestamp-to-day placement.
- Explicit planned start and target dates render across their span. A target-only task appears on its target date. A planned-start-only task appears on its start date with a “No target date” label. Forecast-only schedules use a distinct dashed style. Tasks without schedule dates remain in the Unscheduled tray.
- Calendar events show task status color and blocked state, and open the existing task detail on click. Nested subtasks are clickable calendar items too. Task details show the completion date when the task has been completed and retain the recursive subtasks tree.
- The calendar honors search, status, priority, closed-task, and My Tasks scope filters for both tasks and subtasks. Today is highlighted and month navigation remains available.
- The date-cell create action and drag-to-reschedule are deferred. Schedule changes continue through the task detail so dependency and buffer checks remain centralized. A direct schedule action from Unscheduled is also deferred; selecting that row opens the task details where the target date can be set.

## 8. Verification

Focused tests cover due-date month placement and navigation, plus nested subtask visibility and opening a completed task with its completion date. The frontend TypeScript check is also part of verification. Wider existing Home page tests should be run separately because the current suite contains unrelated failures around duplicate “Add task” controls and task detail launch.