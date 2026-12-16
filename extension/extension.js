// SPDX-FileCopyrightText: 2026 nguyencobap
// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {setEnabled} from './gamma.js';

export default class ScreenPrivacyExtension extends Extension {
    enable() {
        this._active = true;
        this._desired = false;
        this._request = (this._request ?? 0) + 1;
        this._state = 'starting';
        this._connection = Gio.DBus.session;
        this._remoteHandles = new Map();
        this._button = new PanelMenu.Button(0.5, 'Screen Privacy');
        this._button.add_style_class_name('screen-privacy-panel-button');
        this._icon = new St.Icon({icon_name: 'content-loading-symbolic', icon_size: 16,
            style_class: 'system-status-icon'});
        this._icon.set_style('icon-size: 16px; padding: 0; margin: 0;');
        this._button.add_child(this._icon);
        this._toggle = new PopupMenu.PopupSwitchMenuItem('Black screen', false);
        this._toggleId = this._toggle.connect('toggled', (_item, enabled) => this._setEnabled(enabled));
        this._button.menu.addMenuItem(this._toggle);
        this._preferencesItem = new PopupMenu.PopupMenuItem('Settings');
        this._preferencesId = this._preferencesItem.connect('activate', () => this.openPreferences());
        this._button.menu.addMenuItem(this._preferencesItem);
        Main.panel.addToStatusArea(this.uuid, this._button);
        this._settings = this.getSettings();
        const action = Main.wm.addKeybinding('restore-screen-privacy', this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._setEnabled(false));
        this._bindingRegistered = action !== Meta.KeyBindingAction.NONE;
        this._monitorsId = Main.layoutManager.connect('monitors-changed',
            () => this._setEnabled(this._desired));
        this._remoteController = global.backend.get_remote_access_controller();
        this._remoteControllerId = this._remoteController?.connect('new-handle',
            (_controller, handle) => this._trackRemote(handle)) ?? null;
        this._automaticId = this._settings.connect('changed::automatic-privacy', () =>
            this._setEnabled(this._settings.get_boolean('automatic-privacy') && this._remoteHandles.size > 0));
        this._setEnabled(false);
        // Mutter only emits new handles; GNOME's indicator retains sessions that are already active.
        for (const handle of Main.panel.statusArea.screenSharing?._handles ?? [])
            this._trackRemote(handle);
    }

    _trackRemote(handle) {
        if (handle.is_recording || this._remoteHandles.has(handle))
            return;
        const wasEmpty = this._remoteHandles.size === 0;
        const id = handle.connect('stopped', () => {
            handle.disconnect(this._remoteHandles.get(handle));
            this._remoteHandles.delete(handle);
            if (this._remoteHandles.size === 0 && this._settings.get_boolean('automatic-privacy'))
                this._setEnabled(false);
        });
        this._remoteHandles.set(handle, id);
        // Only a new sharing period enables privacy, so manual restore remains effective.
        if (wasEmpty && this._settings.get_boolean('automatic-privacy'))
            this._setEnabled(true);
    }

    _render() {
        if (!this._active)
            return;
        const description = {
            on: 'Physical screens are black',
            off: 'Physical screens are visible',
            changing: 'Changing screen privacy…',
            starting: 'Starting screen privacy…',
            error: 'Screen state is uncertain — turn black screen off to restore',
        }[this._state];
        this._button.accessible_name = `Screen Privacy: ${description}`;
        this._icon.icon_name = {
            on: 'view-conceal-symbolic', off: 'view-reveal-symbolic',
            changing: 'content-loading-symbolic', starting: 'content-loading-symbolic',
        }[this._state] ?? 'dialog-warning-symbolic';
        // Do not reverse a switch while its own toggled signal is still being handled.
        if (this._state !== 'changing') {
            this._toggle.block_signal_handler(this._toggleId);
            this._toggle.setToggleState(['on', 'error'].includes(this._state));
            this._toggle.unblock_signal_handler(this._toggleId);
        }
        this._toggle.setSensitive(['on', 'off', 'error'].includes(this._state));
    }

    async _setEnabled(enabled) {
        if (!this._active)
            return;
        const request = ++this._request;
        this._desired = enabled;
        this._state = 'changing';
        this._render();
        try {
            await setEnabled(this._connection, enabled);
            if (!this._active || request !== this._request)
                return;
            this._state = enabled ? 'on' : 'off';
        } catch (error) {
            if (!this._active || request !== this._request)
                return;
            this._desired = false;
            this._state = 'error';
            Main.notifyError('Screen Privacy', error.message);
        }
        this._render();
    }

    disable() {
        this._active = false;
        ++this._request;
        if (this._bindingRegistered)
            Main.wm.removeKeybinding('restore-screen-privacy');
        this._bindingRegistered = false;
        if (this._automaticId) {
            this._settings.disconnect(this._automaticId);
            this._automaticId = null;
        }
        if (this._remoteControllerId) {
            this._remoteController.disconnect(this._remoteControllerId);
            this._remoteControllerId = null;
        }
        for (const [handle, id] of this._remoteHandles)
            handle.disconnect(id);
        this._remoteHandles.clear();
        this._remoteController = null;
        if (this._monitorsId) {
            Main.layoutManager.disconnect(this._monitorsId);
            this._monitorsId = null;
        }
        // GNOME calls disable synchronously; restoration must finish after pending activation.
        setEnabled(this._connection, false).catch(error => console.error(error));
        if (this._toggle && this._toggleId) {
            this._toggle.disconnect(this._toggleId);
            this._toggleId = null;
        }
        this._toggle?.destroy();
        this._toggle = null;
        if (this._preferencesItem && this._preferencesId) {
            this._preferencesItem.disconnect(this._preferencesId);
            this._preferencesId = null;
        }
        this._preferencesItem?.destroy();
        this._preferencesItem = null;
        this._icon?.destroy();
        this._icon = null;
        this._button?.destroy();
        this._button = null;
        this._settings = null;
        this._connection = null;
    }
}
