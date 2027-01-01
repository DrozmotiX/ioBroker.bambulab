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

    it('merges AMS units by id, not by position', () => {
        const first = { id: '0', tray: [{ id: '0', tray_type: 'PLA' }] };
        const third = { id: '2', tray: [{ id: '0', tray_type: 'ABS' }] };
        const delta = { id: '2', humidity: '3' };
        const copy = value => JSON.parse(JSON.stringify(value));

        const target = { ams: [copy(first)] };
        mergeReport(target, { ams: [copy(delta)] });
        expect(target.ams).to.deep.equal([first, delta]);

        // a delta in the buffer does not change the order of the full list
        const late = { ams: [copy(delta)] };
        mergeReport(late, { ams: [copy(first), copy(third)] });
        expect(late.ams).to.deep.equal([first, { ...third, humidity: '3' }]);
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

describe('Printer models P2S, X2D, H3C (#258, #275, #322)', () => {
    const models = require('../lib/models');
    const convert = require('../lib/converter');
    const { buildLanMqttConnect } = require('../lib/bambu-cloud');

    it('offers the new models in the device manager', () => {
        expect(models.PRINTER_MODELS).to.include.members(['P2S-Series', 'X2D-Series', 'H3C-Series']);
        // values stored in existing device objects must stay available
        expect(models.PRINTER_MODELS).to.include.members([
            'A1-Series',
            'H2C-Series',
            'H2D-Series',
            'P1-Series',
            'X1-Series',
        ]);
    });

    it('polls P2S and X2D like P1 and H2D', () => {
        expect(models.needsPolling('P2S-Series')).to.equal(true);
        expect(models.needsPolling('X2D-Series')).to.equal(true);
        expect(models.needsPolling('X1-Series')).to.equal(false);
    });

    it('switches the H3C work light with heatbed_light', () => {
        const h3c = new Printer(fakeAdapter(), { serial: 'S', printerModel: 'H3C-Series' });
        const x1 = new Printer(fakeAdapter(), { serial: 'S', printerModel: 'X1-Series' });
        expect(h3c.workHeadLedNode()).to.equal('heatbed_light');
        expect(x1.workHeadLedNode()).to.equal('work_light');
    });

    it('translates the new stage codes and 255 (idle)', () => {
        expect(convert.stageParser(39)).to.equal('Calibrating nozzle offset');
        expect(convert.stageParser(82)).to.equal('Stabilizing heatbed');
        expect(convert.stageParser(255)).to.equal('Idle');
        expect(convert.stageParser(99)).to.equal('99');
    });

    it('does not block G-code while a P1/P2 printer reports 255 (idle)', () => {
        const p = new Printer(fakeAdapter(), { serial: 'S', printerModel: 'P2S-Series' });
        p.currentPrintingState = 255;
        p.lastGcodeState = 'IDLE';
        expect(p.shouldBlockGcodeCommand('G28')).to.equal(false);
        p.lastGcodeState = 'RUNNING';
        expect(p.shouldBlockGcodeCommand('G28')).to.equal(true);
    });

    it('limits the LAN connection to TLS 1.2 (P2S hangs on TLS 1.3)', () => {
        const connect = buildLanMqttConnect({ host: '192.168.1.20', Password: 'x' });
        expect(connect.options.maxVersion).to.equal('TLSv1.2');
    });
});
