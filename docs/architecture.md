# Portal architecture

## Current module boundary

The implementation includes authentication, workspace membership, a workspace-scoped Home module, a Spaces hierarchy, and a Teams module for people and task ownership. Home owns Overview, Inbox (personal Primary, Other, Later and Cleared views), Replies and Assigned Comments (read/unread and resolution), Posts, Meetings, My Tasks (List, Board and due-date Calendar views), and People. Teams owns team rosters, reporting relationships, member presence, profiles, team task summaries, priorities, standups, workload, timesheets, bookmarks and activity. Accounts receive a private workspace. Workspace invitation links are one-time, email-bound and expire after seven days; owners and admins can revoke invites, and workspace owners/admins can manage member access within their role limits. Sensitive workspace and membership changes are recorded in the audit log. Invitations are shared manually; configured email delivery is still pending.

## Top-level structure

```text
backend/                         Django project and API
  config/                        Settings, URL routing, WSGI/ASGI
  apps/
    authentication/               Login, registration, JWT, profile, recovery
      services/                   Password-reset delivery
      management/commands/        Local seed command
      migrations/                 Django-owned auth schema history
      tests/                      API and security behavior
    workspaces/                    Workspace, membership roles, Teams, time off and tenant context API
      migrations/                  Workspace history and default-workspace backfill
      tests.py                     Membership isolation, invitation lifecycle and role checks
    hierarchy/                    Spaces, nested folders, lists and list groups
      migrations/                  Hierarchy schema history
      tests.py                     Tenant links, cycles, archive and task placement
    home/                          Workspace-scoped tasks, statuses, comments, posts and meetings; personal inbox
      migrations/                 Home data schema history
      tests.py                    Home API, ownership and validation behavior
database/
  scripts/                        Local PostgreSQL bootstrap
frontend/                         React + TypeScript + Vite
  src/
    app/                          Route composition
    core/api/                     Shared HTTP client and token lifecycle
    features/auth/                Auth screens, forms, context, service, types
    features/home/                 Home API types and service client
    features/workspace-shell/     Signed-in layout and Home pages
    features/workspaces/           Teams page, workspace People page, invitations and membership client
    features/hierarchy/            Spaces tree and hierarchy API client
    styles/                       Responsive product styling
docs/                             Architecture and operational guidance
```

## Dependency direction

- The frontend route layer composes feature pages; auth feature pages use auth schemas, auth context and auth service.
- Feature services use the shared `core/api` client. The shared client owns bearer attachment, refresh rotation and normalized network errors.
- The Teams page composes workspace membership, team roster, presence, time-off, bookmark, standup and activity endpoints with Home task and time-entry APIs. It does not own task records; the Home app owns task persistence and validates team assignment against active TeamMembership records.
- Team manager links are independent from WorkspaceMembership manager links. A person's workspace access role does not change when they are added to a Team.
- Django URL configuration delegates to the authentication and Home apps. Views validate via serializers; password-reset delivery remains inside authentication.
- The authentication app owns its user model and migration history. Home owns its tables and API in a separate Django app with independent migrations and tests. New domain modules should follow the same app boundary.
- The workspace app owns workspace and membership records. `X-Workspace-ID` is resolved only through an active membership; absent headers use the first active membership. A user cannot read another user's workspace or select it as their active tenant.
- Workspace invitations store only a SHA-256 token digest, expire after seven days, are single-use and require the signed-in user's email to match. Owners/Admins can revoke pending links; only Owners can grant Admin. The owner membership cannot be suspended, removed or reassigned through the member API. Sensitive workspace and membership changes are written to workspace audit events.
- Home task records are workspace-scoped and own their subtasks and comments; task type, estimate, tags, checklist and prerequisite links are stored on the task. Prerequisites and assignees must be in the active workspace, and dependency and parent cycles are rejected. Custom statuses belong to a workspace. Inbox records remain per-user; posts and meetings are workspace-scoped.
- The hierarchy app owns Space, Folder, WorkList, ListGroup and TaskListMembership. Folders can nest within one Space; Lists belong to a Space and optionally a Folder, and Groups belong to a List. A Home task has one optional home List and zero or more additional List memberships. All links are checked against the active workspace. The task API returns `list_ids` and exposes `add-to-list` and `remove-from-list`; the home List cannot be removed with the latter action. Moving a task to one of its additional Lists makes that List the home List and deletes the duplicate membership. An archived home List does not hide a task that still belongs to an active additional List. Hierarchy records have position and archive fields.
- `StatusOption` rows belong to either one Space or one List. Lists with no options inherit their Space options; Spaces with no options use the built-in status set. The task's home List controls its effective statuses, including when it appears in additional Lists. Status setup writes are owner/admin only and transactional. On a List move or status setup replacement, the server preserves a matching code or maps by category, falling back to a not-started option. Task responses include `available_statuses` and `completed_at` so the Home controls show valid choices and completion counts include custom done statuses.
- Spaces default to workspace visibility and may be private. `SpaceAccess` grants Viewer or Editor access to active workspace members; the Space creator and workspace owners/admins retain access. Folder, List and Group APIs inherit access from their Space. Home task, comment and overview queries apply the same filter, including tasks linked to multiple Lists. A Viewer may read but cannot modify private Space content. Task responses suppress inaccessible parent and dependency IDs and inaccessible subtasks. Space access changes are audited.
- PostgreSQL remains the source of truth. Secrets and local connection settings belong in the ignored root `.env`, never committed source.
