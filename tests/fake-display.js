import GLib from 'gi://GLib';

const clone = value => JSON.parse(JSON.stringify(value));

export class FakeDisplay {
    constructor() {
        this.owner = ':mock.1';
        this.original = [[0, 32767, 65535], [0, 32767, 65535], [0, 32767, 65535]];
        this.ramps = {0: clone(this.original), 1: clone(this.original)};
        this.outputs = [[0, 0, 0, [], 'DP-1'], [1, 1, 1, [], 'HDMI-1']];
        this.failNext = false;
        this.sets = 0;
    }

    call(destination, path, iface, method, parameters, replyType, flags, timeout, cancellable, callback) {
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            let result;
            try {
                const args = parameters?.deepUnpack() ?? [];
                if (method === 'GetNameOwner')
                    result = {value: [this.owner]};
                else if (method === 'GetResources')
                    result = {value: [1, [[0, 0, 0, 0, 1920, 1080], [1, 0, 1920, 0, 1920, 1080]], clone(this.outputs)]};
                else if (method === 'GetCrtcGamma')
                    result = {value: clone(this.ramps[args[1]])};
                else if (method === 'SetCrtcGamma') {
                    if (this.failNext) {
                        this.failNext = false;
                        throw new Error('Simulated display failure');
                    }
                    this.ramps[args[1]] = clone(args.slice(2));
                    this.sets++;
                    result = {value: []};
                } else {
                    throw new Error(`Unexpected call: ${method}`);
                }
            } catch (error) {
                result = {error};
            }
            callback(this, result);
            return GLib.SOURCE_REMOVE;
        });
    }

    call_finish(result) {
        if (result.error)
            throw result.error;
        return {deepUnpack: () => result.value};
    }

    get black() {
        return Object.values(this.ramps).every(rgb => rgb.every(channel => channel.every(value => value === 0)));
    }

    get restored() {
        return Object.values(this.ramps).every(rgb => JSON.stringify(rgb) === JSON.stringify(this.original));
    }
}

export const display = new FakeDisplay();
