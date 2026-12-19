# Basira-PowerShell

A Windows terminal for real PowerShell sessions, with tabs, split panes, sessions that outlive the window, themes and a code editor. Version 0.9.0.

## Requirements
- Windows 10 1809 or later (tested only on Windows 11), x64
- Microsoft Edge WebView2 Runtime (included in Windows 11)
- PowerShell 7 is optional; without it the default profile uses Windows PowerShell 5.1

## Install
Run `artifacts\installer\Basira-PowerShell-0.9.0-x64.msi`. It installs for the current user, without administrator rights, and adds a Start menu entry. The installer is not code-signed, so Windows may warn about it.

Uninstall from *Settings > Apps*. This ends running sessions. Your settings stay in `%LOCALAPPDATA%\Basira-PowerShell`; delete that folder to remove them.

Portable alternative: `artifacts\publish\Basira-PowerShell.exe` is a self-contained single file.

## Build
Needs the .NET 10 SDK; the end-to-end test also needs Node 22 or later and PowerShell 7.
```powershell
.\build.ps1              # build, all tests, publish, installer
.\build.ps1 -SkipTests
dotnet build -c Release; dotnet test -c Release --no-build
node tests/e2e/run.mjs   # opens real windows for about a minute
```
A running background service keeps the built exe locked. If a build fails for that reason, run the built exe with `--stop-broker` (this ends its sessions).

## Use
| Keys | Action |
|---|---|
| Ctrl+Shift+P | Command palette (every action, profile, tab, snippet, workspace) |
| Ctrl+Shift+T / W | New tab / close pane or tab |
| Ctrl+Tab | Next tab |
| Alt+Shift+Plus / Minus | Split right / down |
| Alt+Left / Right | Move between panes |
| Ctrl+Shift+Z | Maximize pane |
| F2 | Rename, color and icon |
| Ctrl+C / Ctrl+V | Copy selection (otherwise interrupt) / paste |
| Ctrl+Shift+F | Search scrollback |
| Ctrl+Shift+H / S | History and favorites / snippets |
| Ctrl+Shift+E | Code editor; in it: Ctrl+S save, F5 run, Ctrl+G go to line, Ctrl+F/H find and replace |
| Ctrl+, | Settings |

Shortcuts can be changed in Settings. Right-click a terminal or a tab for more actions. Drag tabs to reorder them; drag a pane's title bar onto another pane to swap them, or onto a tab or **+** to move it.

**Sessions.** Closing the window leaves shells running and the next start reconnects to them (switch this off in Settings > Sessions). Closing a tab ends its shell unless you choose *Close, keep sessions running*; the ☰ button lists and reopens those. Sessions do **not** survive signing out or restarting Windows.

**Profiles** (Settings > Profiles): executable, arguments, startup directory and command, environment variables (`*NAME=value` is stored encrypted), run as administrator, tab icon and color, import and export.

See [architecture](docs/ARCHITECTURE.md) and [test results and limitations](docs/TESTING.md).
