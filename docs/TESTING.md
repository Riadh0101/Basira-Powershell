# Test results (2026-12-19, Windows 11, PowerShell 5.1 and 7.6.11)

## Automated
- **35/35** xUnit tests: real shells through a real pseudoconsole and a real broker pipe.
- **16/16** end-to-end checks on the build and on the published single-file exe: PowerShell 7 session, Ctrl+C, directory and history tracking, tabs, split panes, profiles and encrypted values, themes, palette, search, snippets, workspaces, editor (highlight, restore, run, save), second window, reconnect after closing the window, detach and terminate, service crash recovery, no page errors.

## Checked by hand-written script
MSI install, start, window close with the session left running, and uninstall (service and shell ended, files and shortcut removed).

## Not tested
- Anything behind a Windows file dialog: Open, Save as, output export, logging to file, profile import and export, background image.
- Copy and paste, and real mouse gestures (dragging tabs, panes and dividers; the underlying actions are tested).
- Administrator windows, system tray, notifications, always on top, window opacity.
- Full-screen console programs, PowerShell Remoting, SSH.
- Windows 10, high-DPI changes, very long sessions, memory use under load.

## Not implemented
- Mica / Acrylic backdrops. Transparency is whole-window opacity only.
- Hosting an administrator session in a tab beside normal ones (it opens a separate window).
- Code signing.

## Known limitations
- Arabic is shaped correctly in simple lines, but xterm.js has no bidirectional layout: mixed-direction lines, cursor movement and selection may be wrong.
- Sessions do not survive sign-out, restart, or a crash of the session service.
- Reconnecting replays recent output; a full-screen program may need a window resize to redraw.
- Each shell has its own in-memory history, but PowerShell's saved history file is shared, as usual.
- CPU and memory shown are for the shell process only, not its child programs.
- Logging runs only while the window is open.
- A window opened with *New window* restores its tabs only when a second window is opened again.
