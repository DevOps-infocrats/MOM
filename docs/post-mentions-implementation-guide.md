# Workspace posts and mentions

## Flow

1. The Posts page loads active workspace members and presents a post composer with channel, post type, title, and body.
2. Typing `@` opens a workspace member picker. Search narrows active members by display name. Selecting a person inserts their readable `@Name` token and stores the member ID separately from the post text.
3. Selecting `@all` marks the post for every active workspace member. The mention preview says who will be notified before publishing.
4. The server validates all selected IDs against active membership in the request's workspace. It stores mention relationships and the `mention_all` flag with the post. Invalid or cross-workspace recipients reject the whole write.
5. On publish, each mentioned member except the author receives a personal Inbox item. `@all` expands to every active workspace member except the author. Editing a post only notifies newly mentioned people; toggling `@all` on sends one workspace-wide notice.
6. The existing inbox read/later/clear actions continue to manage those notifications. Post visibility and publishing permissions remain governed by current workspace policy.

## Data rules

- `HomePost.mentioned_users` is a many-to-many relation; mention identities are not inferred from display text.
- `HomePost.mention_all` is explicit; the literal string `@all` alone does not trigger notifications.
- Recipient validation and fan-out are workspace scoped and exclude suspended members and the author.
- Notifications are personal inbox records. They do not grant access to posts or bypass workspace permissions.
- Post body editing preserves mention relationships unless a replacement mention list is sent.

## Verification and later improvements

- API tests cover individual mention persistence, Inbox delivery, workspace-wide delivery, and active-workspace validation.
- UI tests should cover searching and choosing members, choosing `@all`, publishing, and keeping mentions out of AI/agent assignee controls.
- To make notifications open the exact post, add a typed Inbox reference (`entity_type`, `entity_id`) and route the Inbox item to its post. The current Inbox model stores title and summary only, so notifications are visible but not deep-linked.
- Add pagination or asynchronous fan-out if workspaces grow beyond a few hundred recipients; the current `bulk_create` is suitable for ordinary workspace sizes.
- Consider a permission/rate limit for `@all` if broad mentions become noisy.
