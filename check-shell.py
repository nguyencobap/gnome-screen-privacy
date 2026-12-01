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
metadata = json.loads((source / "extension/metadata.json").read_text())
UUID = metadata["uuid"]
shell_version = subprocess.check_output(["gnome-shell", "--version"], text=True).strip()
shell_major = shell_version.split()[2].split(".")[0]
assert shell_major in metadata["shell-version"], f"Unsupported test environment: {shell_version}"
expected = os.environ.get("EXPECTED_SHELL_VERSION")
assert not expected or shell_major == expected, f"Expected Shell {expected}, got {shell_version}"
print(f"PASS: {shell_version} matches supported metadata and CI target", flush=True)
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
    applications = root / "data/applications"
    applications.mkdir()
    (applications / "org.local.ScreenPrivacy.PreferencesTest.desktop").write_text(
        "[Desktop Entry]\nType=Application\nName=Screen Privacy Settings Test\nExec=true\n")
    subprocess.run(["glib-compile-schemas", "--strict", str(extension / "schemas")], check=True)
    # Headless software rendering must not depend on startup animation frame callbacks.
    subprocess.run(["gsettings", "set", "org.gnome.desktop.interface", "enable-animations", "false"], check=True)
    subprocess.run(["gsettings", "set", "org.gnome.shell", "enabled-extensions", f"['{UUID}']"], check=True)
    log = (root / "shell.log").open("w+")
    shell = None
    permission_store = subprocess.Popen(["/usr/libexec/xdg-permission-store"], stdout=log, stderr=log)
    prefs = None
    try:
        import gi
        gi.require_version("Gdk", "4.0")
        from gi.repository import Gio, GLib, Gdk
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)

        def call(destination, path, interface, method, args=None):
            return bus.call_sync(destination, path, interface, method, args, None,
                                 Gio.DBusCallFlags.NONE, 3000, None).unpack()

        # Seed consent only in the private service we launched, never the user's portal store.
        for _ in range(100):
            assert permission_store.poll() is None, "Private permission store exited"
            try:
                pid, = call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus",
                            "GetConnectionUnixProcessID",
                            GLib.Variant("(s)", ("org.freedesktop.impl.portal.PermissionStore",)))
                if pid == permission_store.pid:
                    break
                raise AssertionError("Refusing to write to a permission store outside the test")
            except GLib.Error:
                time.sleep(.05)
        else:
            raise AssertionError("Private permission store did not start")
        call("org.freedesktop.impl.portal.PermissionStore", "/org/freedesktop/impl/portal/PermissionStore",
             "org.freedesktop.impl.portal.PermissionStore", "SetPermission",
             GLib.Variant("(sbssas)", ("gnome", True, "shortcuts-inhibitor",
                                      "org.local.ScreenPrivacy.PreferencesTest.desktop", ["GRANTED"])))
        shell = subprocess.Popen(["gnome-shell", "--headless", "--no-x11", "--wayland-display=privacy-test",
                                  "--virtual-monitor=1280x720"], stdout=log, stderr=log)

        def action(method, args=None):
            return call("org.local.ScreenPrivacy.Test", "/org/local/ScreenPrivacy/Test",
                        "org.local.ScreenPrivacy.Test", method, args)

        def snapshot():
            return json.loads(action("Snapshot")[0])

        def wait(check, getter=snapshot, timeout=10):
            value = None
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                assert shell.poll() is None, "Headless GNOME exited"
                try:
                    value = getter()
                    if check(value):
                        return value
                except GLib.Error:
                    pass
                time.sleep(.05)
            raise AssertionError(f"Timed out waiting for extension state: {value}")

        # Cold software-rendered Shell startup can exceed the UI action timeout on CI.
        current = wait(lambda v: v["active"] and v["state"] == "off" and not v["startingUp"], timeout=60)
        assert not current["animationsEnabled"], "Headless tests require animations to be disabled"
        assert current["registered"] and current["restored"] and current["menuItems"] == 2
        assert current["menuLabels"] == ["Black screen", "Settings"]
        info, = call("org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell.Extensions",
                     "GetExtensionInfo", GLib.Variant("(s)", (UUID,)))
        assert info["hasPrefs"], "GNOME must discover the preferences entry point"
        action("Settings")
        assert snapshot()["preferencesRequested"] == 1
        assert current["icon"] == "view-reveal-symbolic"
        action("Toggle")
        current = wait(lambda v: v["state"] == "on")
        assert current["black"] and current["switchOn"] and current["icon"] == "view-conceal-symbolic"
        action("PressKeys", GLib.Variant("(au)", ([Gdk.KEY_Control_L, Gdk.KEY_Alt_L, Gdk.KEY_b],)))
        current = wait(lambda v: v["state"] == "off")
        assert current["restored"] and not current["switchOn"]
        action("Toggle")
        wait(lambda v: v["state"] == "on")
        action("Lock")
        current = wait(lambda v: not v["active"] and v["restored"])
        assert not current["registered"] and current["menuItems"] == 0
        action("Unlock")
        current = wait(lambda v: v["active"] and v["state"] == "off" and v["registered"])
        assert current["restored"] and not current["switchOn"], "Unlock must leave privacy off"
        print("PASS: native menu, icons and rescue binding; locking restores displays and unlocking leaves privacy off")

        def prefs_action(method, args=None):
            return call("org.local.ScreenPrivacy.PreferencesTest", "/org/local/ScreenPrivacy/PreferencesTest",
                        "org.local.ScreenPrivacy.PreferencesTest", method, args)

        def prefs_snapshot():
            return json.loads(prefs_action("Snapshot")[0])

        def launch_prefs():
            env = dict(os.environ, GDK_BACKEND="wayland", WAYLAND_DISPLAY="privacy-test")
            for key, path in [("GI_TYPELIB_PATH", "/usr/lib/gnome-shell/girepository-1.0"),
                              ("LD_LIBRARY_PATH", "/usr/lib/gnome-shell")]:
                env[key] = os.pathsep.join(filter(None, [path, env.get(key)]))
            return subprocess.Popen(["gjs", "-m", str(source / "tests/prefs-runner.js"), str(extension)],
                                    env=env,
                                    stdout=log, stderr=log)

        prefs = launch_prefs()
        current = wait(lambda v: v["changeButton"] and v["resetButton"], prefs_snapshot)
        assert current["shortcut"] == ["<Primary><Alt>b"]
        action("FocusPreferences")
        wait(lambda v: v["focusTitle"] == "Screen Privacy" and not v["overviewVisible"])
        prefs_action("Record")
        wait(lambda v: v["dialog"] and v["inhibited"] and v["dialogFocused"], prefs_snapshot)
        prefs_action("Key", GLib.Variant("(uu)", (Gdk.KEY_a, 0)))
        prefs_action("Key", GLib.Variant("(uu)", (Gdk.KEY_A, int(Gdk.ModifierType.SHIFT_MASK))))
        current = prefs_snapshot()
        assert current["dialog"] and current["shortcut"] == ["<Primary><Alt>b"], "Reject ordinary typing keys"
        prefs_action("Key", GLib.Variant("(uu)", (Gdk.KEY_Escape, 0)))
        wait(lambda v: not v["dialog"] and not v["inhibited"], prefs_snapshot)
        prefs_action("Record")
        wait(lambda v: v["dialog"] and v["inhibited"] and v["dialogFocused"], prefs_snapshot)
        action("PressKeys", GLib.Variant("(au)", ([Gdk.KEY_Control_L, Gdk.KEY_Alt_L, Gdk.KEY_p],)))
        current = wait(lambda v: not v["dialog"] and not v["inhibited"], prefs_snapshot)
        changed = current["shortcut"]
        assert changed == ["<Control><Alt>p"] and current["label"] == changed[0]
        wait(lambda v: v["shortcut"] == changed)
        wait(lambda v: v["actionMode"] == 1)
        action("Toggle")
        wait(lambda v: v["state"] == "on")
        action("PressKeys", GLib.Variant("(au)", ([Gdk.KEY_Control_L, Gdk.KEY_Alt_L, Gdk.KEY_b],)))
        time.sleep(.2)
        assert snapshot()["state"] == "on", "Old shortcut must stop working after an edit"
        action("PressKeys", GLib.Variant("(au)", ([Gdk.KEY_Control_L, Gdk.KEY_Alt_L, Gdk.KEY_p],)))
        wait(lambda v: v["state"] == "off")
        prefs_action("Close")
        prefs.wait(timeout=5)
        assert prefs.returncode == 0
        prefs = launch_prefs()
        current = wait(lambda v: v["shortcut"] == changed, prefs_snapshot)
        assert current["label"] == changed[0], "Shortcut must persist when preferences reopen"
        action("FocusPreferences")
        wait(lambda v: v["focusTitle"] == "Screen Privacy" and not v["overviewVisible"])
        prefs_action("Record")
        wait(lambda v: v["dialog"] and v["inhibited"] and v["dialogFocused"], prefs_snapshot)
        prefs_action("Key", GLib.Variant("(uu)", (Gdk.KEY_F12, 0)))
        wait(lambda v: not v["dialog"] and not v["inhibited"] and v["shortcut"] == ["F12"], prefs_snapshot)
        wait(lambda v: v["actionMode"] == 1)
        wait(lambda v: v["shortcut"] == ["F12"])
        action("Toggle")
        wait(lambda v: v["state"] == "on")
        action("PressKeys", GLib.Variant("(au)", ([Gdk.KEY_F12],)))
        wait(lambda v: v["state"] == "off")
        prefs_action("Reset")
        wait(lambda v: v["shortcut"] == ["<Primary><Alt>b"], prefs_snapshot)
        wait(lambda v: v["shortcut"] == ["<Primary><Alt>b"])
        action("Toggle")
        wait(lambda v: v["state"] == "on")
        action("PressKeys", GLib.Variant("(au)", ([Gdk.KEY_Control_L, Gdk.KEY_Alt_L, Gdk.KEY_b],)))
        wait(lambda v: v["state"] == "off")
        prefs_action("Close")
        prefs.wait(timeout=5)
        prefs = None
        print("PASS: real preferences recorder, validation, cancel, persistence, live rebinding, function key and default reset")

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
        assert current["iconsDestroyed"] == current["togglesDestroyed"] == 2
        assert current["toggleSignalCleared"], "Disconnect the switch handler before destroying it"
        assert current["preferencesDestroyed"] == 2 and current["preferencesSignalCleared"]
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
        assert current["restored"] and current["menuItems"] == 2
        assert current["iconsDestroyed"] == current["togglesDestroyed"] == 3
        assert current["toggleSignalCleared"]
        assert current["preferencesDestroyed"] == 3 and current["preferencesSignalCleared"]
        # Exercise Mutter's native controller with real remote desktop sessions.
        prefs = launch_prefs()
        current = wait(lambda v: v["automaticSwitch"], prefs_snapshot)
        assert not current["automatic"] and not snapshot()["automatic"], "Automatic privacy defaults off"
        action("FocusPreferences")
        wait(lambda v: v["focusTitle"] == "Screen Privacy" and not v["overviewVisible"])

        def remote_start(connection=bus):
            path, = connection.call_sync("org.gnome.Mutter.RemoteDesktop", "/org/gnome/Mutter/RemoteDesktop",
                                         "org.gnome.Mutter.RemoteDesktop", "CreateSession", None, None,
                                         Gio.DBusCallFlags.NONE, 3000, None).unpack()
            connection.call_sync("org.gnome.Mutter.RemoteDesktop", path,
                                 "org.gnome.Mutter.RemoteDesktop.Session", "Start", None, None,
                                 Gio.DBusCallFlags.NONE, 3000, None)
            return path

        def remote_stop(path):
            call("org.gnome.Mutter.RemoteDesktop", path,
                 "org.gnome.Mutter.RemoteDesktop.Session", "Stop")

        first = remote_start()
        current = wait(lambda v: v["remoteSessions"] == 1)
        assert current["state"] == "off", "Manual mode must ignore remote sessions"
        prefs_action("Automatic", GLib.Variant("(b)", (True,)))
        wait(lambda v: v["automatic"] and v["state"] == "on" and v["black"])
        action("PressKeys", GLib.Variant("(au)", ([Gdk.KEY_Control_L, Gdk.KEY_Alt_L, Gdk.KEY_b],)))
        wait(lambda v: v["state"] == "off" and v["restored"])
        second = remote_start()
        current = wait(lambda v: v["remoteSessions"] == 2)
        assert current["state"] == "off", "Manual restore must survive additional handles"
        remote_stop(first)
        current = wait(lambda v: v["remoteSessions"] == 1)
        assert current["state"] == "off"
        remote_stop(second)
        wait(lambda v: v["remoteSessions"] == 0 and v["state"] == "off")

        first = remote_start()
        wait(lambda v: v["remoteSessions"] == 1 and v["state"] == "on" and v["black"])
        second = remote_start()
        wait(lambda v: v["remoteSessions"] == 2)
        remote_stop(first)
        current = wait(lambda v: v["remoteSessions"] == 1)
        assert current["state"] == "on", "Keep privacy while another sharing session remains"
        remote_stop(second)
        wait(lambda v: v["remoteSessions"] == 0 and v["state"] == "off" and v["restored"])

        sharing, = call("org.gnome.Mutter.ScreenCast", "/org/gnome/Mutter/ScreenCast",
                        "org.gnome.Mutter.ScreenCast", "CreateSession", GLib.Variant("(a{sv})", ({},)))
        call("org.gnome.Mutter.ScreenCast", sharing, "org.gnome.Mutter.ScreenCast.Session", "Start")
        wait(lambda v: v["remoteSessions"] == 1 and v["state"] == "on")
        call("org.gnome.Mutter.ScreenCast", sharing, "org.gnome.Mutter.ScreenCast.Session", "Stop")
        wait(lambda v: v["remoteSessions"] == 0 and v["state"] == "off" and v["restored"])

        action("Recording", GLib.Variant("(b)", (True,)))
        current = snapshot()
        assert current["remoteSessions"] == 0 and current["state"] == "off", "Ignore marked local recordings"
        action("Recording", GLib.Variant("(b)", (False,)))

        peer = Gio.DBusConnection.new_for_address_sync(os.environ["DBUS_SESSION_BUS_ADDRESS"],
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
            None, None)
        remote_start(peer)
        wait(lambda v: v["state"] == "on" and v["black"])
        peer.close_sync(None)
        wait(lambda v: v["remoteSessions"] == 0 and v["state"] == "off" and v["restored"])

        first = remote_start()
        wait(lambda v: v["state"] == "on")
        call("org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell.Extensions", "DisableExtension",
             GLib.Variant("(s)", (UUID,)))
        current = wait(lambda v: not v["active"] and v["restored"])
        assert current["remoteSessions"] == 0 and current["remoteSignalsCleared"]
        call("org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell.Extensions", "EnableExtension",
             GLib.Variant("(s)", (UUID,)))
        wait(lambda v: v["active"] and v["remoteSessions"] == 1 and v["state"] == "on" and v["black"])
        prefs_action("Automatic", GLib.Variant("(b)", (False,)))
        wait(lambda v: not v["automatic"] and v["state"] == "off" and v["restored"])
        action("Toggle")
        wait(lambda v: v["state"] == "on")
        remote_stop(first)
        current = wait(lambda v: v["remoteSessions"] == 0)
        assert current["state"] == "on", "Disabling automatic mode preserves manual control"
        action("Restore")
        wait(lambda v: v["state"] == "off" and v["restored"])
        prefs_action("Close")
        prefs.wait(timeout=5)
        prefs = None
        print("PASS: native remote access, settings toggle, multiple sessions, manual override, recording filter, abrupt exit and signal cleanup")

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
        if prefs is not None and prefs.poll() is None:
            prefs.terminate()
            prefs.wait(timeout=5)
        if shell is not None:
            shell.terminate()
            try:
                shell.wait(timeout=10)
            except subprocess.TimeoutExpired:
                shell.kill()
                shell.wait()
        permission_store.terminate()
        permission_store.wait(timeout=5)
        log.close()
