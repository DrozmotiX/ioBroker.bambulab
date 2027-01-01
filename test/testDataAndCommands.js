const { expect } = require('chai');
const reportStates = require('../lib/reportStates');
const convert = require('../lib/converter');
const { Printer, activeTrayFromTrayNow } = require('../lib/printer');
const { normalizePrinterModel } = require('../lib/models');

/**
 * Fake adapter: records state writes, warnings and timers.
 *
 * @returns {Record<string, any>} fake adapter
 */
function fakeAdapter() {
    const noop = () => {};
    const adapter = {
        config: {},
        language: 'en',
        errorCodesHMS: {},
        errorCodesHMSEn: {},
        warnings: [],
        states: {},
        timers: [],
        setState(id, val) {
            this.states[id] = val && typeof val === 'object' ? val : { val, ack: true };
            return Promise.resolve();
        },
        setStateChangedAsync(id, st) {
            this.states[id] = st;
            return Promise.resolve();
        },
        setStateChanged(id, val, ack) {
            this.states[id] = { val, ack };
        },
        setTimeout(fn, ms) {
            const t = { fn, ms };
            this.timers.push(t);
            return t;
        },
        clearTimeout: noop,
        setInterval: () => ({}),
        clearInterval: noop,
        debugEnabled: () => false,
        updateConnectionState: noop,
    };
    adapter.log = {
        debug: noop,
        info: noop,
        warn: msg => adapter.warnings.push(msg),
        error: msg => adapter.warnings.push(msg),
    };
    return adapter;
}

/** @returns {Record<string, any>} fake MQTT client recording published messages */
function fakeClient() {
    return {
        connected: true,
        published: [],
        publish(topic, payload) {
            this.published.push(JSON.parse(payload));
        },
        end() {},
    };
}

describe('Report data (#301, #303, #307, #309)', () => {
    let explored;
    const original = reportStates.exploreReport;
    before(() => {
        reportStates.exploreReport = async (_adapter, json) => {
            explored = json;
        };
    });
    after(() => {
        reportStates.exploreReport = original;
    });

    it('formats remaining time in minutes, also above 60 hours', () => {
        expect(convert.remainingTime(59)).to.equal('00:59');
        expect(convert.remainingTime(125)).to.equal('02:05');
        expect(convert.remainingTime(3600)).to.equal('60:00');
        expect(convert.remainingTime(4530)).to.equal('75:30');
    });

    it('keeps state and finishTime on partial reports without stg_cur', async () => {
        const p = new Printer(fakeAdapter(), { serial: 'S', printerModel: 'A1-Series' });
        await p.processReportInner({ print: { gcode_state: 'RUNNING', stg_cur: 0, mc_remaining_time: 90 } });
        expect(explored.finishTime).to.be.a('string').and.not.equal('');
        expect(p.shouldBlockGcodeCommand('G28')).to.equal(true);

        await p.processReportInner({ print: { mc_remaining_time: 80 } });
        expect(explored.finishTime).to.be.a('string').and.not.equal('');
        expect(p.shouldBlockGcodeCommand('G28')).to.equal(true);

        await p.processReportInner({ print: { gcode_state: 'FINISH', mc_remaining_time: 0 } });
        expect(explored.finishTime).to.equal('');
        expect(p.shouldBlockGcodeCommand('G28')).to.equal(false);
    });

    it('treats stg_cur 255 (A1/P1 idle) as idle', () => {
        const p = new Printer(fakeAdapter(), { serial: 'S' });
        p.currentPrintingState = 255;
        expect(p.isPrintingOrActiveState()).to.equal(false);
        p.currentPrintingState = 2;
        expect(p.isPrintingOrActiveState()).to.equal(true);
    });

    it('counts HMS errors and keeps them on reports without hms', async () => {
        const adapter = fakeAdapter();
        const p = new Printer(adapter, { serial: 'S', printerModel: 'X1-Series' });
        await p.processReportInner({
            print: {
                hms: [
                    { attr: 50331904, code: 65543 },
                    { attr: 50331904, code: 65544 },
                ],
            },
        });
        expect(adapter.states['S.hms.hmsErrorCount'].val).to.equal(2);
        expect(adapter.states['S.hms.hmsErrors'].val).to.equal(true);
        const codes = JSON.parse(adapter.states['S.hms.hmsErrorCode'].val).map(e => e.code);
        expect(codes).to.deep.equal(['HMS_0300_0100_0001_0007', 'HMS_0300_0100_0001_0008']);

        await p.processReportInner({ print: { mc_percent: 40 } });
        expect(adapter.states['S.hms.hmsErrorCount'].val).to.equal(2);

        await p.processReportInner({ print: { hms: [] } });
        expect(adapter.states['S.hms.hmsErrorCount'].val).to.equal(0);
        expect(adapter.states['S.hms.hmsErrors'].val).to.equal(false);
    });

    it('reads the door bit: X1 home_flag, H2 stat, none for P1/A1', async () => {
        const x1 = new Printer(fakeAdapter(), { serial: 'S', printerModel: 'X1-Series' });
        await x1.processReportInner({ print: { home_flag: 14796168 } });
        expect(explored.doorOpen).to.equal(true);
        await x1.processReportInner({ print: { home_flag: 6407560 } });
        expect(explored.doorOpen).to.equal(false);
        await x1.processReportInner({ print: { home_flag: -1058546177 } });
        expect(explored.doorOpen).to.equal(true);
        await x1.processReportInner({ print: { home_flag: -1066934785 } });
        expect(explored.doorOpen).to.equal(false);

        const h2 = new Printer(fakeAdapter(), { serial: 'S', printerModel: 'H2D-Series' });
        await h2.processReportInner({ print: { stat: '46A58008' } });
        expect(explored.doorOpen).to.equal(true);
        await h2.processReportInner({ print: { stat: '46258008' } });
        expect(explored.doorOpen).to.equal(false);

        const p1 = new Printer(fakeAdapter(), { serial: 'S', printerModel: 'P1-Series' });
        await p1.processReportInner({ print: { home_flag: 14796168 } });
        expect(explored).to.not.have.property('doorOpen');
    });
});

describe('Polling and model migration (#299)', () => {
    it('polls every model except X1', () => {
        for (const [model, polled] of [
            ['X1-Series', false],
            ['P1-Series', true],
            ['A1-Series', true],
            ['H2D-Series', true],
            ['', true],
        ]) {
            const adapter = fakeAdapter();
            const p = new Printer(adapter, { serial: 'S', printerModel: model, requestInterval: 5 });
            p.client = fakeClient();
            p.requestData();
            expect(adapter.timers.length, model).to.equal(polled ? 1 : 0);
        }
    });

    it('migrates short model values', () => {
        expect(normalizePrinterModel('X1')).to.deep.equal({ model: 'X1-Series', changed: true, known: true });
        expect(normalizePrinterModel('P1').model).to.equal('P1-Series');
        expect(normalizePrinterModel('H2D-Series')).to.deep.equal({ model: 'H2D-Series', changed: false, known: true });
        expect(normalizePrinterModel('').known).to.equal(false);
        expect(normalizePrinterModel('foo').known).to.equal(false);
    });
});

describe('Connection (#297, #298)', () => {
    it('warns once and goes offline when no data arrives after subscribing', () => {
        const adapter = fakeAdapter();
        const p = new Printer(adapter, { serial: 'S', host: '1.2.3.4' });
        p.connection.connected = true;
        p.startNoDataTimer();
        adapter.timers[0].fn();
        expect(adapter.warnings.join()).to.match(/no data/);
        expect(adapter.states['S.info.online'].val).to.equal(false);
        expect(p.connection.connected).to.equal(false);

        p.onDataReceived();
        expect(adapter.states['S.info.online'].val).to.equal(true);
        expect(p.connection.connected).to.equal(true);
    });

    it('logs one warning when the connection is closed', () => {
        const adapter = fakeAdapter();
        const p = new Printer(adapter, { serial: 'S' });
        p.connection.connected = true;
        p.markDisconnected();
        p.markDisconnected();
        expect(adapter.warnings).to.have.length(1);
        expect(adapter.states['S.info.online'].val).to.equal(false);
    });
});

describe('Commands (#304, #305, #311)', () => {
    it('buttons only react to true and are confirmed with ack', async () => {
        const adapter = fakeAdapter();
        const p = new Printer(adapter, { serial: 'S', printerModel: 'P1-Series' });
        p.client = fakeClient();
        await p.handleControl('pause', { val: false, ack: false });
        expect(p.client.published).to.have.length(0);
        await p.handleControl('pause', { val: true, ack: false });
        expect(p.client.published).to.have.length(1);
        expect(adapter.states['S.control.pause']).to.deep.equal({ val: true, ack: true });
    });

    it('warns when a command is written without connection', async () => {
        const adapter = fakeAdapter();
        const p = new Printer(adapter, { serial: 'S' });
        await p.handleControl('stop', { val: true, ack: false });
        expect(adapter.warnings.join()).to.match(/not connected/);
    });

    it('rounds and limits fan values, rejects invalid ones', async () => {
        const adapter = fakeAdapter();
        const p = new Printer(adapter, { serial: 'S', printerModel: 'P1-Series' });
        p.client = fakeClient();
        await p.handleControl('cooling_fan_speed', { val: 64, ack: false });
        expect(p.client.published[0].print.param).to.equal('M106 P1 S153\n');
        await p.handleControl('cooling_fan_speed', { val: 250, ack: false });
        expect(p.client.published[1].print.param).to.equal('M106 P1 S255\n');
        await p.handleControl('cooling_fan_speed', { val: 'abc', ack: false });
        expect(p.client.published).to.have.length(2);
        expect(adapter.warnings.join()).to.match(/no fan speed/);
        // reported step 9 (S153) is shown as 60 %, not 70 %
        expect(convert.fanSpeed('9')).to.equal(60);
        expect(convert.fanSpeed('15')).to.equal(100);
    });

    it('blocks moves in every line of custom G-code while printing', () => {
        const p = new Printer(fakeAdapter(), { serial: 'S' });
        p.lastGcodeState = 'RUNNING';
        expect(p.shouldBlockGcodeCommand('M104 S200\nG1 X10')).to.equal(true);
        expect(p.shouldBlockGcodeCommand('G2 X1 Y1 I1 J1')).to.equal(true);
        expect(p.shouldBlockGcodeCommand('G92 E0')).to.equal(true);
        expect(p.shouldBlockGcodeCommand('g1x10')).to.equal(true);
        expect(p.shouldBlockGcodeCommand('G01 X10')).to.equal(true);
        expect(p.shouldBlockGcodeCommand('M104 S200\\nG28')).to.equal(true);
        expect(p.shouldBlockGcodeCommand('M106 P1 S255\nM140 S60')).to.equal(false);
        expect(p.shouldBlockGcodeCommand('; G1 comment only')).to.equal(false);
        p.lastGcodeState = 'IDLE';
        expect(p.shouldBlockGcodeCommand('G28')).to.equal(false);
    });

    it('rejects invalid temperatures', async () => {
        const adapter = fakeAdapter();
        const p = new Printer(adapter, { serial: 'S' });
        p.client = fakeClient();
        await p.handleControl('nozzle_target_temper', { val: 'hot', ack: false });
        expect(p.client.published).to.have.length(0);
        await p.handleControl('nozzle_target_temper', { val: 215.4, ack: false });
        expect(p.client.published[0].print.param).to.equal('M104 S215 \n');
    });
});

describe('Fixes for 0.6 (bug candidates, #224, #316)', () => {
    let explored;
    const original = reportStates.exploreReport;
    before(() => {
        reportStates.exploreReport = async (_adapter, json) => {
            explored = json;
        };
    });
    after(() => {
        reportStates.exploreReport = original;
    });

    it('never sets the cloud lock in LAN mode', () => {
        const adapter = fakeAdapter();
        const p = new Printer(adapter, { serial: 'S', connectionMode: 'lan' });
        p.updatePrintFunFlags({ fun: '20000000' });
        p.markCloudPrintControlBlocked();
        expect(p.cloudPrintControlBlocked).to.equal(false);
        expect(adapter.states['S.info.cloudPrintControlBlocked']).to.equal(undefined);
    });

    it('cloud lock: ignores failures of other clients, releases a firmware lock when the flag is gone', () => {
        const adapter = fakeAdapter();
        const p = new Printer(adapter, { serial: 'S', connectionMode: 'cloud' });
        p.logMqttControlReport({ print: { command: 'gcode_line', result: 'failed' } });
        expect(p.cloudPrintControlBlocked).to.equal(false);

        p.printCommandSentAt = { gcode_line: Date.now() };
        p.logMqttControlReport({ print: { command: 'gcode_line', result: 'failed' } });
        expect(p.cloudPrintControlBlocked).to.equal(true);

        const q = new Printer(fakeAdapter(), { serial: 'S', connectionMode: 'cloud' });
        q.updatePrintFunFlags({ fun: '20000000' });
        expect(q.cloudPrintControlBlocked).to.equal(true);
        q.updatePrintFunFlags({ fun: '0' });
        expect(q.cloudPrintControlBlocked).to.equal(false);
    });

    it('publishes commands on the upper-case serial topic', async () => {
        const p = new Printer(fakeAdapter(), { serial: '01p00a123', printerModel: 'P1-Series' });
        const topics = [];
        p.client = { ...fakeClient(), publish: topic => topics.push(topic) };
        await p.handleControl('pause', { val: true, ack: false });
        expect(topics).to.deep.equal(['device/01P00A123/request']);
    });

    it('decodes packed H2D nozzle temperatures (target high word, current low word)', () => {
        const p = new Printer(fakeAdapter(), { serial: 'S', printerModel: 'H2D-Series' });
        const packed = (220 << 16) | 218;
        expect(p.decodeExtruderTempValue(packed)).to.equal(218);
        expect(p.decodeExtruderTempValue(packed, 'target')).to.equal(220);
        expect(p.decodeExtruderTempValue(215)).to.equal(215);
    });

    it('sets finishTimeLocal as HH:mm while printing (#316)', async () => {
        const p = new Printer(fakeAdapter(), { serial: 'S', printerModel: 'A1-Series' });
        await p.processReportInner({ print: { gcode_state: 'RUNNING', stg_cur: 0, mc_remaining_time: 90 } });
        expect(explored.finishTimeLocal).to.match(/^\d{2}:\d{2}$/);
        await p.processReportInner({ print: { gcode_state: 'FINISH', mc_remaining_time: 0 } });
        expect(explored.finishTimeLocal).to.equal('');
    });

    it('maps tray_now to slot, filament type and colour (#224)', async () => {
        expect(activeTrayFromTrayNow('255')).to.equal(null);
        expect(activeTrayFromTrayNow('254').label).to.equal('External spool');
        expect(activeTrayFromTrayNow('5').label).to.equal('AMS 2 slot 2');
        expect(activeTrayFromTrayNow('128').label).to.equal('AMS HT 1');

        const p = new Printer(fakeAdapter(), { serial: 'S', printerModel: 'X1-Series' });
        await p.processReportInner({
            print: {
                ams: {
                    tray_now: '1',
                    ams: [
                        {
                            id: '0',
                            tray: [
                                { id: '0', tray_type: 'PLA', tray_color: 'FFFFFFFF' },
                                { id: '1', tray_type: 'ABS', tray_color: 'FF0000FF' },
                            ],
                        },
                    ],
                },
            },
        });
        expect(explored.ams.active_tray).to.equal('AMS 1 slot 2');
        expect(explored.ams.active_filament_type).to.equal('ABS');
        expect(explored.ams.active_filament_color).to.equal('#FF0000');

        // delta report: only tray_now changes, tray data comes from the last report
        await p.processReportInner({ print: { ams: { tray_now: '0' } } });
        expect(explored.ams.active_filament_type).to.equal('PLA');
        await p.processReportInner({ print: { ams: { tray_now: '255' } } });
        expect(explored.ams.active_tray).to.equal('');
    });

    it('uses the source of the active extruder with several AMS units and two nozzles', async () => {
        const unit = (id, type, color) => ({
            id,
            tray: ['0', '1', '2', '3'].map(slot => ({ id: slot, tray_type: type, tray_color: color })),
        });
        const p = new Printer(fakeAdapter(), { serial: 'S', printerModel: 'H2C-Series' });
        await p.processReportInner({
            print: {
                // tray_now only counts inside the AMS of the nozzle here
                ams: { tray_now: '1', ams: [unit('0', 'PLA', 'FFFFFFFF'), unit('2', 'ABS', 'FF0000FF')] },
                vir_slot: [{ id: '254', tray_type: 'TPU', tray_color: '00FF00FF' }],
                device: {
                    extruder: {
                        info: [
                            { id: 0, snow: (2 << 8) | 1 },
                            { id: 1, snow: 3 },
                        ],
                        state: 2,
                    },
                },
            },
        });
        expect(explored.ams.active_tray).to.equal('AMS 3 slot 2');
        expect(explored.ams.active_filament_type).to.equal('ABS');
        expect(explored.ams.active_filament_color).to.equal('#FF0000');

        // the printer switches to the other nozzle, report without ams
        await p.processReportInner({ print: { device: { extruder: { state: 2 | (15 << 4) } } } });
        expect(explored.ams).to.equal(undefined);
        await p.processReportInner({ print: { device: { extruder: { state: 2 | (1 << 4) } } } });
        expect(explored.ams.active_tray).to.equal('AMS 1 slot 4');
        expect(explored.ams.active_filament_type).to.equal('PLA');

        // external spool of the left nozzle, then nothing loaded
        await p.processReportInner({ print: { device: { extruder: { info: [{ id: 1, snow: 0xfe00 }] } } } });
        expect(explored.ams.active_tray).to.equal('External spool');
        expect(explored.ams.active_filament_type).to.equal('TPU');
        await p.processReportInner({ print: { device: { extruder: { info: [{ id: 1, snow: 0xffff }] } } } });
        expect(explored.ams.active_tray).to.equal('');
    });

    it('updates the active filament when only the filament of the slot changes', async () => {
        const p = new Printer(fakeAdapter(), { serial: 'S', printerModel: 'P1-Series' });
        const tray = { id: '0', tray_type: 'PLA', tray_color: 'FFFFFFFF' };
        await p.processReportInner({ print: { ams: { tray_now: '0', ams: [{ id: '0', tray: [tray] }] } } });
        await p.processReportInner({
            print: { ams: { ams: [{ id: '0', tray: [{ id: '0', tray_type: 'PETG', tray_color: '0000FFFF' }] }] } },
        });
        expect(explored.ams.active_filament_type).to.equal('PETG');
        expect(explored.ams.active_filament_color).to.equal('#0000FF');
    });
});
