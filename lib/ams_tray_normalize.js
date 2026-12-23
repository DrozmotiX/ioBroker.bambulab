'use strict';

/**
 * GitHub #204: Leerer AMS-Slot kommt oft nur als { "id": "2" } per MQTT.
 * Ohne Nachbearbeitung bleiben alte tray_type/cols in ioBroker hängen.
 */

/** Leer-Slot: alle typischen Filament-/RFID-Felder (MQTT + jsonExplorer). */
const EMPTY_AMS_TRAY = {
    state: 0,
    remain: -1,
    remain_g: 0,
    tray_type: '',
    tray_sub_brands: '',
    tray_color: '',
    tray_weight: '0',
    tray_diameter: '0.00',
    tray_temp: '0',
    tray_time: '0',
    bed_temp_type: '0',
    bed_temp: 0,
    nozzle_temp_max: '0',
    nozzle_temp_min: '0',
    tag_uid: '0000000000000000',
    tray_id_name: '',
    tray_info_idx: '',
    tray_uuid: '00000000000000000000000000000000',
    xcam_info: '000000000000000000000000',
    // Leeres Array → jsonExplorer schreibt "[]" nicht (alte Farbe bliebe).
    cols: '',
    ctype: 0,
    cali_idx: -1,
    k: 0,
    n: 0,
    total_len: 0,
    drying_temp: '',
    drying_time: '',
    // H2D / neuere Firmware (States können schon existieren)
    ins_cyc: 0,
    fila_id: '',
    color_m: '',
    p_t: 0,
};

/**
 * @param {string} key Feldname aus MQTT
 * @returns {string|number} Leerwert passend zum Feldtyp
 */
function defaultEmptyTrayField(key) {
    if (key === 'remain' || key === 'cali_idx') {
        return -1;
    }
    if (/^(state|ctype|k|n|total_len|remain_g|ins_cyc|p_t|bed_temp)$/.test(key)) {
        return 0;
    }
    return '';
}

/** Felder, die nur ein belegter Slot mitschickt. */
const FILAMENT_KEYS = [
    'cols',
    'tray_type',
    'tray_color',
    'tray_info_idx',
    'tray_sub_brands',
    'tag_uid',
    'tray_uuid',
    'remain',
];

/**
 * Nur id (oder id ohne Filament-Felder) = Slot leer laut Bambu-MQTT.
 * H3C (Filamentsystem, AMS-id 32) schickt leere Slots als { id, state } (z. B. state 160),
 * darum zählt `state` allein nicht als Filament-Angabe.
 *
 * @param {object} tray Eintrag aus ams.ams[n].tray[m]
 * @returns {boolean} true = Slot ist leer
 */
function isAmsTrayEmptyFromMqtt(tray) {
    if (!tray || typeof tray !== 'object' || tray.id === undefined) {
        return false;
    }
    return !FILAMENT_KEYS.some(
        k => tray[k] !== undefined && tray[k] !== '' && !(Array.isArray(tray[k]) && tray[k].length === 0),
    );
}

/**
 * Überschreibt den Tray-Eintrag mit Leer-Defaults, id bleibt erhalten.
 * Zusätzliche Keys aus altem MQTT werden neutralisiert (jsonExplorer-Update).
 *
 * @param {object} tray Tray-Eintrag, wird direkt geändert
 */
function applyEmptyAmsTrayDefaults(tray) {
    const id = tray.id;
    // Status vom Drucker behalten (H3C: 160 = leer), sonst 0
    const state = typeof tray.state === 'number' ? tray.state : EMPTY_AMS_TRAY.state;
    const staleKeys = Object.keys(tray).filter(k => k !== 'id');
    Object.keys(tray).forEach(k => delete tray[k]);
    Object.assign(tray, EMPTY_AMS_TRAY, { id, state });
    for (const key of staleKeys) {
        if (tray[key] === undefined) {
            tray[key] = defaultEmptyTrayField(key);
        }
    }
}

/**
 * Bambu liefert `ams.tray_exist_bits` als Hex-String (z. B. "1f", "2f").
 * Bit-Index: amsUnitId * 4 + trayId (pro AMS vier Slots 0–3).
 *
 * Nur für klassische AMS-Einheiten (id 0–7, Slot 0–3) ist das Schema bekannt.
 * AMS HT (id ≥ 128) und das H3C-Filamentsystem (id 32, 9 Slots, Maske z. B. "11f0000000")
 * nutzen eine andere Lage der Bits. Dort liefert die Funktion `true` (unbekannt = nicht löschen).
 * Vorher führte `1 << 128` (JS schiebt mod 32) und die 32-Bit-Kürzung großer Masken dazu,
 * dass belegte H3C-Slots 0–3 als leer gelöscht wurden.
 *
 * @param {string|number} trayExistBits aus MQTT
 * @param {string|number} amsUnitId AMS-Unit (0, 1, …)
 * @param {string|number} trayId Tray im Unit (0–3)
 * @returns {boolean} true = Rolle eingesteckt (oder unbekannt)
 */
function isTrayOccupiedInBitmask(trayExistBits, amsUnitId, trayId) {
    const text = String(trayExistBits).trim();
    if (!/^[0-9a-f]+$/i.test(text)) {
        return true;
    }
    const unit = Number(amsUnitId);
    const tray = Number(trayId);
    if (!Number.isInteger(unit) || !Number.isInteger(tray) || tray < 0 || tray > 3 || unit < 0 || unit > 7) {
        return true;
    }
    const bits = BigInt(`0x${text}`);
    return ((bits >> BigInt(unit * 4 + tray)) & 1n) === 1n;
}

/**
 * Leerer Slot: nur { id } ODER Bit in tray_exist_bits aus (H2D sendet manchmal trotzdem altes JSON).
 *
 * @param {object} tray Tray-Eintrag aus MQTT
 * @param {string|number|null|undefined} trayExistBits Belegungsmaske aus MQTT
 * @param {string|number} amsUnitId AMS-Unit-ID
 * @returns {boolean} true = Filamentdaten des Slots zurücksetzen
 */
function shouldClearAmsTray(tray, trayExistBits, amsUnitId) {
    // Klassisches AMS (id 0–7): { id, state } kann eine Teilmeldung eines belegten Slots sein,
    // dort entscheidet die Maske. Ohne Maske bleiben die Filamentdaten stehen.
    const unit = Number(amsUnitId);
    const isPartialReport = unit >= 0 && unit <= 7 && !!tray && tray.state !== undefined;
    if (!isPartialReport && isAmsTrayEmptyFromMqtt(tray)) {
        return true;
    }
    if (trayExistBits != null && String(trayExistBits).trim() !== '') {
        return !isTrayOccupiedInBitmask(trayExistBits, amsUnitId, tray.id);
    }
    return false;
}

/**
 * Nach jsonExplorer: bestehende Tray-States gezielt zurücksetzen (auch wenn MQTT nur { id } hatte).
 *
 * @param {object} adapter ioBroker-Adapterinstanz (this)
 * @param {string} serial Drucker-Seriennummer
 * @param {Array<{ unit: string, tray: string }>} clearedSlots geleerte Slots dieser Nachricht
 */
async function syncClearedTrayStates(adapter, serial, clearedSlots) {
    if (!clearedSlots || clearedSlots.length === 0 || !serial) {
        return;
    }
    const emptyVals = { ...EMPTY_AMS_TRAY };
    const ns = adapter.namespace;
    for (const { unit, tray } of clearedSlots) {
        const base = `${serial}.ams.ams.${unit}.tray.${tray}`;
        for (const [key, val] of Object.entries(emptyVals)) {
            const stateId = `${base}.${key}`;
            try {
                if (await adapter.existsStateAsync(stateId)) {
                    await adapter.setStateAsync(stateId, { val, ack: true });
                }
            } catch (e) {
                adapter.log.debug(`AMS leer: setState ${stateId}: ${e.message}`);
            }
        }
        try {
            const view = await adapter.getObjectViewAsync('state', {
                start: `${ns}.${base}.`,
                count: 250,
            });
            const objects = view && view.objects ? view.objects : {};
            for (const fullId of Object.keys(objects)) {
                const leaf = fullId.split('.').pop();
                if (leaf === 'id') {
                    continue;
                }
                if (Object.prototype.hasOwnProperty.call(emptyVals, leaf)) {
                    continue;
                }
                const stateId = fullId.startsWith(`${ns}.`) ? fullId.slice(ns.length + 1) : fullId;
                const val = defaultEmptyTrayField(leaf);
                try {
                    await adapter.setStateAsync(stateId, { val, ack: true });
                } catch (e) {
                    adapter.log.debug(`AMS leer: setState ${stateId}: ${e.message}`);
                }
            }
        } catch (e) {
            adapter.log.debug(`AMS leer: ObjectView ${base}: ${e.message}`);
        }
    }
}

module.exports = {
    isAmsTrayEmptyFromMqtt,
    applyEmptyAmsTrayDefaults,
    isTrayOccupiedInBitmask,
    shouldClearAmsTray,
    syncClearedTrayStates,
    defaultEmptyTrayField,
    EMPTY_AMS_TRAY,
};
