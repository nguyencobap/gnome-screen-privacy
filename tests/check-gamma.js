import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {setEnabled} from '../extension/gamma.js';
import {FakeDisplay} from './fake-display.js';

const assert = (value, message) => {
    if (!value)
        throw new Error(message);
};
const file = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_runtime_dir(), 'screen-privacy-gamma.json']));
const read = () => JSON.parse(new TextDecoder().decode(file.load_contents(null)[1]));
const display = new FakeDisplay();

await setEnabled(display, false);
assert(!file.query_exists(null), 'Default off must not create a backup');
await setEnabled(display, true);
assert(display.black, 'Both physical displays must become black');
assert((file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode') & 0o777) === 0o600,
    'Gamma backup must be private');
const original = JSON.stringify(read());
await setEnabled(display, true);
assert(JSON.stringify(read()) === original, 'Repeated activation must preserve original ramps');
display.outputs[1][2] = -1;
await setEnabled(display, false);
assert(Object.keys(read().outputs).join() === 'HDMI-1', 'Keep inactive monitor backup until it returns');
display.outputs[1][2] = 1;
await setEnabled(display, false);
assert(display.restored && !file.query_exists(null), 'Restore exact original ramps when the monitor returns');

await Promise.all([setEnabled(display, true), setEnabled(display, false),
    setEnabled(display, true), setEnabled(display, false)]);
assert(display.restored && !file.query_exists(null), 'Rapid on/off requests must finish visible');

display.failNext = true;
const result = await Promise.allSettled([setEnabled(display, true), setEnabled(display, false)]);
assert(result[0].status === 'rejected' && result[1].status === 'fulfilled', 'Queue must recover after display failure');
assert(display.restored && !file.query_exists(null), 'A failed activation must roll back all displays');

await setEnabled(display, true);
display.owner = ':mock.2';
const before = display.sets;
await setEnabled(display, false);
assert(display.sets === before && !file.query_exists(null), 'Do not apply a previous compositor backup');
print('PASS: two displays, private backup, repeated activation, hotplug, rapid requests, failure recovery and stale compositor');
