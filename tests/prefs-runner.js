// Test-only preferences host in the isolated GNOME Wayland session.
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

Gio.resources_register(Gio.Resource.load('/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource'));
const dir = Gio.File.new_for_path(ARGV[0]);
const [, bytes] = dir.get_child('metadata.json').load_contents(null);
const metadata = {...JSON.parse(new TextDecoder().decode(bytes)), path: ARGV[0], dir};
const {default: Preferences} = await import(dir.get_child('prefs.js').get_uri());
const preferences = new Preferences(metadata);
const settings = preferences.getSettings();
const app = new Adw.Application({application_id: 'org.local.ScreenPrivacy.PreferencesTest'});
let exported;
let owner;

function descendants(widget) {
    const result = [widget];
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
        result.push(...descendants(child));
    return result;
}

app.connect('activate', () => {
    Gtk.Settings.get_default().gtk_enable_animations = false;
    const window = new Adw.PreferencesWindow({application: app, title: 'Screen Privacy', modal: true, search_enabled: false});
    preferences.fillPreferencesWindow(window);
    window.present();
    const widgets = descendants(window);
    const change = widgets.find(widget => widget instanceof Gtk.Button && widget.tooltip_text === 'Change shortcut');
    const reset = widgets.find(widget => widget instanceof Gtk.Button && widget.tooltip_text === 'Reset to default');
    const label = widgets.find(widget => widget instanceof Gtk.ShortcutLabel);
    const automatic = widgets.find(widget => widget instanceof Adw.SwitchRow && widget.title === 'Automatic');
    const api = `<node><interface name="org.local.ScreenPrivacy.PreferencesTest">
        <method name="Snapshot"><arg type="s" direction="out"/></method>
        <method name="Record"/>
        <method name="Key"><arg type="u" direction="in"/><arg type="u" direction="in"/></method>
        <method name="Reset"/>
        <method name="Automatic"><arg type="b" direction="in"/></method>
        <method name="Close"/>
    </interface></node>`;
    exported = Gio.DBusExportedObject.wrapJSObject(api, {
        Snapshot() {
            return JSON.stringify({shortcut: settings.get_strv('restore-screen-privacy'),
                label: label.accelerator, dialog: window.get_visible_dialog() !== null,
                dialogFocused: window.get_visible_dialog()?.get_focus() === window.get_focus() &&
                    window.get_focus() !== null,
                inhibited: window.get_surface()?.shortcuts_inhibited ?? false,
                automaticSwitch: automatic !== undefined, automatic: automatic?.active,
                changeButton: change !== undefined, resetButton: reset !== undefined});
        },
        Record() {
            change.emit('clicked');
        },
        Key(keyval, state) {
            if (!window.get_visible_dialog())
                throw new Error('Shortcut recorder is not open');
            const controllers = window.observe_controllers();
            for (let i = 0; i < controllers.get_n_items(); i++) {
                const controller = controllers.get_item(i);
                if (controller instanceof Gtk.EventControllerKey &&
                    controller.propagation_phase === Gtk.PropagationPhase.CAPTURE) {
                    controller.emit('key-pressed', keyval, 0, state);
                    return;
                }
            }
            throw new Error('Shortcut recorder controller was not found');
        },
        Reset() {
            reset.emit('clicked');
        },
        Automatic(enabled) {
            automatic.active = enabled;
        },
        Close() {
            window.close();
        },
    });
    exported.export(Gio.DBus.session, '/org/local/ScreenPrivacy/PreferencesTest');
    owner = Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.local.ScreenPrivacy.PreferencesTest',
        Gio.BusNameOwnerFlags.NONE, null, null);
});
app.connect('shutdown', () => {
    exported?.unexport();
    if (owner)
        Gio.bus_unown_name(owner);
});
app.run([]);
