# AtmosX

AtmosX is a severe-weather radar **simulation**. All weather, warnings and alerts in it are simulated and are not real-world alerts.

This repository is the update channel for the AtmosX Windows app:

- `manifest.json` lists the current version and a SHA-256 checksum for every app file.
- `app/` holds the app files themselves.

When AtmosX opens, it compares this manifest with its own files, downloads only the files that changed, checks each one against its checksum, and switches to the new version the next time it restarts. Saved scenarios and settings are not touched.
