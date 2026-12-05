# Microsoft Teams, Zoom, and Google Calendar connector setup

The connector code supports delegated OAuth for Microsoft Teams, Zoom, and Google Calendar. Each person connects their own provider account to the active workspace. Provider secrets stay on the backend; do not put them in frontend variables or commit them.

## Microsoft Teams / Microsoft Graph

1. In Microsoft Entra admin center, create an app registration for the organization/account type you will use.
2. Add a **Web** redirect URI matching the backend exactly. Local defaults are `http://127.0.0.1:8000/api/v1/home/teams/callback/`. For deployment use the public HTTPS API hostname and callback path.
3. Create a client secret and configure delegated Microsoft Graph permissions `User.Read` and `Calendars.ReadWrite`. Grant admin consent if the tenant requires it.
4. Configure the backend environment:

```dotenv
MICROSOFT_TENANT_ID=organizations
MICROSOFT_CLIENT_ID=<application-client-id>
MICROSOFT_CLIENT_SECRET=<client-secret-value>
MICROSOFT_REDIRECT_URI=http://127.0.0.1:8000/api/v1/home/teams/callback/
CONNECTOR_TOKEN_ENCRYPTION_KEY=<Fernet key>
FRONTEND_URL=http://localhost:5173
```

Generate an encryption key with `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`. Keep it stable and back it up securely: existing refresh tokens cannot be decrypted if the key is changed. The same key is used for all three providers. For rotation, set `CONNECTOR_TOKEN_ENCRYPTION_KEYS` to a comma-separated Fernet key ring with the new key first and previous key(s) after it; retain old keys until all stored tokens have been re-encrypted.

## Zoom

1. Create an OAuth app in Zoom App Marketplace and enable the account/user meeting APIs needed by this app.
2. Register the same exact backend callback URL as the app redirect URL. The local default is `http://127.0.0.1:8000/api/v1/home/zoom/callback/`.
3. Grant `user:read:user` and `meeting:read:list_meetings` scopes. This server-side confidential-client flow also sends an S256 PKCE challenge and verifier.
4. Configure `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`, `ZOOM_REDIRECT_URI`, and the same `CONNECTOR_TOKEN_ENCRYPTION_KEY` on the backend.

## Google Calendar

1. In Google Cloud Console, enable the **Google Calendar API** for the project that owns the OAuth client.
2. Configure the Google Auth Platform consent screen and audience. Add your account under test users while the app is in testing. For production use with external users, complete any Google verification required for the Calendar scopes.
3. Create an OAuth client of type **Web application**. Add the exact authorized redirect URI `http://localhost:8000/api/v1/home/google/callback/` for local development. For production, use the HTTPS API hostname with the same `/api/v1/home/google/callback/` path.
4. Put the OAuth client ID and secret **value** in the backend environment as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then set `GOOGLE_REDIRECT_URI` to the exact URI registered in Google Cloud. The app requests `openid`, `email`, `profile`, and the read-only `https://www.googleapis.com/auth/calendar.events.readonly` scope.
5. Restart the backend. Open **Connectors → Calendars → Google Calendar → Connect**, sign into the Google account, and approve access. The connector imports events from that account's primary calendar and exposes Google Meet links when an event has one. Use **Sync now** to refresh them later.

While an external OAuth app remains in Testing, Google may expire its Calendar refresh tokens after seven days. Move the app to production and complete verification as required before relying on long-lived calendar sync.

## End-to-end connection flow

1. Restart the backend after changing environment variables; status endpoints should return `configured: true`.
2. Open **More → Apps** or **Connectors**, select a configured provider, and click **Connect**.
3. The backend creates a short-lived OAuth state bound to the signed-in user and active workspace, then redirects to the provider.
4. Sign in and consent at the provider. The callback verifies the one-time state, the initiating browser's short-lived HttpOnly/SameSite cookie, and the stored user/workspace before exchanging the code with PKCE. It fetches account identity, encrypts access and refresh tokens, stores the connection for that user/workspace, and redirects to Connectors.
5. Connection does not import events automatically. Review the connected account and import window, then choose **Sync now** to import or refresh meetings on demand. Access tokens are reused until near expiry; refresh requests are serialized and rotated refresh tokens are saved. Disconnect revokes Zoom/Google when supported, removes local credentials, and leaves imported meeting records.

## Common failures

- **Setup required**: client ID, client secret, redirect URI, or encryption key is missing/invalid. Restart the backend after configuring.
- **Provider redirect URI mismatch**: the URI in Entra, Zoom, or Google Cloud must byte-for-byte match the backend environment value, including scheme, host, path, and trailing slash.
- **Connection error**: verify the app secret is its secret *value*, not its secret ID, and check redirect URL, OAuth account type, consent, and requested scopes.
- **Connected but sync denied**: reconnect and consent to calendar/meeting read permission; inspect backend logs for the sanitized provider status code.
- **Local machine / containers**: `127.0.0.1` is relative to the process receiving the callback. If the browser and backend are on different hosts, register a callback reachable by the browser and routed to the backend.


## Gmail and GitHub account connections

These two cards connect and verify account access. They do not import emails, attachments, repositories, commits, or pull requests, and they do not send email or write to GitHub.

**Gmail:** Enable the Gmail API, configure consent, and create a dedicated Google OAuth web client. Use a separate Google Cloud project from Calendar if you want the two authorizations independently revocable. Register the exact callback `http://localhost:8000/api/v1/home/gmail/callback/` for local development (or the host configured in `GMAIL_REDIRECT_URI`). Set `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REDIRECT_URI` on the backend. The connector uses `gmail.metadata` (a restricted read-only scope), but its check requests only the Gmail profile's email address. Add authorized test users while the app is in testing; follow [Google's verification requirements](https://developers.google.com/workspace/gmail/api/auth/scopes) before exposing it publicly.

**GitHub:** Register a [GitHub App](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app), set `http://127.0.0.1:8000/api/v1/home/github/callback/` as the callback (or use `GITHUB_REDIRECT_URI`), allow expiring user access tokens, and leave repository permissions ungranted for account-only use. Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `GITHUB_REDIRECT_URI` on the backend. Disconnect removes credentials saved by Workboard. To revoke the provider grant as well, remove the app under GitHub Settings.

Both use the shared `CONNECTOR_TOKEN_ENCRYPTION_KEY`. Use the same API hostname for initiation and the OAuth callback, so the original browser's sign-in cookie is available. Restart the backend after changes, then use **Connect**, **Check connection**, or **Disconnect** in Workboard.

## Outlook Calendar, Outlook Mail, and Figma

- **Outlook Calendar:** Register a Web app in [Microsoft Entra](https://learn.microsoft.com/en-us/graph/auth-register-app-v2) with delegated `User.Read` and `Calendars.ReadBasic`. Register `http://localhost:8000/api/v1/home/outlook-calendar/callback/` or the exact `OUTLOOK_CALENDAR_REDIRECT_URI`. Set `OUTLOOK_CALENDAR_CLIENT_ID` and `OUTLOOK_CALENDAR_CLIENT_SECRET`. The optional `OUTLOOK_CALENDAR_TENANT_ID` defaults to `common`; choose an app account type and tenant that support your account.
- **Outlook Mail:** Use delegated `User.Read` and `Mail.ReadBasic`, with `http://localhost:8000/api/v1/home/outlook-mail/callback/` or the exact `OUTLOOK_MAIL_REDIRECT_URI`. Set `OUTLOOK_MAIL_CLIENT_ID`, `OUTLOOK_MAIL_CLIENT_SECRET`, and optionally `OUTLOOK_MAIL_TENANT_ID`. Neither Outlook connection sends mail, changes calendar items, or imports data.
- **Figma:** [Create and publish a Figma OAuth app](https://developers.figma.com/docs/rest-api/oauth-apps/) with only `current_user:read`. Set `FIGMA_CLIENT_ID` and `FIGMA_CLIENT_SECRET`. Register `http://127.0.0.1:8000/api/v1/home/figma/callback/` if allowed by your app setup; otherwise configure `FIGMA_REDIRECT_URI` to the exact reachable HTTPS callback registered with Figma. Use a regular browser, not an embedded web view. Workboard reads the account profile only.

After setting credentials in the backend environment, restart it. These connectors support **Connect**, **Check connection**, and **Disconnect**. Disconnect removes credentials in Workboard; to revoke the grant at Microsoft or Figma, use the provider's app settings.

Other gallery apps remain marked Coming soon; they do not yet have OAuth implementations or working Connect buttons.
