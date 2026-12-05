# Overview dashboard cards: analysis and implementation flow

## What the reference screens show

The screenshots describe an **Add Card gallery** opened from the workspace Overview. It has a category rail, searchable card catalog, visual previews, and a close action. Categories shown are Featured, Overview, AI Cards, Custom, Sprints, Statuses, Tags, Assignees, Priorities, Time Tracking, Tables, and Embeds and Apps. A card is meant to be selected and placed on the dashboard, then read live workspace data and expose useful follow-up actions.

## Current product baseline

The Overview page already has workspace totals, completion, recent tasks, an urgent-work preview, and upcoming meetings. The Overview endpoint returns aggregate counts, up to six recent tasks, upcoming meetings, and task statuses. It does not return all task rows or member roster. Task and member endpoints exist, so richer task cards can use those sources. There is no AI generation service, dedicated sprint entity, dashboard card catalog, or persisted Overview layout today. List groups named for sprints can be inferred from task metadata but are not a governed sprint lifecycle.

## User flow

1. User opens Overview and selects **Add card**.
2. A centered gallery opens with category navigation and search. Each card preview states the data and action it provides.
3. Selecting a supported card adds it to the current user's Overview in the current workspace. Configurable cards first collect their required settings (for example, chart dimension or external URL).
4. The dashboard requests the required source data and renders an empty, loading, or error state as appropriate. It never presents sample values as workspace results.
5. A card's own controls filter or navigate to matching tasks, open task details, open the calendar, or open an external link. Removing a card edits the layout, not task data.
6. Layout changes persist for this user and workspace. Switching workspace loads that workspace's configuration.

## Data and permission rules

- Aggregate tiles use the authorized Overview API response.
- Task views use the existing workspace-scoped task endpoint; all nested subtasks are flattened only for analytics and remain navigable to their task detail.
- Assignee summaries use active workspace members and visible task assignee IDs. Unknown or inaccessible users are never enumerated from task payloads.
- Meeting cards use the existing workspace-scoped meeting data and respect the existing provider/MOM permissions.
- Card layouts are private preferences keyed by user and workspace. They do not grant access to data; every card query still passes through normal workspace authorization.
- External links require HTTPS and open in a new tab with `noopener noreferrer`. Arbitrary HTML/iframe embedding is excluded until an allowlist and sandbox policy exist.

## Card availability

### Live cards implemented from current data

- Workspace totals and completion
- Recent tasks and upcoming meetings
- Tasks due soon
- Workload by status and priority
- Tasks by assignee
- Tags in use
- Sprint-like work groups (clearly labelled as groups until a real sprint model exists)
- Estimated time
- Searchable task table
- Custom chart from task status, priority, assignee, team, or tag dimensions
- External links/bookmarks

### Intentionally unavailable until the backing capability exists

- AI Brain, AI standup, and AI project updates require a configured AI provider and a governed prompt/data policy.
- Actual tracked-time reporting requires a batched aggregate endpoint; estimates must not be labelled as actual time.
- Portfolio and sprint planning require explicit portfolio/sprint data models, ownership, date ranges, and lifecycle APIs.
- Arbitrary embedded applications require a provider allowlist, safe sandboxing, and lifecycle controls.

The gallery may show these with a clear unavailable reason, but cannot add them as working cards until those dependencies are implemented.

## Implementation sequence

1. Define a versioned widget schema: stable widget key, card type, settings, and position. Validate card types and settings on the server.
2. Persist the layout per workspace member. Return an empty layout for a new workspace; the client supplies sensible default cards without overwriting the user's saved layout.
3. Build the App Center-style gallery with search, category filters, selected/added state, setup flow for configurable cards, and disabled capability explanations.
4. Implement the responsive dashboard grid and data selectors. Keep data loading centralized and derive chart/table rows from authorized API data.
5. Add remove, move/reorder, and per-card settings controls. Save changes optimistically with rollback on API failure.
6. Add API tests for preference isolation/validation and UI tests for gallery search, add/configure/remove, workspace switching, and card data actions.
7. Add later providers incrementally only when they have a real data API and permission-aware empty/error states.

## This implementation's boundary

The implementation uses the existing overview, task, member, and meeting APIs; saves personal layouts in the database; and implements the live cards listed above. It does not misrepresent AI, actual-time, portfolios, or arbitrary embeds as functional features. Those remain explicitly unavailable until their required services and data contracts are implemented.
