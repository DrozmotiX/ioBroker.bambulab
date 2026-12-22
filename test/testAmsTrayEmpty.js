const { expect } = require('chai');
const {
    isAmsTrayEmptyFromMqtt,
    applyEmptyAmsTrayDefaults,
    isTrayOccupiedInBitmask,
    shouldClearAmsTray,
} = require('../lib/ams_tray_normalize.js');

describe('AMS leerer Slot (#204)', () => {
    it('erkennt Minimal-JSON { id } wie in Issue #204', () => {
        expect(isAmsTrayEmptyFromMqtt({ id: '1' })).to.equal(true);
        expect(isAmsTrayEmptyFromMqtt({ id: 2, cols: ['FF0000FF'] })).to.equal(false);
    });

    it('setzt Leer-Defaults ohne alte cols', () => {
        const tray = { id: '0' };
        applyEmptyAmsTrayDefaults(tray);
        expect(tray.tray_type).to.equal('');
        expect(tray.cols).to.equal('');
        expect(tray.remain_g).to.equal(0);
        expect(tray.tray_weight).to.equal('0');
        expect(tray.remain).to.equal(-1);
        expect(tray.id).to.equal('0');
    });

    it('neutralisiert unbekannte Felder aus altem MQTT', () => {
        const tray = { id: '1', tray_type: 'PETG', ins_cyc: 5, custom_x: 'y' };
        applyEmptyAmsTrayDefaults(tray);
        expect(tray.tray_type).to.equal('');
        expect(tray.ins_cyc).to.equal(0);
        expect(tray.custom_x).to.equal('');
    });

    it('tray_exist_bits 2f: AMS1 Slot1 (tray.0) leer, Slot2 (tray.1) voll', () => {
        expect(isTrayOccupiedInBitmask('2f', 1, 0)).to.equal(false);
        expect(isTrayOccupiedInBitmask('2f', 1, 1)).to.equal(true);
        const stale = { id: '0', tray_type: 'PETG', cols: ['FF00FF'] };
        expect(shouldClearAmsTray(stale, '2f', 1)).to.equal(true);
    });

    it('H3C (AMS-id 32, Maske 11f0000000): Bitmaske wird nicht angewendet, Slots 0–3 bleiben', () => {
        // Vorher: 1 << 128 === 1 und 32-Bit-Kürzung → belegte Slots 0–3 wurden gelöscht
        for (let t = 0; t < 4; t++) {
            expect(isTrayOccupiedInBitmask('11f0000000', 32, t)).to.equal(true);
        }
        const belegt = { id: '0', tray_type: 'PLA', tray_color: 'FFFFFFFF', state: 11 };
        expect(shouldClearAmsTray(belegt, '11f0000000', 32)).to.equal(false);
    });

    it('große Masken werden ohne 32-Bit-Kürzung gelesen (AMS 7)', () => {
        expect(isTrayOccupiedInBitmask('10000000', 7, 0)).to.equal(true);
        expect(isTrayOccupiedInBitmask('10000000', 6, 0)).to.equal(false);
    });

    it('H3C leerer Slot { id, state: 160 } gilt als leer, state bleibt erhalten', () => {
        const tray = { id: '5', state: 160 };
        expect(isAmsTrayEmptyFromMqtt(tray)).to.equal(true);
        expect(shouldClearAmsTray(tray, '11f0000000', 32)).to.equal(true);
        applyEmptyAmsTrayDefaults(tray);
        expect(tray.state).to.equal(160);
        expect(tray.tray_type).to.equal('');
    });

    it('Slot mit Filament-Feldern und state gilt nicht als leer', () => {
        expect(isAmsTrayEmptyFromMqtt({ id: '4', state: 27, tray_type: 'PLA' })).to.equal(false);
        expect(isAmsTrayEmptyFromMqtt({ id: '4', remain: 50 })).to.equal(false);
    });

    it('klassisches AMS: { id, state } löscht nur, wenn die Maske den Slot als leer meldet', () => {
        const partial = { id: '0', state: 11 };
        expect(shouldClearAmsTray(partial, '1', 0)).to.equal(false);
        expect(shouldClearAmsTray(partial, undefined, 0)).to.equal(false);
        expect(shouldClearAmsTray(partial, '2', 0)).to.equal(true);
        expect(shouldClearAmsTray({ id: '0' }, '1', 0)).to.equal(true);
    });
});
