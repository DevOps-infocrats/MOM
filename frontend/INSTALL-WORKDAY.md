# Install Workday

Open your normal Workday URL. The installed app uses the same account, workspace
permissions, and live server data. Open **More → Download app** in the sidebar
to launch the browser install prompt or get device-specific instructions. It doesn't cache task data for offline use.

- **Windows (Edge):** Look for the app icon in the address bar or open
  **Settings and more → More tools → Apps → Install this site as an app**.
  After installing, open Workday from Start or pin it to the taskbar.
- **Windows (Chrome):** Use the install icon in the address bar when offered.
- **Android (Chrome):** Open the browser menu, then select **Install app** or
  **Add to Home screen**, depending on the browser.

Deploy the existing frontend build on the portal's HTTPS origin. For local tests,
use localhost. The web server must serve the manifest and icons as static files
and retain the existing single-page routing and API proxy configuration. No
database changes or new service worker are required.
