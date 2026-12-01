# Screen Privacy

A standalone GNOME Shell 46–51 extension that blacks out physical displays while
remote desktop capture stays visible. No background service or TeamViewer
integration is needed.

## Use

- **Open eye:** physical displays are visible.
- **Crossed-out eye:** physical displays are black.
- **Loading icon:** a change is in progress.
- **Warning icon:** a display change failed; turn the switch off to restore.

Click the icon and toggle **Black screen**. The panel has no text label and the
menu has the switch followed by **Settings**. Click outside or press Escape to close the menu.
**Ctrl+Alt+B** restores visibility and never enables privacy. The shortcut works
in the unlocked desktop, overview, and panel menus. Locking the session disables
the extension and restores the physical displays. After unlocking, the extension
starts with privacy off. Disabling the extension also restores the displays.

**Settings → Automatic** is off by default. Enable it to black out the
physical displays when GNOME detects screen sharing or remote access, including
an already active session. The displays are restored when the last sharing
session ends or when you turn the option off. This follows Mutter's sharing
session signals, without polling or checking for a particular remote application.

The panel switch and emergency shortcut remain available in automatic mode.
Restoring visibility manually keeps it visible until all current sharing sessions
end; a new sharing period can then enable privacy again. Re-enabling the extension
with an active sharing session also reapplies automatic privacy.

Detection requires GNOME's screen-sharing APIs on Wayland. Applications that
bypass those APIs cannot be detected. Screen sharing in a browser or meeting app
can trigger the option too; recordings marked as local recordings are ignored.

In **Settings**, click the shortcut to record a new combination. Use an unused
Ctrl/Alt/Super combination or a function key. Press Escape to cancel or use the
reset button to restore Ctrl+Alt+B. Changes take effect immediately and persist
across logins. Single-letter shortcuts are rejected to preserve normal typing.
If GNOME asks to inhibit shortcuts, allow it while recording; the capture is
released when the dialog closes.

This is visual privacy, not an input lock: the local keyboard and mouse remain
usable. Compatible gamma control is required. Automated Wayland tests cover GNOME
46–51; physical display behavior has been verified on GNOME 50 Wayland.
HDR, Xorg, and recovery from a hard compositor crash are unverified.

## Install

Download the ZIP from [GitHub Releases](https://github.com/nguyencobap/gnome-screen-privacy/releases), then run:

```sh
gnome-extensions install --force screen-privacy@nguyencobap.github.io.shell-extension.zip
```

Log out and log back in, then enable **Screen Privacy** in the Extensions app.
The public UUID is `screen-privacy@nguyencobap.github.io`.

For an earlier development installation, turn privacy off and disable
`screen-privacy@local` before enabling the public extension. Do not enable both.

## Build and test

Local dependencies: GNOME Shell 46–51, GJS, GLib tools, Python 3 with PyGObject,
D-Bus, xdg-desktop-portal, make, curl, and jq. Python is used only for tests.

```sh
make ci
```

This tests the gamma controller and an isolated GNOME Shell session, then builds
`dist/screen-privacy@nguyencobap.github.io.shell-extension.zip`. The ZIP contains
only runtime JavaScript, metadata, the keybinding schema, and the GPL license.

To use the GNOME 50 environment from GitHub CI:

```sh
docker build -t screen-privacy-ci -f .github/Dockerfile .
docker run --rm screen-privacy-ci
```

Tests cover multiple outputs, private atomic backups, hotplug, rapid requests,
rollback on error, native menu/icon states, rescue-key registration, restoration
on lock and privacy off after unlock, shortcut recording/reset with real GTK
preferences and virtual key events, and disable/re-enable during an activation.
Automatic privacy is tested with real Mutter remote-desktop and screen-cast
sessions, multiple clients, abrupt client exit, manual restore, active-session
discovery, recording exclusion, and signal cleanup. Only the display API is
mocked in the isolated Shell test. Physical gamma on/off and exact restoration
were also checked on a two-monitor GNOME 50 Wayland host.

The implementation makes asynchronous calls to Mutter's display API to avoid
blocking GNOME Shell. Original ramps are saved under
`XDG_RUNTIME_DIR/screen-privacy-gamma.json` before any display is changed. Requests
are serialized, including cleanup after a pending activation. An inactive output
keeps its saved ramps until it returns. A failed activation attempts restoration;
a same-compositor re-enable also retries any saved restoration.

## CI and releases

Pushes to `main` and pull requests run tests and package validation on GNOME Shell
46, 47, 48, 49, 50, and 51 using pinned Ubuntu Docker images. Each job checks the
installed Shell version against its matrix target. The verified ZIP from GNOME
50 is available as the workflow's **extension** artifact; releases require every
matrix job to pass. Actions are pinned to commit hashes.

To release, update `version-name` in `extension/metadata.json`, commit it, and
push a matching tag:

```sh
git tag v0.4.0
git push origin main v0.4.0
```

CI rejects a tag that differs from `version-name`. A passing tag build creates a
GitHub Release and attaches the ZIP. GNOME assigns its own internal submission
`version`; do not add that field to the source metadata.

## License

[GPL-3.0-or-later](LICENSE). Copyright 2026 nguyencobap.
