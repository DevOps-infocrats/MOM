# Provider-agnostic OAuth integration plan

## Current implementation

The portal is a Django 5 / Django REST Framework application, not the FastAPI stack in the pasted brief. Microsoft Teams and Zoom currently have separate connection tables, separate OAuth state tables, hand-written token clients, and separate connect/callback implementations. Microsoft uses PKCE; Zoom does not. Both retain only encrypted refresh tokens, refresh on each provider API request, and do not coordinate token rotation. The Connectors page supports those two providers; other gallery entries are intentionally unavailable.

## Implemented in this phase

- Added the shared provider contract, registry, HTTP client, PKCE/state helpers, encrypted token service, and generic workspace/user connection records.
- Added a data migration that copies existing Teams and Zoom connection metadata and encrypted refresh-token ciphertext into the generic store without decrypting it; the legacy tables remain temporarily for safe rollout.
- Routed Microsoft and Zoom connect, callback, status, disconnect, and meeting-sync token access through the shared service. Both use one-time workspace-bound state and PKCE. Access tokens are cached; refresh is serialized per connection and rotated refresh tokens are persisted.
- Added safe Zoom revocation on disconnect, bounded/sanitized provider requests, callback/connect throttling, and optional Fernet key rings for key rotation.
- Kept the existing meeting and Connectors API routes stable. Other providers, webhook subscriptions, and scheduled background synchronization remain later phases and are not shown as working connectors.

## Target structure in this repository

```text
backend/apps/home/integrations/
  base.py          # synchronous Django-compatible OAuth provider contract
  providers.py     # Microsoft Graph and Zoom adapters
  registry.py     # provider lookup and registration
  security.py     # Fernet key rotation, state hashes, PKCE, redirect checks
  service.py       # begin/consume OAuth, persist connections, refresh under row lock
  http.py          # bounded, sanitized form and JSON HTTP helpers
```

The project keeps Django/DRF and PostgreSQL. Provider-specific meeting import and task/MOM features remain in their current modules; only their OAuth and token lifecycle move behind the common layer. A generic connection and OAuth-state model becomes the source of truth, with a data migration that copies existing Teams and Zoom connections without exposing or decrypting their tokens.

## Integration sequence

1. Add the provider contract, registry, shared state/token services, and generic database models.
2. Backfill current Teams and Zoom account/token records; retain old tables for a compatibility window.
3. Move both provider connect/callback/status/disconnect flows to the common service. Require state, PKCE, short expiry, workspace membership, and configured redirect URIs.
4. Cache encrypted access and rotated refresh tokens with expiry; refresh only when near expiry and serialize refresh through a database row lock. Mark failed connections expired and keep errors sanitized.
5. Add bounded HTTP timeouts, constant-time state/signature comparisons where signatures apply, endpoint throttles, safe disconnect/revocation, and production HTTPS checks.
6. Verify existing meeting sync, state mismatch/expiry, token rotation, refresh reuse/concurrency, and workspace isolation.
7. Add new providers by implementing one adapter and registering it. Google, Slack, GitHub, Atlassian, Figma, webhook queues/subscriptions, and scheduled renewal are a follow-on phase; they need provider credentials, provider-specific scopes/webhook contracts, and background-job infrastructure before being represented as working connectors.

## Security and rollout

- Keep provider secrets server-side and use only configured callback URIs.
- Hash OAuth state at rest; consume it once; bind it to the initiating user and workspace; use PKCE for both providers.
- Support a current Fernet key plus previous keys so tokens can be rotated without disconnecting every account.
- Never include access tokens, refresh tokens, authorization codes, or raw provider error descriptions in logs or user-facing errors.
- Existing environment variables continue to work. New deployments should configure `CONNECTOR_TOKEN_ENCRYPTION_KEY`; production callback URIs must use HTTPS.
- The data migration copies encrypted refresh-token ciphertext as-is, so rollout does not require provider re-consent.

## Acceptance criteria

- Existing Teams and Zoom connections remain connected after migration.
- OAuth state is single-use, expires, is provider-specific, and requires PKCE.
- Connections and tokens are isolated by workspace, user, and provider.
- Access tokens are reused until within two minutes of expiry; concurrent refresh attempts cannot overwrite a rotated refresh token.
- Connect, callback errors, status, disconnect, and meeting sync preserve the existing Connectors UI contract.
- A new provider can be added without duplicating state, encryption, persistence, or refresh logic.
