'use strict';

/*
 * Optional data from the Bambu account (#336, #291): spools of the Filament Manager and print history.
 *
 * The printer does not send these values over MQTT. Bambu does not document the API, so every
 * field is optional here and unknown answers never delete existing states.
 *
 * Units: weights in g, length in cm, costTime in s (planned print time).
 */

const bambuCloud = require('./bambu-cloud');

const REFRESH_INTERVAL_MS = 10 * 60 * 1000;
/** Pause after Bambu refused access or asked for fewer requests */
const REJECTED_PAUSE_MS = 60 * 60 * 1000;
const SPOOL_PAGE_SIZE = 100;
const SPOOL_MAX_PAGES = 20;
const HISTORY_LIMIT = 50;

/** Task status of the print history. 3 covers cancelled and failed, the API does not tell them apart. */
const TASK_STATUS = { 2: 'finished', 3: 'cancelled or failed' };

const SPOOL_STATES = {
    vendor: { name: 'Vendor', type: 'string', role: 'text' },
    type: { name: 'Material', type: 'string', role: 'text' },
    name: { name: 'Filament name, for example PLA Matte', type: 'string', role: 'text' },
    color: { name: 'Color', type: 'string', role: 'level.color.rgb' },
    remaining: { name: 'Remaining filament', type: 'number', role: 'value', unit: 'g' },
    total: { name: 'Filament weight of the full spool', type: 'number', role: 'value', unit: 'g' },
    remainingPercent: { name: 'Remaining filament', type: 'number', role: 'value', unit: '%' },
    rfid: { name: 'RFID of the spool, same value as tray_uuid', type: 'string', role: 'text' },
    note: { name: 'Note', type: 'string', role: 'text' },
};

const PRINT_STATES = {
    title: { name: 'Name of the print', type: 'string', role: 'text' },
    status: { name: 'Result', type: 'string', role: 'text' },
    startTime: { name: 'Start time', type: 'number', role: 'date' },
    endTime: { name: 'End time', type: 'number', role: 'date' },
    plannedDuration: { name: 'Planned print time', type: 'number', role: 'value', unit: 'min' },
    duration: { name: 'Real print time', type: 'number', role: 'value', unit: 'min' },
    weight: { name: 'Planned filament usage (weight)', type: 'number', role: 'value', unit: 'g' },
    length: { name: 'Planned filament usage (length)', type: 'number', role: 'value', unit: 'm' },
    cover: { name: 'Preview image (URL)', type: 'string', role: 'url' },
    filaments: { name: 'Planned filament usage per AMS slot', type: 'string', role: 'json' },
};

/**
 * @param {unknown} value - value of the API
 * @returns {number | null} finite number or null if the value is missing
 */
function toNumber(value) {
    if (value == null || value === '') {
        return null;
    }
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

/**
 * @param {unknown} value - value of the API
 * @returns {string} text, empty if the value is missing
 */
function toText(value) {
    return value == null ? '' : String(value);
}

/**
 * @param {unknown} value - RRGGBB or RRGGBBAA, with or without #
 * @returns {string} #RRGGBB or empty
 */
function toColor(value) {
    const match = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(toText(value).trim());
    return match ? `#${match[1].toUpperCase()}` : '';
}

/**
 * @param {unknown} value - ISO timestamp
 * @returns {number | null} milliseconds or null
 */
function toTimestamp(value) {
    const ms = value ? Date.parse(String(value)) : NaN;
    return Number.isNaN(ms) ? null : ms;
}

/**
 * @param {Record<string, any>} item - entry of my/filament/v2
 * @returns {Record<string, any>} spool with the keys of SPOOL_STATES plus id
 */
function parseSpool(item) {
    const remaining = toNumber(item.netWeight);
    const total = toNumber(item.totalNetWeight);
    return {
        id: toText(item.id),
        name: toText(item.filamentName),
        vendor: toText(item.filamentVendor),
        type: toText(item.filamentType),
        color: toColor(item.color),
        remaining,
        total,
        remainingPercent: remaining != null && total ? Math.round((remaining / total) * 100) : null,
        rfid: toText(item.RFID),
        note: toText(item.note),
    };
}

/**
 * @param {Record<string, any>} task - entry of my/tasks
 * @returns {Record<string, any>} print with the keys of PRINT_STATES plus id and serial
 */
function parseTask(task) {
    const startTime = toTimestamp(task.startTime);
    const endTime = toTimestamp(task.endTime);
    const plannedSeconds = toNumber(task.costTime);
    const lengthCm = toNumber(task.length);
    const ended = TASK_STATUS[task.status] !== undefined;
    const mapping = Array.isArray(task.amsDetailMapping) ? task.amsDetailMapping : [];
    return {
        id: toText(task.id),
        serial: toText(task.deviceId),
        title: toText(task.title),
        status: TASK_STATUS[task.status] || `unknown (${toText(task.status)})`,
        startTime,
        endTime: ended ? endTime : null,
        plannedDuration: plannedSeconds == null ? null : Math.round(plannedSeconds / 60),
        duration:
            ended && startTime != null && endTime != null && endTime >= startTime
                ? Math.round((endTime - startTime) / 60000)
                : null,
        weight: toNumber(task.weight),
        length: lengthCm == null ? null : Math.round(lengthCm) / 100,
        cover: toText(task.cover),
        filaments: mapping
            .filter(entry => entry && typeof entry === 'object')
            .map(entry => ({
                amsId: toNumber(entry.amsId),
                slotId: toNumber(entry.slotId),
                type: toText(entry.filamentType),
                color: toColor(entry.targetColor || entry.sourceColor),
                weight: toNumber(entry.weight),
            })),
    };
}

class CloudSync {
    /**
     * @param {Record<string, any>} adapter - adapter instance
     */
    constructor(adapter) {
        this.adapter = adapter;
        this.timer = null;
        this.running = false;
        this.lastError = '';
        /** No requests before this time, see REJECTED_PAUSE_MS */
        this.pausedUntil = 0;
        /** Objects created since the start, id -> name */
        this.knownObjects = new Map();
    }

    /** Read the data now and then every 10 minutes. */
    async start() {
        this.timer = this.adapter.setInterval(() => this.refresh(), REFRESH_INTERVAL_MS);
        await this.refresh();
    }

    /** Stop the interval, called on unload. */
    stop() {
        if (this.timer) {
            this.adapter.clearInterval(this.timer);
            this.timer = null;
        }
    }

    /** Read spools and print history. Never throws, one failing request does not stop the other. */
    async refresh() {
        if (this.running || this.adapter.unloading || Date.now() < this.pausedUntil) {
            return;
        }
        this.running = true;
        try {
            const token = await this.adapter.getCloudAccessToken();
            if (!token) {
                return;
            }
            const errors = [];
            for (const update of [() => this.updateSpools(token), () => this.updateHistory(token)]) {
                try {
                    await update();
                } catch (e) {
                    errors.push(e.message || String(e));
                    if ([401, 403, 429].includes(e.status)) {
                        this.pausedUntil = Date.now() + REJECTED_PAUSE_MS;
                    }
                }
            }
            this.reportErrors(errors.join('; '));
        } catch (e) {
            this.reportErrors(e.message || String(e));
        } finally {
            this.running = false;
        }
    }

    /**
     * Log a problem once, not on every interval.
     *
     * @param {string} text - error text, empty = no error
     */
    reportErrors(text) {
        if (this.adapter.unloading) {
            return;
        }
        if (text && text !== this.lastError) {
            const minutes = this.pausedUntil > Date.now() ? 60 : 10;
            this.adapter.log.warn(
                `Cloud data: ${text}. Existing values are kept, next try in about ${minutes} minutes.`,
            );
        } else if (!text && this.lastError) {
            this.adapter.log.info('Cloud data: available again');
        }
        this.lastError = text;
    }

    /**
     * All spools of the Filament Manager.
     *
     * @param {string} token - cloud access token
     * @returns {Promise<{spools: Record<string, any>[], complete: boolean}>} complete = false if pages are missing
     */
    async fetchSpools(token) {
        const spools = new Map();
        for (let page = 0; page < SPOOL_MAX_PAGES; page++) {
            const hits = await bambuCloud.fetchCloudList(token, this.adapter.config.cloudRegion, 'filaments', {
                offset: page === 0 ? 0 : spools.size,
                limit: SPOOL_PAGE_SIZE,
            });
            const before = spools.size;
            for (const spool of hits.filter(Boolean).map(parseSpool)) {
                if (spool.id) {
                    spools.set(spool.id, spool);
                }
            }
            // The server may return smaller pages than requested: only a page without new spools is the end
            if (spools.size === before) {
                return { spools: [...spools.values()], complete: true };
            }
        }
        return { spools: [...spools.values()], complete: false };
    }

    /**
     * @param {string} token - cloud access token
     */
    async updateSpools(token) {
        const { spools, complete } = await this.fetchSpools(token);
        await this.ensureObject('cloud', 'channel', { name: 'Data of the Bambu account' });
        await this.ensureObject('cloud.spools', 'folder', { name: 'Spools of the Filament Manager' });
        await this.writeState(
            'cloud.spoolList',
            { name: 'All spools of the Filament Manager', type: 'string', role: 'json' },
            JSON.stringify(spools),
        );

        const current = new Set();
        for (const spool of spools) {
            const id = `cloud.spools.${spool.id.replace(/[^\w-]/g, '_')}`;
            current.add(id);
            await this.ensureObject(id, 'channel', { name: spool.name || spool.type || spool.id });
            for (const [key, common] of Object.entries(SPOOL_STATES)) {
                await this.writeState(`${id}.${key}`, common, spool[key]);
            }
        }
        if (complete) {
            await this.removeOldSpools(current);
        }
    }

    /**
     * Delete the states of spools that no longer exist in the Filament Manager.
     *
     * @param {Set<string>} current - object ids of the existing spools
     */
    async removeOldSpools(current) {
        const prefix = `${this.adapter.namespace}.`;
        const channels = await this.adapter.getForeignObjectsAsync(`${prefix}cloud.spools.*`, 'channel');
        for (const fullId of Object.keys(channels || {})) {
            const id = fullId.substring(prefix.length);
            if (current.has(id)) {
                continue;
            }
            await this.adapter.delObjectAsync(id, { recursive: true });
            for (const known of [...this.knownObjects.keys()]) {
                if (known === id || known.startsWith(`${id}.`)) {
                    this.knownObjects.delete(known);
                }
            }
        }
    }

    /**
     * Print history of the account and the latest print of each printer of this instance.
     *
     * @param {string} token - cloud access token
     */
    async updateHistory(token) {
        const hits = await bambuCloud.fetchCloudList(token, this.adapter.config.cloudRegion, 'tasks', {
            limit: HISTORY_LIMIT,
        });
        const prints = hits
            .filter(Boolean)
            .map(parseTask)
            .sort((a, b) => (b.startTime || 0) - (a.startTime || 0));

        await this.ensureObject('cloud', 'channel', { name: 'Data of the Bambu account' });
        await this.writeState(
            'cloud.printHistory',
            { name: `Last ${HISTORY_LIMIT} prints of the account, newest first`, type: 'string', role: 'json' },
            JSON.stringify(prints),
        );

        for (const serial of this.adapter.printers.keys()) {
            const last = prints.find(p => p.serial.toUpperCase() === serial.toUpperCase());
            if (!last) {
                continue;
            }
            await this.ensureObject(`${serial}.lastPrint`, 'channel', { name: 'Latest print (Bambu account)' });
            for (const [key, common] of Object.entries(PRINT_STATES)) {
                const value = key === 'filaments' ? JSON.stringify(last.filaments) : last[key];
                await this.writeState(`${serial}.lastPrint.${key}`, common, value);
            }
        }
    }

    /**
     * Create an object once per start, again only if its name changed.
     *
     * @param {string} id - object id without namespace
     * @param {'state' | 'channel' | 'folder'} type - object type
     * @param {Record<string, any>} common - common part of the object
     */
    async ensureObject(id, type, common) {
        if (this.knownObjects.get(id) === common.name) {
            return;
        }
        await this.adapter.extendObjectAsync(id, { type, common, native: {} });
        this.knownObjects.set(id, common.name);
    }

    /**
     * @param {string} id - state id without namespace
     * @param {Record<string, any>} common - common part of the state object
     * @param {string | number | null} val - value, null = not provided by the cloud
     */
    async writeState(id, common, val) {
        await this.ensureObject(id, 'state', { ...common, read: true, write: false });
        await this.adapter.setStateChangedAsync(id, { val, ack: true });
    }
}

module.exports = { CloudSync, parseSpool, parseTask };
