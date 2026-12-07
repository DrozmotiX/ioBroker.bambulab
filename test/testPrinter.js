const { expect } = require('chai');
const { Printer, mergeReport } = require('../lib/printer');
const BambulabDeviceManagement = require('../lib/deviceManagement');

/**
 * Minimal stand-in for the adapter instance: records state writes and timers,
 * no js-controller or MQTT broker needed.
 *
 * @returns {Record<string, any>} fake adapter
 */
function fakeAdapter() {
    const noop = () => {};
    return {
        config: {},
        log: { debug: noop, info: noop, warn: noop, error: noop, level: 'info' },
        states: {},
        setState(id, val) {
            this.states[id] = val;
            return Promise.resolve();
        },
        setStateChangedAsync(id, st) {
            this.states[id] = st.val;
            return Promise.resolve();
        },
        setTimeout: () => ({}),
        clearTimeout: noop,
        setInterval: () => ({}),
        clearInterval: noop,
        debugEnabled: () => false,
        updateConnectionState: noop,
    };
}

/**
 * Fake MQTT client that records published messages.
 *
 * @returns {Record<string, any>} fake client
 */
function fakeClient() {
    return {
        connected: true,
        published: [],
        publish(topic, payload) {
            this.published.push({ topic, payload: JSON.parse(payload) });
        },
        end() {},
    };
}

describe('Printer (one instance, several printers)', () => {
    it('keeps the runtime state of each printer separate', () => {
        const adapter = fakeAdapter();
        const a = new Printer(adapter, { serial: 'SERIAL_A', printerModel: 'X1' });
        const b = new Printer(adapter, { serial: 'SERIAL_B', printerModel: 'H2D-Series' });

        a.currentPrintingState = 1;
        b.currentPrintingState = -1;

        expect(a.shouldBlockGcodeCommand('G28')).to.equal(true);
        expect(b.shouldBlockGcodeCommand('G28')).to.equal(false);
        expect(a.isH2dPrinter()).to.equal(false);
        expect(b.isH2dPrinter()).to.equal(true);
        expect(a.timeouts).to.not.equal(b.timeouts);
        expect(a.connection).to.not.equal(b.connection);
    });

    it('publishes commands to the request topic of its own serial number', async () => {
        const adapter = fakeAdapter();
        const a = new Printer(adapter, { serial: 'SERIAL_A', printerModel: 'X1' });
        const b = new Printer(adapter, { serial: 'SERIAL_B', printerModel: 'X1' });
        a.client = fakeClient();
        b.client = fakeClient();

        await b.handleControl('pause', { val: true, ack: false });

        expect(a.client.published).to.have.length(0);
        expect(b.client.published).to.have.length(1);
        expect(b.client.published[0].topic).to.equal('device/SERIAL_B/request');
        expect(b.client.published[0].payload.print.command).to.equal('pause');
    });

    it('skips publishing while not connected', async () => {
        const a = new Printer(fakeAdapter(), { serial: 'SERIAL_A' });
        await a.handleControl('pause', { val: true, ack: false });
        expect(a.client).to.equal(null);
    });

    it('stop() clears timers and closes the client', () => {
        const a = new Printer(fakeAdapter(), { serial: 'SERIAL_A' });
        let ended = false;
        a.client = { end: () => (ended = true), removeAllListeners() {}, on() {} };
        a.timeouts.watchdog = {};
        a.timeouts.dataPolling = {};
        a.stop();
        expect(ended).to.equal(true);
        expect(a.timeouts.watchdog).to.equal(null);
        expect(a.timeouts.dataPolling).to.equal(null);
    });
});

describe('mergeReport', () => {
    it('merges delta reports and replaces the hms list', () => {
        const target = { print: { mc_percent: 10, layer_num: 3, hms: [{ code: 1 }, { code: 2 }] } };
        mergeReport(target, { print: { mc_percent: 12, hms: [] } });
        expect(target.print).to.deep.equal({ mc_percent: 12, layer_num: 3, hms: [] });
    });
});

describe('Device manager form', () => {
    const normalize = form => BambulabDeviceManagement.prototype.normalizeForm.call({}, form);

    it('trims the input and stores the access code as Password', () => {
        expect(
            normalize({
                serial: ' 01p00a123456789 ',
                name: ' Werkstatt ',
                connectionMode: 'lan',
                host: ' 192.168.1.20 ',
                accessCode: ' 12345678 ',
                printerModel: 'P1-Series',
            }),
        ).to.deep.equal({
            serial: '01P00A123456789',
            name: 'Werkstatt',
            connectionMode: 'lan',
            host: '192.168.1.20',
            Password: '12345678',
            printerModel: 'P1-Series',
        });
    });

    it('falls back to LAN and drops unknown models', () => {
        const settings = normalize({ serial: 'X', connectionMode: 'foo', printerModel: 'Z9' });
        expect(settings.connectionMode).to.equal('lan');
        expect(settings.printerModel).to.equal('');
    });
});
