#!/usr/bin/python3
"""Run under dbus-run-session; real GNOME UI and gamma controller, mocked display API only."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

source = Path(__file__).parent
UUID = json.loads((source / "extension/metadata.json").read_text())["uuid"]
with tempfile.TemporaryDirectory(prefix="screen-privacy-shell-") as temporary:
    root = Path(temporary)
    for variable, directory in [("XDG_CONFIG_HOME", "config"), ("XDG_DATA_HOME", "data"),
                                ("XDG_CACHE_HOME", "cache"), ("XDG_RUNTIME_DIR", "runtime")]:
        path = root / directory
        path.mkdir(mode=0o700)
        os.environ[variable] = str(path)
    os.environ["GSETTINGS_BACKEND"] = "keyfile"
    os.environ["LIBGL_ALWAYS_SOFTWARE"] = "1"
    extension = root / "data/gnome-shell/extensions" / UUID
    shutil.copytree(source / "extension", extension)
    shutil.copy2(source / "tests/fake-display.js", extension / "test-display.js")
    code = (extension / "extension.js").read_text().replace(
        "this._connection = Gio.DBus.session;", "this._connection = testDisplay;")
    code = code.replace("Main.notifyError('Screen Privacy', error.message);", "global._screenPrivacyError = error.message;")
    (extension / "extension.js").write_text(code + "\n" + (source / "tests/shell-harness.js").read_text())
    subprocess.run(["glib-compile-schemas", "--strict", str(extension / "schemas")], check=True)
    subprocess.run(["gsettings", "set", "org.gnome.shell", "enabled-extensions", f"['{UUID}']"], check=True)
    log = (root / "shell.log").open("w+")
    shell = subprocess.Popen(["gnome-shell", "--headless", "--no-x11", "--wayland-display=privacy-test",
                              "--virtual-monitor=1280x720"], stdout=log, stderr=log)
    try:
        from gi.repository import Gio, GLib
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)

        def call(destination, path, interface, method, args=None):
            return bus.call_sync(destination, path, interface, method, args, None,
                                 Gio.DBusCallFlags.NONE, 3000, None).unpack()

        def action(method):
            return call("org.local.ScreenPrivacy.Test", "/org/local/ScreenPrivacy/Test",
                        "org.local.ScreenPrivacy.Test", method)

        def snapshot():
            return json.loads(action("Snapshot")[0])

        def wait(check):
            value = None
            for _ in range(200):
                assert shell.poll() is None, "Headless GNOME exited"
                try:
                    value = snapshot()
                    if check(value):
                        return value
                except GLib.Error:
                    pass
                time.sleep(.05)
            raise AssertionError(f"Timed out waiting for extension state: {value}")

        current = wait(lambda v: v["active"] and v["state"] == "off")
        assert current["registered"] and current["restored"] and current["menuItems"] == 1
        assert current["icon"] == "view-reveal-symbolic"
        action("Toggle")
        current = wait(lambda v: v["state"] == "on")
        assert current["black"] and current["switchOn"] and current["icon"] == "view-conceal-symbolic"
        action("Lock")
        current = wait(lambda v: v["active"] and not v["registered"])
        assert current["black"] and current["state"] == "on", "Lock mode must preserve physical privacy"
        action("Unlock")
        wait(lambda v: v["registered"])
        action("Restore")
        current = wait(lambda v: v["state"] == "off")
        assert current["restored"] and not current["switchOn"]
        print("PASS: native menu, icons and rescue binding; lock mode preserves privacy and removes keyboard binding")

        action("FailNext")
        action("Toggle")
        current = wait(lambda v: v["state"] == "error")
        assert current["restored"] and current["switchOn"] and current["icon"] == "dialog-warning-symbolic"
        action("Restore")
        wait(lambda v: v["state"] == "off")
        print("PASS: display failure rolls back hardware and emergency shortcut recovers UI")

        action("BeginEnable")
        call("org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell.Extensions", "DisableExtension",
             GLib.Variant("(s)", (UUID,)))
        current = wait(lambda v: not v["active"] and v["restored"])
        assert not current["registered"]
        assert current["iconsDestroyed"] == current["togglesDestroyed"] == 1
        assert current["toggleSignalCleared"], "Disconnect the switch handler before destroying it"
        call("org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell.Extensions", "EnableExtension",
             GLib.Variant("(s)", (UUID,)))
        current = wait(lambda v: v["active"] and v["state"] == "off")
        assert current["registered"] and current["restored"]
        print("PASS: disabling during activation restores gamma; re-enable defaults off and re-registers shortcut")

        action("BeginEnable")
        call("org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell.Extensions", "DisableExtension",
             GLib.Variant("(s)", (UUID,)))
        call("org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell.Extensions", "EnableExtension",
             GLib.Variant("(s)", (UUID,)))
        current = wait(lambda v: v["active"] and v["state"] == "off")
        assert current["restored"] and current["menuItems"] == 1
        assert current["iconsDestroyed"] == current["togglesDestroyed"] == 2
        assert current["toggleSignalCleared"]
        errors, = call("org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell.Extensions",
                       "GetExtensionErrors", GLib.Variant("(s)", (UUID,)))
        assert not errors, errors
        owned, = call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameHasOwner",
                      GLib.Variant("(s)", ("org.local.ScreenPrivacy",)))
        assert not owned, "No screen privacy service should be needed"
        print("PASS: immediate disable/re-enable race and fully service-free operation")
    except BaseException:
        log.flush()
        log.seek(0)
        print(log.read()[-12000:], file=sys.stderr)
        raise
    finally:
        shell.terminate()
        try:
            shell.wait(timeout=10)
        except subprocess.TimeoutExpired:
            shell.kill()
            shell.wait()
        log.close()
