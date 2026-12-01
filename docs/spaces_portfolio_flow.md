# Workspace, subspaces and portfolios

## Creation flow
1. Create or select Pratap Technocrats as the workspace. Spaces shows its name and a Create workspace action.
2. Choose New Subspace, such as Engineering or Operations. Each belongs to the active workspace and can be workspace-visible or private.
3. Inside a subspace, create portfolios, such as Website Delivery and Mobile Delivery. Optional nested subspaces organize larger departments.
4. Open a portfolio and add tasks. View its work in List, Board, Calendar, Gantt or Table.
5. Open a task to see its recursive subtask list. Add subtask links the new child to that parent. Children stay inside the parent tree.
6. Edit each task to configure team members, allocations, reviewers, dates, estimates, dependencies and work plans.
7. Archive or restore nodes through the hierarchy controls.

## Example
Pratap Technocrats (workspace)
- Engineering (subspace)
  - Website Delivery (portfolio)
    - Build authentication (task)
      - Login screen (subtask)
        - Validation messages (nested subtask)
  - Mobile Delivery (portfolio)
- Operations (subspace)
  - Client Onboarding (portfolio)

## Implementation plan and mapping
Use the existing persistent hierarchy: Workspace is the tenant, Space is a first-level subspace, Folder is an optional nested subspace, WorkList is a portfolio, and HomeTask.parent represents recursive subtasks. No duplicate records or schema migration are required.

Expose the active workspace and creation action on Spaces. Provide Subspace and Portfolio controls at each supported parent level. Show full ancestry when opening a portfolio, clickable tasks, counts, loading failures and retry. Remount the hierarchy when switching workspaces so open portfolios and forms cannot carry into another workspace.

Reuse backend workspace scoping, private access checks, parent cycle validation, status inheritance, sibling ordering and archive/restore. Tasks retain the same assignment, scheduling, review, dependency and progress model as My Tasks. Invalidate both task views after a task or subtask mutation.

Verify creation parent IDs, opening portfolio tasks, nested task display, workspace context and existing access/status/archive controls, then compile the frontend.
