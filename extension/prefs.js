// SPDX-FileCopyrightText: 2026 nguyencobap
// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const KEY = 'restore-screen-privacy';

export default class ScreenPrivacyPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: 'General', icon_name: 'input-keyboard-symbolic'});
        const privacy = new Adw.PreferencesGroup({title: 'Screen privacy'});
        const automatic = new Adw.SwitchRow({
            title: 'Automatic',
            subtitle: 'Black out physical displays during GNOME screen sharing or remote access.',
        });
        settings.bind('automatic-privacy', automatic, 'active', Gio.SettingsBindFlags.DEFAULT);
        privacy.add(automatic);
        page.add(privacy);
        const group = new Adw.PreferencesGroup({
            title: 'Keyboard shortcut',
            description: 'Restore physical screen visibility without enabling black screen mode.',
        });
        const row = new Adw.ActionRow({title: 'Show physical screens'});
        const label = new Gtk.ShortcutLabel({accelerator: settings.get_strv(KEY)[0] ?? ''});
        const change = new Gtk.Button({child: label, valign: Gtk.Align.CENTER, tooltip_text: 'Change shortcut'});
        change.connect('clicked', () => this._captureShortcut(window, settings));
        const reset = new Gtk.Button({icon_name: 'edit-undo-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: 'Reset to default'});
        reset.connect('clicked', () => settings.reset(KEY));
        row.add_suffix(change);
        row.add_suffix(reset);
        row.activatable_widget = change;
        group.add(row);
        page.add(group);
        window.add(page);
        window.set_default_size(560, 400);

        let changedId = settings.connect(`changed::${KEY}`,
            () => label.set_accelerator(settings.get_strv(KEY)[0] ?? ''));
        window.connect('close-request', () => {
            if (changedId) {
                settings.disconnect(changedId);
                changedId = null;
            }
            return false;
        });
    }

    _captureShortcut(window, settings) {
        const dialog = new Adw.AlertDialog({
            heading: 'Set shortcut',
            body: 'Press an unused shortcut with Ctrl, Alt or Super, or a function key. Esc cancels.',
            close_response: 'cancel',
            default_response: 'cancel',
        });
        dialog.add_response('cancel', 'Cancel');
        // Adw.Dialog limits events even when it shares the window's native surface.
        const controller = new Gtk.EventControllerKey({
            propagation_phase: Gtk.PropagationPhase.CAPTURE,
            propagation_limit: Gtk.PropagationLimit.NONE,
        });
        controller.connect('key-pressed', (keys, keyval, _keycode, state) => {
            if (keyval === Gdk.KEY_Escape) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            if (keys.get_current_event()?.is_modifier())
                return Gdk.EVENT_STOP;
            const modifiers = state & Gtk.accelerator_get_default_mod_mask();
            const commandModifiers = modifiers & (Gdk.ModifierType.CONTROL_MASK |
                Gdk.ModifierType.ALT_MASK | Gdk.ModifierType.SUPER_MASK |
                Gdk.ModifierType.META_MASK | Gdk.ModifierType.HYPER_MASK);
            if (!commandModifiers && [Gdk.KEY_Return, Gdk.KEY_KP_Enter, Gdk.KEY_space].includes(keyval)) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            if (!commandModifiers && keyval === Gdk.KEY_Tab)
                return Gdk.EVENT_PROPAGATE;
            const key = Gdk.keyval_to_lower(keyval);
            const functionKey = key >= Gdk.KEY_F1 && key <= Gdk.KEY_F35;
            if (!Gtk.accelerator_valid(key, modifiers) || (!commandModifiers && !functionKey)) {
                dialog.body = 'Use Ctrl, Alt or Super with another key, or a function key. Esc cancels.';
                return Gdk.EVENT_STOP;
            }
            settings.set_strv(KEY, [Gtk.accelerator_name(key, modifiers)]);
            dialog.close();
            return Gdk.EVENT_STOP;
        });
        // Dialog focus is hosted by the window, so capture keys at the window level.
        window.add_controller(controller);
        const surface = window.get_surface();
        surface.inhibit_system_shortcuts(null);
        dialog.connect('closed', () => {
            if (!surface.is_destroyed()) {
                window.remove_controller(controller);
                surface.restore_system_shortcuts();
            }
        });
        dialog.present(window);
    }
}
