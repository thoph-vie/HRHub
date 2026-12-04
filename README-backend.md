# CCL Regional HR Hub V9 backend

`server.js` is the Debian-compatible entry point and runs the V9 HTML with a Node.js 24 built-in SQLite database. No npm packages are required.

## Start

1. Set `email` and a unique password of 8 to 512 characters in `admin-config.json`.
2. Keep `server.js`, `server.cjs`, `regional-records.cjs`, `app-state.cjs`, `CCL_Regional_HR_Hub_V9.html`, and `admin-config.json` in the same folder.
3. Start with `node server.js`. The default port is 3001 and the default address is localhost.
4. For access over the private network, start with `HR_HUB_HOST=0.0.0.0 PORT=3001 node server.js` and open `http://<Debian-IP>:3001`. For Internet access, put the app behind HTTPS and keep port 3001 restricted to the reverse proxy.

`admin-config.json` remains the source for the HR Admin email and password. The password can also be changed in the app; that change is saved to the config file. Protect this file and the SQLite database from other system users.

## V9 capabilities

- Server sign-in, account management, HR/Admin/Management roles, and server-side country access checks.
- Shared monthly country reports with draft/submitted states, revision conflict checks, HR Control approval, locking, reopening, and audit history.
- Shared HR Process Comparison and Job Description Library records, Revise flows, comments/status review, archiving, download of uploaded originals, and removal of individual uploaded versions by the owning Country HR or Admin.
- Shared People & Labor monthly country records, Excel imports, direct edits, and submission state across browsers through the `site_monthly` SQLite table.
- Shared Regional Initiatives, Knowledge & Support, Site Updates, Talent Strategy, ranking targets/history, custom JD positions, and People submission flags through SQLite `app_state`; other browsers load the latest server copy after sign-in.
- Uploaded originals are stored in SQLite as binary attachments (10 MB per file).

After the Node update, an Admin sign-in prompts to copy local data into any shared tables that are still missing from SQLite. Accept this prompt in the browser with the authoritative data. Existing server records are retained when the same table already has data. Later sign-ins read the shared copy from the server; country HR updates are limited to their own country.

## Moving from the previous backend

On its first start, V9 imports accounts, HR Process and JD records, and available original files from the existing `server-data/` JSON store and `server-data/uploaded-files/`. It also imports the existing country summary values into the current reporting month. Legacy files are kept in place; the migration marker prevents duplicate imports. Old JSON, file folders, and audit/history remain available as a backup and are not deleted.

Copy the existing `server-data/` folder and `admin-config.json` to the V9 server before first start. The new `regional.sqlite` is created beside the app. Do not remove the old folder until you have checked accounts and uploaded records in V9 and made a separate backup.

## Backup

Stop the service and copy `regional.sqlite` together with `admin-config.json`. Keep the `server-data/` migration source until the cutover is verified. If using a reverse proxy, use HTTPS; bearer sessions are held in memory and end when the service restarts.
