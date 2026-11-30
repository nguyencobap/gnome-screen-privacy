// SPDX-FileCopyrightText: 2026 nguyencobap
// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const NAME = 'org.gnome.Mutter.DisplayConfig';
const PATH = '/org/gnome/Mutter/DisplayConfig';

// Keep requests ordered across disable/re-enable, including a pending activation.
let pending = Promise.resolve();

function call(connection, destination, path, iface, method, parameters) {
    return new Promise((resolve, reject) => {
        // These calls target GNOME Shell itself and must never block its main loop.
        connection.call(destination, path, iface, method, parameters, null,
            Gio.DBusCallFlags.NONE, 3000, null, (bus, result) => {
                try {
                    resolve(bus.call_finish(result).deepUnpack());
                } catch (error) {
                    reject(error);
                }
            });
    });
}

async function sync(connection, enabled) {
    const backupFile = Gio.File.new_for_path(
        GLib.build_filenamev([GLib.get_user_runtime_dir(), 'screen-privacy-gamma.json']));
    if (!enabled && !backupFile.query_exists(null))
        return;
    const [owner] = await call(connection, 'org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', 'GetNameOwner', new GLib.Variant('(s)', [NAME]));
    let backup = {owner, outputs: {}};
    if (backupFile.query_exists(null)) {
        const [, contents] = backupFile.load_contents(null);
        const saved = JSON.parse(new TextDecoder().decode(contents));
        if (saved.owner === owner)
            backup = saved;
    }
    const [serial, crtcs, outputs] = await call(connection, NAME, PATH, NAME, 'GetResources', null);
    const active = outputs.filter(output => crtcs.some(crtc =>
        crtc[0] === output[2] && crtc[4] > 0 && crtc[5] > 0));
    const save = () => backupFile.replace_contents(new TextEncoder().encode(JSON.stringify(backup)),
        null, false, Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    if (enabled) {
        for (const output of active) {
            const [name, crtc] = [output[4], output[2]];
            if (!Object.hasOwn(backup.outputs, name)) {
                backup.outputs[name] = await call(connection, NAME, PATH, NAME, 'GetCrtcGamma',
                    new GLib.Variant('(uu)', [serial, crtc]));
            }
        }
        // Save original ramps before changing any display, including before a failure.
        save();
        for (const output of active) {
            const name = output[4];
            const size = backup.outputs[name][0].length;
            if (!size)
                throw new Error(`Gamma control is unavailable for ${name}`);
            const zero = Array(size).fill(0);
            await call(connection, NAME, PATH, NAME, 'SetCrtcGamma',
                new GLib.Variant('(uuaqaqaq)', [serial, output[2], zero, zero, zero]));
        }
    } else {
        for (const output of active) {
            const name = output[4];
            if (Object.hasOwn(backup.outputs, name)) {
                await call(connection, NAME, PATH, NAME, 'SetCrtcGamma',
                    new GLib.Variant('(uuaqaqaq)', [serial, output[2], ...backup.outputs[name]]));
                delete backup.outputs[name];
            }
        }
        if (Object.keys(backup.outputs).length)
            save();
        else
            backupFile.delete(null);
    }
}

export function setEnabled(connection, enabled) {
    const request = pending.catch(() => {}).then(async () => {
        try {
            await sync(connection, enabled);
        } catch (error) {
            try {
                await sync(connection, false);
            } catch (restoreError) {
                console.error('Screen Privacy could not restore displays:', restoreError);
            }
            throw error;
        }
    });
    pending = request;
    return request;
}
