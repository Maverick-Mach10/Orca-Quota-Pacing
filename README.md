# Orca Quota Pacing

Free, read-only quota pacing for [Orca](https://github.com/stablyai/orca). A standalone local Orca `worker-panel` plugin (`trusted-worker`) plus a zero-token PowerShell script that show each agent pool's window, used and remaining %, time left, and a pace verdict: `SURPLUS`, `ON PACE`, `THROTTLE` or `WAIT RESET`.

- **How it works:** the plugin runs `check_orca_quota.ps1 -Json` from the plugin folder and reads `%APPDATA%\orca\orca-usage-readings.json` read-only. It makes no network calls.
- **Permissions:** `storage:own` only (no terminal, agent, workspace, settings or network capabilities).
- **Script on its own:** `pwsh -File .\check_orca_quota.ps1` (add `-Json` for JSON output).

## Installation

1. Install it from Orca's plugin directory, or run `orca plugin install Maverick-Mach10/Orca-Quota-Pacing`.
2. Review Orca's approval prompt and approve it. The plugin runs its own worker process, so Orca asks first.
3. Open the plugin's panel from the right sidebar.

## Development

Run these in this folder:

```powershell
orca plugin validate .
orca plugin test .
orca plugin check .
```

## License

MIT. Free to use and modify, as long as the copyright notice in `LICENSE` stays, which credits the author.
