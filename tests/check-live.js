// Optional hardware check: briefly blanks physical displays, then restores exact original ramps.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {setEnabled} from '../extension/gamma.js';

const bus = Gio.DBus.session;
const assert = (value, message) => {
    if (!value)
        throw new Error(message);
};
const call = (method, parameters = null) => new Promise((resolve, reject) => {
    bus.call('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
        'org.gnome.Mutter.DisplayConfig', method, parameters, null, Gio.DBusCallFlags.NONE,
        3000, null, (connection, result) => {
            try {
                resolve(connection.call_finish(result).deepUnpack());
            } catch (error) {
                reject(error);
            }
        });
});
async function ramps() {
    const [serial, crtcs, outputs] = await call('GetResources');
    const result = {};
    for (const output of outputs) {
        if (crtcs.some(crtc => crtc[0] === output[2] && crtc[4] > 0 && crtc[5] > 0))
            result[output[4]] = await call('GetCrtcGamma', new GLib.Variant('(uu)', [serial, output[2]]));
    }
    return result;
}
const original = await ramps();
assert(Object.keys(original).length > 0, 'No active physical displays');
assert(Object.values(original).every(rgb => rgb.every(channel => channel.some(value => value !== 0))),
    'Start the hardware check with visible physical screens');
try {
    await setEnabled(bus, true);
    const black = await ramps();
    assert(Object.values(black).every(rgb => rgb.every(channel => channel.every(value => value === 0))),
        'Physical displays did not become black');
    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
    await setEnabled(bus, false);
    assert(JSON.stringify(await ramps()) === JSON.stringify(original), 'Original gamma was not restored');
    await Promise.all([setEnabled(bus, true), setEnabled(bus, false)]);
    assert(JSON.stringify(await ramps()) === JSON.stringify(original), 'Queued emergency restoration failed');
    print(`PASS: live JavaScript gamma on/off, exact restoration and queued rescue on ${Object.keys(original).join(', ')}`);
} finally {
    await setEnabled(bus, false);
}
