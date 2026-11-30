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

function loadBackup(file) {
    return new Promise((resolve, reject) => {
        file.load_contents_async(null, (source, result) => {
            try {
                const [, contents] = source.load_contents_finish(result);
                resolve(JSON.parse(new TextDecoder().decode(contents)));
            } catch (error) {
                if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    resolve(null);
                else
                    reject(error);
            }
        });
    });
}

function saveBackup(file, backup) {
    const contents = new GLib.Bytes(new TextEncoder().encode(JSON.stringify(backup)));
    return new Promise((resolve, reject) => {
        file.replace_contents_bytes_async(contents, null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
            null, (source, result) => {
                try {
                    source.replace_contents_finish(result);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });
    });
}

function deleteBackup(file) {
    return new Promise((resolve, reject) => {
        file.delete_async(GLib.PRIORITY_DEFAULT, null, (source, result) => {
            try {
                source.delete_finish(result);
                resolve();
            } catch (error) {
                if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    resolve();
                else
                    reject(error);
            }
        });
    });
}

async function sync(connection, enabled) {
    const backupFile = Gio.File.new_for_path(
        GLib.build_filenamev([GLib.get_user_runtime_dir(), 'screen-privacy-gamma.json']));
    const saved = await loadBackup(backupFile);
    if (!enabled && saved === null)
        return;
    const [owner] = await call(connection, 'org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', 'GetNameOwner', new GLib.Variant('(s)', [NAME]));
    const backup = saved?.owner === owner ? saved : {owner, outputs: {}};
    const [serial, crtcs, outputs] = await call(connection, NAME, PATH, NAME, 'GetResources', null);
    const active = outputs.filter(output => crtcs.some(crtc =>
        crtc[0] === output[2] && crtc[4] > 0 && crtc[5] > 0));
    if (enabled) {
        for (const output of active) {
            const [name, crtc] = [output[4], output[2]];
            if (!Object.hasOwn(backup.outputs, name)) {
                backup.outputs[name] = await call(connection, NAME, PATH, NAME, 'GetCrtcGamma',
                    new GLib.Variant('(uu)', [serial, crtc]));
            }
        }
        // Save original ramps before changing any display, including before a failure.
        await saveBackup(backupFile, backup);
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
            await saveBackup(backupFile, backup);
        else
            await deleteBackup(backupFile);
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
