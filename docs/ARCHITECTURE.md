# Architecture

```
Window process (Basira.App)                     Session service (same exe, --broker)
  wwwroot (WebView2)  <-- JSON -->  MainWindow  <-- named pipe -->  Broker -- ConPtySession -- ConPTY -- pwsh
  tabs, panes, settings, editor     files, clipboard, tray, DPAPI
```

| Part | Contents |
|---|---|
| `src/Basira.Core` | `ConPtySession` (pseudoconsole), `Broker` / `BrokerClient` / `Protocol`, `Launch` (command lines, shell integration), `Files` (settings store, log filter, editor encodings) |
| `src/Basira.App` | WPF host (`MainWindow`), entry point (`App`), web UI in `wwwroot` |
| `tests` | xUnit tests with real shells and pipes; `e2e/run.mjs` drives the real app |
| `installer`, `build.ps1` | MSI (WiX 5) and release build |

**Sessions.** The service owns every shell. It keeps the last 2 MB of each session's output and replays it when a window reconnects. It exits after 10 seconds with no window and nothing running. Output queues are bounded at every step, so a fast command is slowed down instead of filling memory.

**Shell integration.** PowerShell is started with a small `-Command` that wraps your existing prompt to report the current directory and the last command. It is skipped if a profile's arguments use `-Command`, `-File`, `-EncodedCommand` or `-NonInteractive`.

**Data** (`%LOCALAPPDATA%\Basira-PowerShell`): `settings.json`, `state-N.json` (one layout per window), `history.json`, `errors.log`. Writes are atomic; a damaged file is renamed to `.bad`. `BASIRA_DATA_DIR` moves the folder (used by tests).

## Security
- The pipe accepts only the same Windows user at the same elevation level.
- The page is bundled, has a strict content security policy, and cannot navigate elsewhere. Text from files, shells and profiles is never inserted as HTML.
- The page can read or write only files the user picked in a dialog (or that were open in the editor before).
- Elevation is always explicit: an administrator profile opens a new window through the Windows permission prompt. That window does not save settings, and its sessions end when it closes.
- Encrypted environment values use DPAPI for the current user. The shell receives them as ordinary environment variables.
- Anything running as your user can edit your settings, including a profile's startup command, just as it can edit your PowerShell profile. This matters when you open an administrator window.

## Bundled
xterm.js 6.0.0 with fit and search add-ons, and Monaco Editor 0.52.2 (all MIT), in `wwwroot/vendor`. No network access is needed to run.
