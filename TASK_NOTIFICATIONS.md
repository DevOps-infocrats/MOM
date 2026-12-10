# Desktop task notifications

Primary Inbox is the permanent record. Desktop notifications are an optional additional alert for a browser/device that has explicitly opted in. They may appear when the Workday tab is closed if the browser and operating system can process push notifications. A fully quit browser or disabled background notifications may prevent delivery. Use an HTTPS origin in deployment; localhost is allowed in browsers that treat it as secure.

In Workday, open **Inbox → Enable desktop notifications**, then approve the browser prompt. No task titles, descriptions, or names are shown on the lock screen. Signing out removes this browser's registration. Disable the notifications from Inbox to keep the session signed in without desktop alerts.

## Deploying

1. Install the backend requirements and run `python backend/manage.py migrate`.
2. Generate a stable P-256 private key with `openssl ecparam -name prime256v1 -genkey -noout -out task-push.pem`. Store it outside the source directory and restrict file access to the service account. Never commit or print it.
3. Set `WORKDAY_PUSH_VAPID_PRIVATE_KEY_FILE` to its absolute path and `WORKDAY_PUSH_VAPID_SUBJECT` to an operator contact URI such as `mailto:notifications@example.com` in both the API and the push worker. Restart the API when changing these settings. Changing key pairs requires users to register again.
4. Run `python backend/manage.py run_task_push` as a continuously supervised process next to the API. Use the same application version, database, and VAPID key for both. The worker needs outbound HTTPS to the browser push providers, not webhooks or open inbound ports. `--once` drains ready jobs and exits.
5. Serve the frontend as usual; the root `/task-push-sw.js` asset must remain reachable. Build deployments must ship `frontend/public` through the Vite build.

The device endpoint accepts recognized browser push services only; provider redirects are not followed. The worker retries transient provider failures, drops stale or read notifications, and removes expired subscriptions. A missed desktop notification does not affect Inbox.
