const { expect } = require('chai');
const { default: axios } = require('axios');
const { version } = require('../package.json');
const { CloudSync, parseSpool, parseTask } = require('../lib/cloudSync');

const SPOOL = {
    id: 4711,
    RFID: '',
    filamentVendor: 'SUNLU',
    filamentType: 'PLA',
    filamentName: 'PLA+',
    color: '#FFFFFFFF',
    netWeight: 750,
    totalNetWeight: 1000,
    note: null,
};

const TASK = {
    id: 1,
    deviceId: 'SERIAL_A',
    title: 'Benchy',
    status: 2,
    startTime: '2026-12-20T10:00:00Z',
    endTime: '2026-12-20T11:30:00Z',
    costTime: 5100,
    weight: 12.5,
    length: 419,
    cover: 'https://example.com/cover.png',
    amsDetailMapping: [
        { amsId: 0, slotId: 1, filamentType: 'PLA', sourceColor: 'FF0000FF', targetColor: '00FF00FF', weight: 12.5 },
    ],
};

/**
 * Fake adapter that keeps objects and states in memory.
 *
 * @returns {Record<string, any>} fake adapter
 */
function fakeAdapter() {
    const adapter = {
        namespace: 'bambulab.0',
        config: { cloudRegion: 'global' },
        printers: new Map([
            ['SERIAL_A', {}],
            ['SERIAL_B', {}],
        ]),
        objects: {},
        states: {},
        warnings: [],
        token: 'token',
        getCloudAccessToken: async () => adapter.token,
        extendObjectAsync: async (id, obj) => {
            adapter.objects[id] = obj;
        },
        setStateChangedAsync: async (id, state) => {
            adapter.states[id] = state.val;
        },
        getForeignObjectsAsync: async () =>
            Object.fromEntries(
                Object.entries(adapter.objects)
                    .filter(([id, obj]) => id.startsWith('cloud.spools.') && obj.type === 'channel')
                    .map(([id, obj]) => [`bambulab.0.${id}`, obj]),
            ),
        delObjectAsync: async id => {
            for (const key of Object.keys(adapter.objects)) {
                if (key === id || key.startsWith(`${id}.`)) {
                    delete adapter.objects[key];
                    delete adapter.states[key];
                }
            }
        },
        log: { info: () => {}, warn: msg => adapter.warnings.push(msg) },
    };
    return adapter;
}

describe('Cloud data: spools and print history (#336, #291)', () => {
    const originalGet = axios.get;
    let spools;
    let pageSize;
    let tasks;
    let requests;

    beforeEach(() => {
        spools = [SPOOL];
        pageSize = 100;
        tasks = { status: 200, data: { hits: [TASK] } };
        requests = [];
        axios.get = async (url, options) => {
            requests.push({ url, options });
            if (url.endsWith('/my/tasks')) {
                return tasks;
            }
            if (!Array.isArray(spools)) {
                return spools;
            }
            const { offset } = options.params;
            return { status: 200, data: { hits: spools.slice(offset, offset + pageSize) } };
        };
    });

    afterEach(() => {
        axios.get = originalGet;
    });

    it('reads a spool without RFID', () => {
        const spool = parseSpool(SPOOL);
        expect(spool).to.include({ id: '4711', vendor: 'SUNLU', color: '#FFFFFF', remaining: 750 });
        expect(spool.remainingPercent).to.equal(75);
    });

    it('keeps an empty spool at 0 and a missing weight at null', () => {
        expect(parseSpool({ ...SPOOL, netWeight: 0 }).remainingPercent).to.equal(0);
        expect(parseSpool({ id: 1 })).to.include({ remaining: null, total: null, remainingPercent: null });
        expect(parseSpool({ ...SPOOL, totalNetWeight: 0 }).remainingPercent).to.equal(null);
    });

    it('converts units and times of a print', () => {
        const print = parseTask(TASK);
        expect(print).to.include({ status: 'finished', plannedDuration: 85, duration: 90, weight: 12.5, length: 4.19 });
        expect(print.filaments).to.deep.equal([
            { amsId: 0, slotId: 1, type: 'PLA', color: '#00FF00', weight: 12.5 },
        ]);
    });

    it('has no end time and duration for a print that is not finished', () => {
        expect(parseTask({ ...TASK, status: 4 })).to.include({ endTime: null, duration: null, status: 'unknown (4)' });
    });

    it('writes spools, history and the latest print of the matching printer', async () => {
        const adapter = fakeAdapter();
        tasks.data.hits = [{ ...TASK, title: 'Old', startTime: '2026-12-01T10:00:00Z' }, TASK];
        await new CloudSync(adapter).refresh();

        expect(adapter.warnings).to.deep.equal([]);
        expect(adapter.states['cloud.spools.4711.remaining']).to.equal(750);
        expect(adapter.states['cloud.spools.4711.type']).to.equal('PLA');
        expect(adapter.states['cloud.spools.4711.name']).to.equal('PLA+');
        expect(JSON.parse(adapter.states['cloud.printHistory']).map(p => p.title)).to.deep.equal(['Benchy', 'Old']);
        expect(adapter.states['SERIAL_A.lastPrint.title']).to.equal('Benchy');
        expect(adapter.objects['SERIAL_B.lastPrint']).to.equal(undefined);
        expect(requests[0].options.headers.Authorization).to.equal('Bearer token');
    });

    it('reads all pages when the server returns smaller pages than requested', async () => {
        const adapter = fakeAdapter();
        pageSize = 20;
        spools = Array.from({ length: 45 }, (_, i) => ({ ...SPOOL, id: i + 1 }));
        await new CloudSync(adapter).refresh();
        expect(JSON.parse(adapter.states['cloud.spoolList'])).to.have.length(45);
    });

    it('removes deleted spools, but keeps everything after a failed request', async () => {
        const adapter = fakeAdapter();
        const sync = new CloudSync(adapter);
        spools = [SPOOL, { ...SPOOL, id: 4712 }];
        await sync.refresh();
        spools = { status: 200, data: {} };
        await sync.refresh();
        await sync.refresh();
        expect(adapter.states['cloud.spools.4712.remaining']).to.equal(750);
        expect(adapter.warnings).to.have.length(1);

        spools = [SPOOL];
        await sync.refresh();
        expect(adapter.objects['cloud.spools.4712']).to.equal(undefined);
        expect(adapter.objects['cloud.spools.4711']).to.not.equal(undefined);
    });

    it('still reads the history when the spools are rejected', async () => {
        const adapter = fakeAdapter();
        spools = { status: 403 };
        await new CloudSync(adapter).refresh();
        expect(adapter.warnings[0]).to.contain('HTTP 403');
        expect(adapter.states['SERIAL_A.lastPrint.title']).to.equal('Benchy');
    });

    it('identifies itself as ioBroker adapter, not as slicer', async () => {
        await new CloudSync(fakeAdapter()).refresh();
        for (const { options } of requests) {
            expect(options.headers['User-Agent']).to.equal(`ioBroker.bambulab/${version}`);
            expect(Object.keys(options.headers).filter(name => /^x-bbl/i.test(name))).to.deep.equal([]);
        }
    });

    it('names the reason of a rejection and pauses the requests', async () => {
        const adapter = fakeAdapter();
        const sync = new CloudSync(adapter);
        spools = { status: 403, data: '<!DOCTYPE html><html>Attention Required! | Cloudflare</html>' };
        tasks = { status: 403, data: { code: 8, error: 'Resource forbidden' } };
        await sync.refresh();
        expect(adapter.warnings[0]).to.contain('blocked by the web firewall');
        expect(adapter.warnings[0]).to.contain('Resource forbidden');
        expect(adapter.warnings[0]).to.contain('60 minutes');

        const count = requests.length;
        await sync.refresh();
        expect(requests).to.have.length(count);
        sync.pausedUntil = 0;
        await sync.refresh();
        expect(requests.length).to.be.greaterThan(count);
    });

    it('sends no request without a token', async () => {
        const adapter = fakeAdapter();
        adapter.token = '';
        await new CloudSync(adapter).refresh();
        expect(requests).to.deep.equal([]);
    });
});
