// Appended only to the isolated test copy, never to the distributable extension.
import {display as testDisplay} from './test-display.js';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

const test = {instance: null, restore: null, registered: false,
    iconsDestroyed: 0, togglesDestroyed: 0, toggleSignalCleared: false,
    preferencesRequested: 0, preferencesDestroyed: 0, preferencesSignalCleared: false};
let keyboard = null;
const addBinding = Main.wm.addKeybinding.bind(Main.wm);
Main.wm.addKeybinding = (name, settings, flags, modes, handler) => {
    const result = addBinding(name, settings, flags, modes, handler);
    if (name === 'restore-screen-privacy') {
        test.restore = handler;
        test.registered = result !== Meta.KeyBindingAction.NONE;
    }
    return result;
};
const removeBinding = Main.wm.removeKeybinding.bind(Main.wm);
Main.wm.removeKeybinding = name => {
    removeBinding(name);
    if (name === 'restore-screen-privacy') {
        test.restore = null;
        test.registered = false;
    }
};
const originalEnable = ScreenPrivacyExtension.prototype.enable;
ScreenPrivacyExtension.prototype.enable = function () {
    test.instance = this;
    keyboard ??= (global.stage.context?.get_backend() ?? Clutter.get_default_backend()).get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    originalEnable.call(this);
    this._icon.connect('destroy', () => test.iconsDestroyed++);
    this._toggle.connect('destroy', () => {
        test.togglesDestroyed++;
        test.toggleSignalCleared = this._toggleId === null;
    });
    this._preferencesItem.connect('destroy', () => {
        test.preferencesDestroyed++;
        test.preferencesSignalCleared = this._preferencesId === null;
    });
};
ScreenPrivacyExtension.prototype.openPreferences = () => test.preferencesRequested++;

const testApi = `<node><interface name="org.local.ScreenPrivacy.Test">
    <method name="Snapshot"><arg type="s" direction="out"/></method>
    <method name="Toggle"/>
    <method name="Restore"/>
    <method name="BeginEnable"/>
    <method name="FailNext"/>
    <method name="Lock"/>
    <method name="Unlock"/>
    <method name="Settings"/>
    <method name="PressKeys"><arg type="au" direction="in"/></method>
    <method name="FocusPreferences"/>
    <method name="Recording"><arg type="b" direction="in"/></method>
</interface></node>`;
// Keep the export reachable while waiting for startup and across disable/re-enable.
test.exported = Gio.DBusExportedObject.wrapJSObject(testApi, {
    Snapshot() {
        const instance = test.instance;
        return JSON.stringify({
            active: instance?._active ?? false,
            state: instance?._state,
            icon: instance?._icon?.icon_name,
            black: testDisplay.black,
            restored: testDisplay.restored,
            registered: test.registered,
            automatic: instance?._active ? instance._settings.get_boolean('automatic-privacy') : false,
            remoteSessions: instance?._remoteHandles?.size ?? 0,
            remoteSignalsCleared: instance?._automaticId === null && instance?._remoteControllerId === null,
            iconsDestroyed: test.iconsDestroyed,
            togglesDestroyed: test.togglesDestroyed,
            toggleSignalCleared: test.toggleSignalCleared,
            preferencesRequested: test.preferencesRequested,
            preferencesDestroyed: test.preferencesDestroyed,
            preferencesSignalCleared: test.preferencesSignalCleared,
            shortcut: instance?._active ? instance._settings.get_strv('restore-screen-privacy') : [],
            startingUp: Main.layoutManager._startingUp,
            animationsEnabled: St.Settings.get().enable_animations,
            actionMode: Main.actionMode,
            focusTitle: global.display.focus_window?.title ?? null,
            overviewVisible: Main.overview.visible,
            error: global._screenPrivacyError,
            switchOn: instance?._active ? instance._toggle.state : null,
            menuItems: instance?._button?.menu._getMenuItems().length ?? 0,
            menuLabels: instance?._button?.menu._getMenuItems().map(item => item.label.text) ?? [],
        });
    },
    Toggle() {
        test.instance._toggle.toggle();
    },
    Restore() {
        test.restore();
    },
    BeginEnable() {
        test.instance._setEnabled(true);
    },
    FailNext() {
        testDisplay.failNext = true;
    },
    Lock() {
        Main.sessionMode.pushMode('unlock-dialog');
    },
    Unlock() {
        Main.sessionMode.popMode('unlock-dialog');
    },
    Settings() {
        test.instance._preferencesItem.emit('activate', null);
    },
    FocusPreferences() {
        Main.overview.hide();
        const window = global.get_window_actors().map(actor => actor.meta_window)
            .find(window => window.title === 'Screen Privacy');
        if (!window)
            throw new Error('Preferences window is not mapped');
        window.activate(global.get_current_time());
    },
    Recording(enabled) {
        if (enabled) {
            test.recording = new Meta.RemoteAccessHandle({is_recording: true});
            global.backend.get_remote_access_controller().emit('new-handle', test.recording);
        } else {
            test.recording.emit('stopped');
            test.recording = null;
        }
    },
    PressKeys(keys) {
        // Mutter defers rebuilding its binding table after a settings or session change.
        GLib.idle_add(GLib.PRIORITY_LOW, () => {
            const time = GLib.get_monotonic_time();
            for (const key of keys)
                keyboard.notify_keyval(time, key, Clutter.KeyState.PRESSED);
            for (const key of [...keys].reverse())
                keyboard.notify_keyval(time + 1, key, Clutter.KeyState.RELEASED);
            return GLib.SOURCE_REMOVE;
        });
    },
});
test.exported.export(Gio.DBus.session, '/org/local/ScreenPrivacy/Test');
Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.local.ScreenPrivacy.Test',
    Gio.BusNameOwnerFlags.NONE, null, null);
