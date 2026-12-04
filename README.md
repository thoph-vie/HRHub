# CCL Regional HR Hub — Node.js version

## Requirements

- Node.js 24.x (uses the built-in `node:sqlite` module; no npm packages are required)
- Windows, Debian, Ubuntu, or another supported Node.js platform

## First run

1. Copy `admin-config.example.json` to `admin-config.json`.
2. Edit `admin-config.json` with the admin email and a unique password of at least 8 characters. Do not commit this file.
3. Start the service with `node server.js`.
4. The default address is `http://127.0.0.1:3001`. To allow other computers on the LAN, set `HR_HUB_HOST=0.0.0.0`; set `PORT` only if you need a different port.
5. The database `regional.sqlite` is created beside the app on first run. Keep it on a persistent disk and back it up together with `admin-config.json`.

Windows PowerShell example for LAN access:

```powershell
$env:HR_HUB_HOST = '0.0.0.0'
node .\server.js
```

Debian/Ubuntu example for LAN access:

```sh
HR_HUB_HOST=0.0.0.0 node server.js
```

For Internet-facing use, put the app behind HTTPS via a reverse proxy. Do not expose the SQLite file or `admin-config.json` through a web server.

## Files

- `server.js`: Node.js entry point (default port 3001)
- `server.cjs`: HTTP API, authentication, and SQLite initialization
- `regional-records.cjs`: HR Process/JD records and uploaded file handling
- `app-state.cjs`: shared application state persistence
- `CCL_Regional_HR_Hub_V9.html`: browser interface
- `admin-config.example.json`: safe template; copy it to the ignored local `admin-config.json`

Legacy HTML exports and old JSON data are intentionally not part of this Node.js package. Existing deployment data should be backed up and migrated separately.
