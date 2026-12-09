# Workboard portal — phased project build

ClickUp-inspired project portal built with Django REST Framework, PostgreSQL, React and TypeScript. Implemented foundations include authentication, personal workspaces, workspace invitations and membership controls, tenant-scoped Home data, a first Spaces hierarchy, and Home pages for Overview, Inbox, Replies, Assigned Comments, Posts, Meetings, My Tasks and People. The portal includes task and project planning, Teams, Chat, meetings, and role-aware workspaces.

## Project layout

Django schema history is app-owned under `backend/apps/<app>/migrations/`. PostgreSQL setup utilities live under `database/`.

## Home module

- **Workspaces:** create and switch workspaces; each account is provisioned with a private workspace and explicit Owner, Admin, and Member roles. Owners/Admins can create seven-day invitation links, revoke pending invites, suspend/reactivate members, and remove members. Links are one-time, stored as hashes, and accepted only by an authenticated account with the matching email. The People page displays access controls according to the caller's role. The API validates membership before honoring `X-Workspace-ID`.
- **Overview:** workspace task counts, recent tasks and upcoming meetings.
- **Inbox:** Primary, Other, Later and Cleared views; read-state filtering, mark read/unread, defer and clear updates.
- **Replies and Assigned Comments:** unread/read views, reply in a task thread, and resolve or reopen comments.
- **Posts:** publish, edit and delete local workspace updates.
- **Meetings:** create local events with start/end times, add notes and delete events.
- **My Tasks:** List, Board and due-date Calendar views; create Tasks, Milestones, Form responses and Meeting notes; prioritize, date, assign workspace members, set estimates, tags, checklists and prerequisites, change status, configure workspace statuses, edit, complete, archive, add subtasks and comment.

Tasks, statuses, posts, meetings and comments are scoped to the selected workspace; inbox items remain personal. Workspace membership and task prerequisite links are access-checked, and dependency and parent-task cycles are rejected. Workspace and membership lifecycle changes create audit events. Invitations can be sent by SMTP when the backend is configured with an approved sender and a reachable frontend URL. This is a staged implementation inspired by the reference products, not a complete ClickUp or monday.com replacement.

## Spaces hierarchy

The Spaces screen can create Spaces, nested Folders, Lists, Groups and tasks inside Lists, move tasks between Lists, add an existing task to additional Lists, remove it from an additional List, reorder siblings using drag handles or Move up/down, and archive or restore hierarchy nodes in the selected workspace. Drag ordering is limited to active siblings under the same parent; the API applies each order atomically and rejects mixed parent sets. Spaces may be visible to everyone in the workspace or private. Owners, admins and the Space creator can manage Viewer/Editor grants for active workspace members. Folders, Lists, Groups and tasks inherit Space access; private tasks and related comments are filtered from unauthorized Home responses. Each task has at most one home List and can have additional List memberships; changing its home List removes a duplicate membership there. Space statuses can be configured, and each List can inherit them or use its own statuses. When a task moves to a List with different statuses, the server maps it by status category and updates completion state. Owners and admins can edit status setups. Archiving a parent archives its nested nodes together and hides tasks that have no other active List membership from active Home views; restoring the parent restores nodes archived with it. Folder cycles and cross-workspace parent/task references are rejected.

## Teams and task ownership

The Teams module provides team directories, member management, workspace and team org charts, member profiles, online presence, team priorities, daily standups, workload planning, timesheets, team bookmarks, and recent task activity. Profiles include comments written by that member on visible workspace tasks. Creating a team automatically includes its creator. Teams are workspace-scoped; adding people to a team does not grant workspace access, and a user must first be an active workspace member. Team task assignment requires every assignee and reviewer to be an active member of the selected team. Team views use the task's explicit team link. Workspace and team manager relationships are separate.

Workspace AI agent profiles are separate records from login users and can be created, updated, paused, resumed, and retired through owner/admin-only APIs. Team agent roster membership and agent-to-agent reporting links are also available through owner/admin-only APIs. Agents are not yet task assignees or executable workers; typed task assignment, workload capacity, and runtime integration remain planned phases. Agent profile APIs: `GET/POST /api/v1/workspaces/{id}/agents/` and `GET/PATCH/DELETE /api/v1/workspaces/{id}/agents/{agent_id}/`; `DELETE` retires the record so it remains available for audit and history. Team agent roster APIs: `GET/POST/DELETE /api/v1/workspaces/{id}/teams/{team_id}/agents/` and `PATCH /api/v1/workspaces/{id}/teams/{team_id}/agents/{membership_id}/` for reporting managers.

Workload uses task effort estimates, each assignee's persisted effort allocation percentage, completion percentage, planned dates, workspace working hours, holidays and time off. New multi-assignee tasks default to equal shares; explicit shares must add to 100%. Existing assignments are backfilled to equal shares by migration. Unestimated tasks appear as needing an estimate and do not contribute invented capacity values. The workload view also lists open team tasks with no assignee or schedule, and tasks scheduled outside the selected date window, so they do not look like missing data. Time-off dates are scoped to the selected team's roster; unscoped requests from regular workspace members return only their own dates. Timesheet supports billable status, entry tags, minimum tracked duration, archived task inclusion and weekend hiding. Manual and timer-based time logging save billable status and tags on each entry. Presence uses a best-effort heartbeat; Analytics stores one per-member sample per workspace-local hour and exposes a 30-day query window, pruning older samples during new check-in processing. It counts teammates seen during each hour rather than claiming time worked. StandUps store each member's daily yesterday/today/blocker note; they do not create calendar meetings.

## Local setup

1. Create an ignored root .env file. Supply a long random SECRET_KEY and your PostgreSQL settings (DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD). For local development set DEBUG=true and FRONTEND_URL=http://127.0.0.1:5173. Use runtime secrets or an ignored file; do not commit configuration values.
2. Create a Python environment and install the backend dependencies:

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   python -m pip install -r requirements.txt
   ```

3. Create the local PostgreSQL database, migrate, and bootstrap the administrator:

   ```powershell
   python database/scripts/create_database.py
   python backend/manage.py migrate
   python backend/manage.py seed_workboard --email admin@example.com
   ```

   The seed command prompts privately on first creation, provisions the admin's workspace, and ensures Management, Business Analyst, and Developer presets are available. Reruns preserve an existing administrator's credentials and memberships. For automation, inject WORKBOARD_SEED_ADMIN_EMAIL and WORKBOARD_SEED_ADMIN_PASSWORD from a secret store and run seed_workboard --no-input. Never put the password in a command-line argument.

4. Run the backend and frontend in separate terminals:

   ```powershell
   python backend/manage.py runserver 127.0.0.1:8000
   ```

   ```powershell
   cd frontend
   $env:VITE_API_BASE_URL = 'http://127.0.0.1:8000/api/v1'
   npm ci
   npm run dev
   ```

   Open http://127.0.0.1:5173. Allow that origin in Django CORS and CSRF configuration.

## Workspace role presets

Assign presets under **Settings → People & access → Roles & permissions**. Management administers its workspace, Business Analyst works across granted scopes, and Developer has read-only access to its teams and specifically shared work. Use **Collaborating teams** on a task to share only that task. Private List and Project access still applies. Developer assignment is opt-in via ENABLE_DEVELOPER_WORKSPACE_ROLE=true after validating the deployment. No preset grants portal-wide admin access.

## Auth API

Base URL: `/api/v1/auth/`.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | `login/` | Email/password login, access + refresh JWT, profile |
| POST | `register/` | Create a member account with validated password |
| POST | `token/refresh/` | Rotate refresh token and issue a new access token |
| POST | `logout/` | Blacklist the submitted refresh token |
| GET | `me/` | Authenticated profile and permission codes |
| POST | `password-reset/` | Request a reset email (console backend locally) |
| POST | `password-reset/confirm/` | Validate reset token and change password |

## Workspace API

Base URL: `/api/v1/workspaces/`. All routes require authentication.

| Endpoint | Purpose |
| --- | --- |
| `GET /`, `POST /` | List the caller's active memberships or create a workspace with the caller as Owner |
| `GET /{id}/`, `PATCH /{id}/` | Read a workspace or update its name (Owner/Admin only) |
| `GET /{id}/members/` | List active workspace members |
| `GET /{id}/invitations/`, `POST /{id}/invitations/` | List pending invitations or create a seven-day one-time invite link (Owner/Admin; only Owner can grant Admin) |
| `POST /accept-invitation/` | Accept an invitation while signed in with the invited email |
| `POST /{id}/invitations/{invitation_id}/revoke/` | Revoke a pending invitation (Owner/Admin) |
| `PATCH /{id}/members/{membership_id}/` | Change member role or active/suspended state; owner membership is protected |
| `POST /{id}/members/{membership_id}/remove/` | Remove a member from the workspace |
| `GET /audit-events/` | Read the latest 200 workspace audit events (Owner/Admin, selected workspace header) |

Home requests may include `X-Workspace-ID`; the backend rejects a workspace unless the caller has an active membership. Without the header, the first active membership is selected. Every new account receives a private default workspace.

## Home API

Base URL: `/api/v1/home/`. All routes require an authenticated session.

| Endpoint | Purpose |
| --- | --- |
| `overview/` | Dashboard counts, recent tasks and upcoming events |
| `tasks/`, `tasks/{id}/subtasks/` | Create/update/archive tasks and create subtasks |
| `tasks/{id}/add-to-list/`, `tasks/{id}/remove-from-list/` | POST a `list_id` to add or remove an additional List membership; `list_ids` in task responses lists all memberships |
| `task-statuses/` | Per-user custom task statuses |
| `inbox/`, `inbox/{id}/state/`, `inbox/{id}/read/`, `inbox/clear_all/` | Read inbox views; update read state, move or clear items |
| `comments/?section=replies|assigned&read=true|false`, `comments/{id}/read/`, `comments/{id}/resolve/` | Filter task comments by view and read state; update read/resolve state |
| `posts/` | Workspace update CRUD |
| `meetings/` | Local event and notes CRUD |

## Hierarchy API

Base URL: `/api/v1/hierarchy/`. All requests require an active workspace membership, selected with `X-Workspace-ID`.

| Endpoint | Purpose |
| --- | --- |
| `spaces/` | Space create/list/read/update/archive |
| `spaces/{id}/access/` | GET grants; POST `user_id` and Viewer/Editor role; DELETE by `user_id` (owner/admin/Space creator) |
| `folders/` | Nested Folder create/list/read/update/archive; parent must be in the same Space |
| `lists/` | List create/list/read/update/archive in a Space or Folder |
| `groups/` | Group create/list/read/update/archive inside a List |
| `{entity}/{id}/restore/` | Restore an archived hierarchy entity and descendants archived with it |
| `{entity}/reorder/` | Set the complete ordered `ids` array for active siblings under one parent |
| `spaces/{id}/statuses/`, `lists/{id}/statuses/` | GET effective statuses; PUT a `statuses` array with code, name, category and color (owner/admin); Lists may PUT `inherit: true` |

Tasks accept optional `work_list` and `work_group` IDs through `/api/v1/home/tasks/`; the Group must belong to the selected home List. `work_list` is the home List, while `list_ids` includes the home and all additional Lists.

## Verification commands

```powershell
python backend/manage.py check
python backend/manage.py test apps.authentication.tests apps.home.tests apps.workspaces.tests apps.hierarchy.tests
python backend/manage.py makemigrations --check --dry-run
cd frontend
npm test
npm run typecheck
npm run build
```

## Local deployment files

Environment files, Docker Compose files, and the internal docs directory are intentionally kept out of Git.

### SMS gateway acknowledgments

For the verified YourBulkSMS account, configure the application environment with
LOGIN_SMS_ROUTE=2, LOGIN_SMS_SUCCESS_FIELD=Code, and
LOGIN_SMS_SUCCESS_VALUE=001,000. The gateway reports code 000 on this account's
transactional route; the delivery report confirmed delivery. Keep the account's
existing sender, approved DLT template, API key, and signing pepper in the
deployment environment, not in Git. Other gateway accounts should only allow
response codes verified for their own setup.

Restart the application after changing these settings. The Profile enrollment
form waits for gateway acceptance, then lets the signed-in user enter the code.
A public sign-in request continues to use the same generic eligibility response.
