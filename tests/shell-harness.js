// Appended only to the isolated test copy, never to the distributable extension.
import {display as testDisplay} from './test-display.js';

const test = {instance: null, restore: null, registered: false,
    iconsDestroyed: 0, togglesDestroyed: 0, toggleSignalCleared: false};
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
    originalEnable.call(this);
    this._icon.connect('destroy', () => test.iconsDestroyed++);
    this._toggle.connect('destroy', () => {
        test.togglesDestroyed++;
        test.toggleSignalCleared = this._toggleId === null;
    });
};

const testApi = `<node><interface name="org.local.ScreenPrivacy.Test">
    <method name="Snapshot"><arg type="s" direction="out"/></method>
    <method name="Toggle"/>
    <method name="Restore"/>
    <method name="BeginEnable"/>
    <method name="FailNext"/>
    <method name="Lock"/>
    <method name="Unlock"/>
</interface></node>`;
const exported = Gio.DBusExportedObject.wrapJSObject(testApi, {
    Snapshot() {
        const instance = test.instance;
        return JSON.stringify({
            active: instance?._active ?? false,
            state: instance?._state,
            icon: instance?._icon?.icon_name,
            black: testDisplay.black,
            restored: testDisplay.restored,
            registered: test.registered,
            iconsDestroyed: test.iconsDestroyed,
            togglesDestroyed: test.togglesDestroyed,
            toggleSignalCleared: test.toggleSignalCleared,
            error: global._screenPrivacyError,
            switchOn: instance?._active ? instance._toggle.state : null,
            menuItems: instance?._button?.menu._getMenuItems().length ?? 0,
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
});
exported.export(Gio.DBus.session, '/org/local/ScreenPrivacy/Test');
Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.local.ScreenPrivacy.Test',
    Gio.BusNameOwnerFlags.NONE, null, null);
