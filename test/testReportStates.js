const { expect } = require('chai');
const jsonExplorer = require('iobroker-jsonexplorer');
const stateAttr = require('../lib/state_attr');
const { exploreReport } = require('../lib/reportStates');

const SERIAL = '01P00A000000001';
const NATIVE = { serial: SERIAL, host: '192.168.1.2', accessCode: 'encrypted', connectionMode: 'lan' };
const REPORT = {
    gcode_state: 'RUNNING',
    mc_percent: 40,
    empty: [],
    numbers: [1, 2],
    ams: { tray_now: '1', ams: [{ id: '0', humidity: '4' }] },
};

/**
 * Fake adapter with an object store that behaves like setObject / extendObject of js-controller.
 *
 * @returns {Record<string, any>} fake adapter
 */
function fakeAdapter() {
    const noop = () => {};
    const objects = { [SERIAL]: { type: 'device', common: { name: 'My printer' }, native: { ...NATIVE } } };
    const states = {};
    return {
        FORBIDDEN_CHARS: /[\][*,;'"`<>\\?]/g,
        log: { silly: noop, debug: noop, info: noop, warn: noop, error: noop, level: 'info' },
        objects,
        states,
        getObjectAsync: async id => objects[id],
        setObjectAsync: async (id, obj) => {
            objects[id] = obj;
        },
        extendObjectAsync: async (id, obj) => {
            objects[id] = { ...objects[id], ...obj };
        },
        setStateAsync: async (id, state) => {
            states[id] = state.val;
        },
        subscribeStates: noop,
    };
}

describe('States of a report (#334)', () => {
    let adapter;
    beforeEach(async () => {
        adapter = fakeAdapter();
        jsonExplorer.init(adapter, stateAttr);
        await exploreReport(REPORT, SERIAL, false);
        // the library does not wait for nested objects
        await new Promise(resolve => setTimeout(resolve, 20));
    });

    it('keeps name and connection settings of the printer', () => {
        expect(adapter.objects[SERIAL].native).to.deep.equal(NATIVE);
        expect(adapter.objects[SERIAL].common.name).to.equal('My printer');
    });

    it('writes the same states and objects as traverseJson for the whole report', async () => {
        const reference = fakeAdapter();
        jsonExplorer.init(reference, stateAttr);
        await jsonExplorer.traverseJson(REPORT, SERIAL, false, false, 0, false);
        await new Promise(resolve => setTimeout(resolve, 20));

        // this is the bug of the library call the adapter used before
        expect(reference.objects[SERIAL].native).to.deep.equal({});

        delete reference.objects[SERIAL];
        delete adapter.objects[SERIAL];
        expect(adapter.states).to.deep.equal(reference.states);
        expect(adapter.objects).to.deep.equal(reference.objects);
        expect(adapter.states[`${SERIAL}.mc_percent`]).to.equal(40);
    });
});
