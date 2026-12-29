const { expect } = require('chai');
const jsonExplorer = require('iobroker-jsonexplorer');
const stateAttr = require('../lib/state_attr');
const { createArrayFolders, exploreReport, repairFolders } = require('../lib/reportStates');

const SERIAL = '01P00A000000001';
const NATIVE = { serial: SERIAL, host: '192.168.1.2', accessCode: 'encrypted', connectionMode: 'lan' };
const REPORT = {
    gcode_state: 'RUNNING',
    mc_percent: 40,
    empty: [],
    numbers: [1, 2],
    ams: { tray_now: '1', ams: [{ id: '0', humidity: '4', tray: [{ id: '0', tray_type: 'PLA' }, {}] }] },
    '2D': { layers: [{ idx: 0 }] },
    unused: { list: [{}] },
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
        setObjectNotExistsAsync: async (id, obj) => {
            objects[id] = objects[id] || obj;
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
        await exploreReport(adapter, REPORT, SERIAL, false, new Set());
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
        // the library does not create the folders of arrays (#345)
        for (const id of ['ams.ams', 'ams.ams.0.tray', '2D.layers']) {
            expect(reference.objects[`${SERIAL}.${id}`]).to.equal(undefined);
            expect(adapter.objects[`${SERIAL}.${id}`].type).to.equal('folder');
            delete adapter.objects[`${SERIAL}.${id}`];
        }
        expect(adapter.objects).to.deep.equal(reference.objects);
        expect(adapter.states[`${SERIAL}.mc_percent`]).to.equal(40);
    });

    it('creates every object above a state (#345)', async () => {
        const firmware = { module: [{ name: 'ota', sw_ver: '01.08' }] };
        await createArrayFolders(adapter, firmware, `${SERIAL}.firmware`, new Set());
        await jsonExplorer.traverseJson(firmware, `${SERIAL}.firmware`, false, false, 0);
        await new Promise(resolve => setTimeout(resolve, 20));

        const missing = new Set();
        for (const id of Object.keys(adapter.objects)) {
            for (let end = id.lastIndexOf('.'); end > 0; end = id.lastIndexOf('.', end - 1)) {
                if (!adapter.objects[id.substring(0, end)]) {
                    missing.add(id.substring(0, end));
                }
            }
        }
        expect(adapter.objects[`${SERIAL}.firmware.module.0.sw_ver`]).to.not.equal(undefined);
        expect([...missing]).to.deep.equal([]);
    });

    it('repairs the folders above states of an earlier print (#345)', async () => {
        const created = {};
        const old = {
            'bambulab.0.info': { type: 'channel' },
            'bambulab.0.info.connection': { type: 'state' },
            [`bambulab.0.${SERIAL}`]: { type: 'device' },
            [`bambulab.0.${SERIAL}.job`]: { type: 'channel' },
            [`bambulab.0.${SERIAL}.job.stage.0`]: { type: 'folder' },
            [`bambulab.0.${SERIAL}.job.stage.0.idx`]: { type: 'state' },
            [`bambulab.0.${SERIAL}.2D.bs.bi.0.idx`]: { type: 'state' },
        };
        await repairFolders({
            namespace: 'bambulab.0',
            getAdapterObjectsAsync: async () => old,
            setObjectNotExistsAsync: async (id, obj) => {
                created[id] = obj;
            },
        });
        expect(Object.keys(created)).to.have.members([
            `${SERIAL}.job.stage`,
            `${SERIAL}.2D`,
            `${SERIAL}.2D.bs`,
            `${SERIAL}.2D.bs.bi`,
            `${SERIAL}.2D.bs.bi.0`,
        ]);
        expect(created[`${SERIAL}.job.stage`]).to.deep.equal({ type: 'folder', common: { name: 'stage' }, native: {} });
    });

    it('keeps the name of an existing folder', async () => {
        const other = fakeAdapter();
        jsonExplorer.init(other, stateAttr);
        other.objects[`${SERIAL}.ams.ams`] = { type: 'folder', common: { name: 'My AMS' }, native: {} };
        await exploreReport(other, REPORT, SERIAL, false, new Set());
        expect(other.objects[`${SERIAL}.ams.ams`].common.name).to.equal('My AMS');
    });
});
