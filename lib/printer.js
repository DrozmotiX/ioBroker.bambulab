'use strict';

/*
 * One Bambu Lab printer: MQTT connection, report processing and control commands.
 *
 * Everything that belongs to a single printer lives here instead of module-level variables,
 * so one adapter instance can run several printers (#56) and the module holds no shared
 * runtime state (#321). Account-wide data (cloud login, HMS translations, info.connection)
 * stays in the adapter (main.js) and is reached through this.adapter.
 */

const mqtt = require('mqtt'); // MQTT request library

const jsonExplorer = require('iobroker-jsonexplorer'); // Use jsonExplorer library
const convert = require('./converter'); // Load converter functions
const { canonicalizeSerial, decodeH2NozzleTemperatures, decodeH2ChamberTemperatures } = require('./h2');
const bambuCloud = require('./bambu-cloud'); // LAN vs. Cloud MQTT
const mqttPrintCoerce = require('./mqtt_print_coerce');
const amsTrayNormalize = require('./ams_tray_normalize');
const reportStates = require('./reportStates');
const models = require('./models');

/**
 * Keys whose value always replaces the buffered value instead of being merged.
 * hms is sent as a complete list – merging old and new entries would keep resolved errors.
 */
const REPLACE_ON_MERGE = new Set(['hms']);

/**
 * @param {any} list - part of a report
 * @returns {boolean} true for a list of objects with different `id` values
 */
function hasUniqueIds(list) {
    return (
        Array.isArray(list) &&
        list.length > 0 &&
        list.every(item => item !== null && typeof item === 'object' && item.id != null) &&
        new Set(list.map(item => String(item.id))).size === list.length
    );
}

/**
 * Merge two lists by the `id` of their entries, see mergeReport().
 *
 * @param {Record<string, any>[]} older - buffered list
 * @param {Record<string, any>[]} newer - list of the newer report
 * @returns {Record<string, any>[]} merged list. The state ids contain the position in the list, so the
 *   order of the more complete list is kept.
 */
function mergeListById(older, newer) {
    const merged = new Map(older.map(item => [String(item.id), item]));
    for (const item of newer) {
        const id = String(item.id);
        const known = merged.get(id);
        merged.set(id, known ? mergeReport(known, item) : item);
    }
    const order = newer.length > older.length ? [...newer, ...older] : [...older, ...newer];
    return [...new Set(order.map(item => String(item.id)))].map(id => merged.get(id));
}

/**
 * Deep-merge a newer MQTT report into a buffered one (in place).
 * Objects and arrays are merged key by key, so partial delta reports (P1/A1/H2 send only
 * changed fields) are not lost while the message buffer is active. Lists whose entries have an
 * `id` (AMS units, slots, extruders) are merged by id: a delta report can hold only the second
 * AMS, merged by index it would get the filaments of the first one.
 * The result equals processing all buffered reports one after another.
 *
 * @param {Record<string, any>} target - buffered (older) report, modified in place
 * @param {Record<string, any>} src - newer report
 * @returns {Record<string, any>} target
 */
function mergeReport(target, src) {
    for (const key of Object.keys(src)) {
        const s = src[key];
        const t = target[key];
        if (
            !REPLACE_ON_MERGE.has(key) &&
            s !== null &&
            t !== null &&
            typeof s === 'object' &&
            typeof t === 'object' &&
            Array.isArray(s) === Array.isArray(t)
        ) {
            if (hasUniqueIds(t) && hasUniqueIds(s)) {
                target[key] = mergeListById(t, s);
            } else {
                mergeReport(t, s);
            }
        } else {
            target[key] = s;
        }
    }
    return target;
}

/**
 * G-code commands blocked while a job runs (#311): moves (G0–G3), homing (G28),
 * absolute/relative positioning (G90/G91) and setting the position (G92).
 * Temperature and fan commands (M104, M140, M106, …) stay allowed.
 */
const blockedCommandsDuringPrinting = ['G0', 'G1', 'G2', 'G3', 'G28', 'G90', 'G91', 'G92'];

/** Control states that are buttons: they only react to true (#305) */
const CONTROL_BUTTONS = new Set(['homing', 'pause', 'stop', 'resume']);

/** gcode_state values of a running job (from the printer's MQTT report) */
const ACTIVE_GCODE_STATES = new Set(['RUNNING', 'PREPARE', 'PAUSE', 'SLICING', 'INIT']);
/** gcode_state values without a running job */
const INACTIVE_GCODE_STATES = new Set(['IDLE', 'FINISH', 'FAILED']);

/** Seconds after subscribing without any report until the "no data" warning (#298) */
const NO_DATA_TIMEOUT_MS = 30000;

/**
 * True if the broker rejected the login: MQTT 3.1.1 return codes 4 (bad user name or password)
 * and 5 (not authorized), MQTT 5 reason codes 134/135.
 *
 * @param {any} error - error of the MQTT client
 * @returns {boolean} login rejected
 */
function isAuthError(error) {
    const code = error && error.code;
    return code === 4 || code === 5 || code === 134 || code === 135;
}

/** home_flag / stat bit of the door sensor (0x00800000, see Home Assistant ha-bambulab) */
const DOOR_OPEN_BIT = 0x00800000;

/**
 * Door state from a report (#307).
 * X1: bit 23 of home_flag. H2 series (and newer models that send it): bit 23 of the hex string stat.
 * P1 and A1 have no door sensor, doorOpen is not written for them.
 *
 * @param {string} model - printer model series (X1-Series, P1-Series, …)
 * @param {Record<string, any>} print - print part of the report
 * @returns {boolean|undefined} true = open, false = closed, undefined = not in this report / no sensor
 */
function doorOpenFromReport(model, print) {
    if (!print) {
        return undefined;
    }
    if (/^(P1|A1)/i.test(model || '')) {
        return undefined;
    }
    if (/^X1/i.test(model || '')) {
        const flag = Number(print.home_flag);
        return print.home_flag == null || !Number.isFinite(flag) ? undefined : (flag & DOOR_OPEN_BIT) !== 0;
    }
    if (typeof print.stat === 'string' && /^[0-9a-f]+$/i.test(print.stat)) {
        return (parseInt(print.stat, 16) & DOOR_OPEN_BIT) !== 0;
    }
    return undefined;
}

/**
 * True if one line of G-code is blocked while a job runs.
 *
 * @param {string} line - one G-code line
 * @returns {boolean} line starts with a blocked command
 */
function isBlockedGcodeLine(line) {
    const code = String(line)
        .replace(/;.*$/, '') // comment
        .trim()
        .toUpperCase()
        .replace(/^N\d+\s*/, ''); // line number
    const match = /^G0*(\d+)(?![\d.])/.exec(code);
    return !!match && blockedCommandsDuringPrinting.includes(`G${match[1]}`);
}

/** Key of the external spool (vt_tray) in Printer.amsTrayCache, vir_slot uses `external-<id>` */
const EXTERNAL_TRAY = 'external';

/**
 * Slot behind ams.tray_now (#224).
 *
 * @param {string|number} trayNow - value of ams.tray_now
 * @returns {{key: string, label: string} | null} cache key and readable slot, null if no filament is loaded
 */
function activeTrayFromTrayNow(trayNow) {
    const n = Number(trayNow);
    if (!Number.isInteger(n) || n < 0 || n === 255) {
        return null;
    }
    if (n === 254) {
        return { key: EXTERNAL_TRAY, label: 'External spool' };
    }
    if (n >= 128) {
        // AMS HT: own unit id from 128, one slot
        return { key: `${n}-0`, label: `AMS HT ${n - 127}` };
    }
    const unit = Math.floor(n / 4);
    const slot = n % 4;
    return { key: `${unit}-${slot}`, label: `AMS ${unit + 1} slot ${slot + 1}` };
}

/**
 * Slot behind `snow` of an extruder (device.extruder.info): AMS unit id in the high byte, slot in the low byte.
 * Unlike ams.tray_now it is unique if the printer has several AMS units or two nozzles.
 *
 * @param {number} source - value of snow
 * @returns {{key: string, label: string} | null} cache key and readable slot, null if no filament is loaded
 */
function activeTrayFromExtruder(source) {
    const unit = source >> 8;
    const slot = source & 0xff;
    // 0xFF and 0xFFFF = nothing loaded
    if (source === 0xff || slot === 0xff) {
        return null;
    }
    if (unit === 255 || unit === 254) {
        return { key: `${EXTERNAL_TRAY}-${unit}`, label: 'External spool' };
    }
    if (unit >= 128) {
        return { key: `${unit}-${slot}`, label: `AMS HT ${unit - 127}` };
    }
    return { key: `${unit}-${slot}`, label: `AMS ${unit + 1} slot ${slot + 1}` };
}

/*
 * Connection settings of one printer (PrinterConfig), named like the instance settings up to 0.5.x:
 *   serial          serial number, also the first part of all state IDs
 *   host            IP address or host name (LAN)
 *   Password        LAN access code
 *   printerModel    model series as selected in the settings (X1, P1-Series, H2D-Series, …)
 *   connectionMode  'lan' (default) or 'cloud'
 *   requestInterval seconds between pushall requests for polled models
 *   messageBuffer   seconds to merge reports before processing, 0 = off
 */

class Printer {
    /**
     * @param {import('@iobroker/adapter-core').AdapterInstance & Record<string, any>} adapter - adapter instance
     * @param {Record<string, any>} config - connection settings of this printer (PrinterConfig above)
     */
    constructor(adapter, config) {
        this.adapter = adapter;
        this.config = config;
        this.serial = String(config.serial || '').trim();
        /** Name for log messages and the device manager */
        this.name = config.name || this.serial;
        this.model = config.printerModel || '';
        this.mode = config.connectionMode || 'lan';

        this.client = null;
        this.connection = {
            connected: false,
            connectError: false,
            initiated: false,
            reconnectMessageShown: false, // Track if we've shown the reconnection message
        };
        /** Running timers of this printer: reconnect, dataPolling, messageBuffer, watchdog */
        this.timeouts = {};
        /** Current stg_cur, used to block dangerous G-code while the printer works */
        this.currentPrintingState = null;

        /** Fortlaufende sequence_id – manche Befehle lehnen ständig „0“ ab */
        this.mqttPublishSeq = 0;
        /** H2D Luftkanal-Modus (0=Kühl) – vor M106-Lüftern ggf. set_airduct */
        this.h2dAirductModeCur = null;
        /**
         * Nach Schreibversuch: MQTT-Wert kurz nicht überschreiben (pushall setzt sonst sofort wieder 0).
         * Schlüssel = control-State-Name, Wert = { val, until }.
         */
        this.controlWriteOverrides = {};
        /** Cloud: print.gcode_line / set_fan answer "failed" or print.fun reports the firmware lock */
        this.cloudPrintControlBlocked = false;
        /** What set the lock: 'fun' (firmware flag, released when the flag is gone) or 'failure' */
        this.cloudPrintControlBlockedBy = null;
        /** Last AMS tray data by tray_now index, used for the active filament (#224) */
        this.amsTrayCache = {};
        /** Last ams.tray_now, delta reports often hold only the changed part */
        this.lastTrayNow = null;
        /** Filament source (snow) of each extruder: id -> value, and the extruder in use (0 = right) */
        this.extruderSources = {};
        this.activeExtruder = 0;
        /** Last written values of addActiveFilament() */
        this.lastActiveFilament = '';
        /** Folders of arrays that exist since the start, see reportStates.createArrayFolders() */
        this.knownFolders = new Set();
    }

    /**
     * Logger of the adapter, every message starts with the printer name
     * so the log stays readable with several printers in one instance.
     *
     * @returns {Record<string, (msg: string) => void>} logger
     */
    get log() {
        if (!this._log) {
            const prefix = () => `${this.name}: `;
            const log = this.adapter.log;
            this._log = {
                silly: msg => log.silly(prefix() + msg),
                debug: msg => log.debug(prefix() + msg),
                info: msg => log.info(prefix() + msg),
                warn: msg => log.warn(prefix() + msg),
                error: msg => log.error(prefix() + msg),
            };
        }
        return this._log;
    }

    /**
     * Create the info channel of this printer: online status and cloud flags.
     */
    async createInfoStates() {
        await this.adapter.extendObjectAsync(`${this.serial}.info`, {
            type: 'channel',
            common: { name: 'Information' },
            native: {},
        });
        const states = {
            online: {
                name: 'Printer connected',
                type: 'boolean',
                role: 'indicator.reachable',
                read: true,
                write: false,
                def: false,
            },
            cloudPrintControlBlocked: {
                name: 'Cloud: printer rejects print commands (fans, G-code)',
                type: 'boolean',
                role: 'indicator',
                read: true,
                write: false,
                def: false,
            },
            mqttPrintFun: {
                name: 'MQTT print.fun (Hex, Firmware-Flags)',
                type: 'string',
                role: 'text',
                read: true,
                write: false,
                def: '',
            },
        };
        for (const [id, common] of Object.entries(states)) {
            await this.adapter.extendObjectAsync(`${this.serial}.info.${id}`, { type: 'state', common, native: {} });
        }
        await this.adapter.setStateAsync(`${this.serial}.info.online`, false, true);
    }

    /**
     * Write the online state of this printer and update info.connection of the instance.
     *
     * @param {boolean} online - printer connected
     */
    setOnline(online) {
        this.adapter.setStateChanged(`${this.serial}.info.online`, !!online, true);
        this.adapter.updateConnectionState();
    }

    /**
     * Connection closed (by the printer, the network or the adapter). Logs one warning if the
     * printer was connected and sets info.online to false (#297).
     */
    markDisconnected() {
        this.clearNoDataTimer();
        if (this.connection.connected && !this.adapter.unloading) {
            this.log.warn(`Printer connection lost - this could be due to printer being powered off or network issues`);
        }
        this.connection.connected = false;
        this.connection.connectError = true;
        this.connection.initiated = false;
        this.setOnline(false);
    }

    /**
     * After subscribing: warn if the printer sends no data within NO_DATA_TIMEOUT_MS (#298).
     * Typical causes are a wrong serial number (topic without data) or LAN-only mode being off.
     */
    startNoDataTimer() {
        this.clearNoDataTimer();
        this.dataReceived = false;
        this.timeouts.noData = this.adapter.setTimeout(() => {
            this.timeouts.noData = null;
            if (this.dataReceived || this.adapter.unloading) {
                return;
            }
            if (!this.connection.noDataWarned) {
                this.log.warn(
                    `Connected, but the printer sent no data within ${NO_DATA_TIMEOUT_MS / 1000} seconds. Please check: ` +
                        `serial number (${this.serial}), ${this.mode === 'cloud' ? 'printer bound to this Bambu account' : `IP address (${this.config.host || 'not set'}), LAN mode / developer mode enabled on the printer`}`,
                );
                this.connection.noDataWarned = true;
            }
            // no data = not usable, show it as not connected (the watchdog rebuilds the connection)
            this.connection.connected = false;
            this.setOnline(false);
        }, NO_DATA_TIMEOUT_MS);
    }

    /** Stop the no-data timer. */
    clearNoDataTimer() {
        if (this.timeouts.noData) {
            this.adapter.clearTimeout(this.timeouts.noData);
            this.timeouts.noData = null;
        }
    }

    /** First message after (re)connecting: the printer is online. */
    onDataReceived() {
        if (this.dataReceived) {
            return;
        }
        this.dataReceived = true;
        this.clearNoDataTimer();
        if (this.connection.noDataWarned) {
            this.log.info('Printer sends data now');
            this.connection.noDataWarned = false;
        }
        this.connection.authErrorShown = false;
        this.connection.connected = true;
        this.setOnline(true);
    }

    /** @returns {boolean} true if the instance logs at debug/silly level */
    debugEnabled() {
        return this.adapter.debugEnabled();
    }

    /**
     * Connect to the printer and start the connection watchdog.
     */
    start() {
        // Handle MQTT messages (async: Cloud braucht vorher Login)
        this.mqttMessageHandle().catch(err => {
            if (err && (err.code === 'verifyCodeSent' || err.code === 'verifyCodePending')) {
                this.log.warn(err.message || err);
            } else {
                this.log.error(`MQTT setup failed: ${err.message || err}`);
            }
            this.connection.initiated = false;
            this.connection.connectError = true;
        });

        // Watchdog: rebuild the connection if it is lost and no reconnect succeeds
        this.timeouts.watchdog = this.adapter.setInterval(() => this.connectionWatchdog(), 60000);
    }

    /**
     * Stop all timers and close the MQTT connection.
     */
    stop() {
        for (const key of ['reconnect', 'dataPolling', 'messageBuffer', 'noData']) {
            if (this.timeouts[key]) {
                this.adapter.clearTimeout(this.timeouts[key]);
                this.timeouts[key] = null;
            }
        }
        if (this.timeouts.watchdog) {
            this.adapter.clearInterval(this.timeouts.watchdog);
            this.timeouts.watchdog = null;
        }
        this.pendingReport = null;
        if (this.client) {
            this.client.removeAllListeners();
            this.client.on('error', () => {}); // late socket errors of the closed client must not crash
            this.client.end(true);
            this.client = null;
        }
        this.connection.connected = false;
    }

    /**
     * Rebuilds the MQTT connection when the printer has been disconnected for more than 3 minutes.
     * Covers cases where the regular reconnect is not scheduled (e.g. connection closed without
     * an 'error' event) or a stale connection attempt blocks it.
     */
    connectionWatchdog() {
        if (this.connection.connected) {
            this.disconnectedSince = null;
            return;
        }
        if (this.adapter.cloudAuthHold) {
            return;
        }
        const now = Date.now();
        if (!this.disconnectedSince) {
            this.disconnectedSince = now;
            return;
        }
        if (now - this.disconnectedSince < 3 * 60000) {
            return;
        }
        this.disconnectedSince = now;
        this.log.debug('Watchdog: no connection for more than 3 minutes, rebuilding MQTT connection');
        this.connection.initiated = false;
        this.mqttMessageHandle().catch(err => {
            this.log.debug(`Watchdog reconnect failed: ${err.message || err}`);
            this.connection.initiated = false;
        });
    }

    /**
     * Handle MQTT connection & message
     */
    async mqttMessageHandle() {
        try {
            const modeEarly = this.mode;
            const hasCloudToken = !!(this.adapter.config.cloudAccessToken || '').trim();
            const hasCloudCode = !!(this.adapter.config.cloudVerifyCode || '').trim();
            if (modeEarly === 'cloud') {
                if (hasCloudToken || hasCloudCode) {
                    this.adapter.cloudAuthHold = false;
                } else if (this.adapter.cloudAuthHold) {
                    this.log.debug(
                        'Cloud: waiting for the e-mail code or access token in the instance settings – no new mail, no retry.',
                    );
                    return;
                }
            }

            // Prevent multiple concurrent connection attempts
            if (this.connection.initiated) {
                this.log.debug(`MQTT connection already in progress, skipping`);
                return;
            }

            // Only log connection attempt if we haven't shown the reconnect message yet
            if (!this.connection.reconnectMessageShown) {
                if (this.connection.connectError) {
                    this.log.info(
                        `Attempting to reconnect to printer - will retry automatically every 30 seconds until connection is restored`,
                    );
                    this.connection.reconnectMessageShown = true;
                } else {
                    this.log.info(`Try to connect to printer`);
                }
            } else {
                this.log.debug(`Retrying connection to printer`);
            }

            this.connection.initiated = true;

            // Properly close existing client if present
            if (this.client) {
                this.client.removeAllListeners();
                this.client.on('error', () => {}); // late socket errors of the old client must not crash
                this.client.end(true); // force: destroy the socket, the printer only accepts few MQTT connections
                this.client = null;
            }

            const connect = await this.adapter.resolveMqttConnect(this.config);
            const mode = this.mode;

            // Cloud: user_id merken; Token erst NACH „Printer connected“ speichern (Native-Update = Instanz-Neustart)
            if (mode === 'cloud') {
                if (connect.accessToken) {
                    const stored = (this.adapter.config.cloudAccessToken || '').trim();
                    const usedVerifyCode = !!(this.adapter.config.cloudVerifyCode || '').trim();
                    const mqttUser = connect.mqttUsername || connect.options?.username || '';
                    const uid = connect.cloudUserId || '';
                    const needsSave =
                        usedVerifyCode ||
                        connect.accessToken !== stored ||
                        (mqttUser && mqttUser !== (this.adapter.config.cloudMqttUsername || '').trim()) ||
                        (uid && uid !== String(this.adapter.config.cloudUserId || '').trim());
                    if (needsSave) {
                        this.adapter.pendingCloudCredentialSave = {
                            accessToken: connect.accessToken,
                            cloudMqttUsername: mqttUser,
                            cloudUserId: uid,
                        };
                    }
                }
                if (connect.cloudUserId) {
                    this.adapter.cloudUserId = connect.cloudUserId;
                    this.log.debug(`Cloud user_id for pushall: ${this.adapter.cloudUserId}`);
                }
            }

            this.log.info(`MQTT ${mode === 'cloud' ? 'Cloud' : 'LAN'} → ${connect.url.replace(/\/\/.*@/, '//')}`);

            // Connect to printer (LAN) or Bambu cloud broker
            this.client = mqtt.connect(connect.url, connect.options);

            // Establish connection to printer by MQTT
            this.client.on('connect', () => {
                if (!this.connection.connected) {
                    this.log.info(`Printer connected successfully`);
                }
                if (mode !== 'cloud') {
                    this.cloudPrintControlBlocked = false;
                    this.adapter.setState(`${this.serial}.info.cloudPrintControlBlocked`, false, true).catch(() => {});
                    this.applyCloudPrintBlockedUi().catch(() => {});
                }
                this.connection.connected = true;
                this.setOnline(this.connection.connected);
                this.connection.connectError = false;
                this.connection.initiated = false; // Reset initiated flag on successful connection
                this.connection.reconnectMessageShown = false; // Reset for future disconnections
                this.adapter.cloudAuthHold = false;

                // Cloud-Zugang persistent speichern (löst danach einen Neustart aus – MQTT war vorher schon OK)
                if (this.adapter.pendingCloudCredentialSave) {
                    const payload = this.adapter.pendingCloudCredentialSave;
                    this.adapter.pendingCloudCredentialSave = null;
                    this.adapter.saveCloudCredentials(payload).catch(err => {
                        const hint =
                            err && err.code === 'ENOENT'
                                ? 'Instance data folder missing – please update the adapter and log in again once.'
                                : 'Check the serial number; request a new e-mail code if needed.';
                        this.log.error(
                            `Cloud: credentials could not be saved after connecting: ${err.message || err} – ${hint}`,
                        );
                    });
                }

                this.createControlStates();

                if (mode === 'cloud' && this.cloudPrintControlBlocked) {
                    // A new cloud connection starts unblocked: the print.fun flag of the next report or
                    // the next failed command of ioBroker sets the lock again if it still applies.
                    this.cloudPrintControlBlocked = false;
                    this.adapter.setState(`${this.serial}.info.cloudPrintControlBlocked`, false, true).catch(() => {});
                    this.applyCloudPrintBlockedUi().catch(() => {});
                }

                // Subscribe on a printer topic after connection
                const mqttSerial = canonicalizeSerial(this.serial);
                this.client.subscribe([`device/${mqttSerial}/report`], () => {
                    this.log.debug(`Subscribed to printer data topic by serial | ${mqttSerial}`);
                    this.startNoDataTimer();
                    this.requestVersion();
                    this.requestData();
                });
            });

            // Receive MQTT messages
            this.client.on('message', async (topic, message) => {
                // Parse string to an JSON object. A truncated or broken report (e.g. unstable WiFi)
                // must not throw here: the async handler would end in an unhandled rejection (#306).
                let parsedMessage;
                try {
                    parsedMessage = JSON.parse(message.toString());
                } catch (e) {
                    this.log.warn(
                        `Invalid MQTT message from printer ignored (${message ? message.length : 0} bytes): ${e.message}`,
                    );
                    return;
                }
                if (!parsedMessage || typeof parsedMessage !== 'object') {
                    return;
                }
                message = parsedMessage;
                const printerInfo = parsedMessage.info;
                this.onDataReceived();

                // @ts-expect-error if print does not exist function will return false and skip
                this.logMqttControlReport(message);
                if (message && message.print && message && message.print.result) {
                    // Handle values for printer statistics
                    if (this.debugEnabled()) {
                        this.log.debug(`Printer message result ${JSON.stringify(message)}`);
                    }
                    // @ts-expect-error if system does not exist function will return false and skip
                } else if (message && message.print) {
                    if (this.debugEnabled()) {
                        this.log.debug(`Printer Message ${JSON.stringify(message)}`);
                    }
                    this.messageHandler(message);
                } else if (printerInfo && printerInfo.command === 'get_version') {
                    if (this.debugEnabled()) {
                        this.log.debug(`Printer version message ${JSON.stringify(message)}`);
                    }
                    await reportStates.createArrayFolders(
                        this.adapter,
                        printerInfo,
                        `${this.serial}.firmware`,
                        this.knownFolders,
                    );
                    await jsonExplorer.traverseJson(printerInfo, `${this.serial}.firmware`, false, false, 0);
                    // @ts-expect-error if command does not exist function will return false and skip
                } else if (message && message.command) {
                    this.log.info(`Response to control command ${JSON.stringify(message)}`);
                    // @ts-expect-error if system does not exist function will return false and skip
                } else if (message && message.system) {
                    // Handle values for system messages, used to acknowledge messages
                    if (this.debugEnabled()) {
                        this.log.debug(`System Message ${JSON.stringify(message)}`);
                    }
                } else if (message && message['t_utc']) {
                    // Handle values for system messages, used to acknowledge messages
                    // this.log.info(`System Message ${JSON.stringify(message)}`);
                    // TimeStamp Message, ignore
                } else {
                    if (this.debugEnabled()) {
                        this.log.debug(`Unknown Message ${JSON.stringify(message)}`);
                    }
                }
                this.connection.connected = true;
                this.connection.connectError = false;
            });

            // end: client closed by the adapter; close/offline: the printer or the network closed the
            // connection without an error (printer switched off, WLAN lost). One warning for all (#297)
            this.client.on('end', () => this.markDisconnected());
            this.client.on('close', () => this.markDisconnected());
            this.client.on('offline', () => this.markDisconnected());

            this.client.on('error', error => {
                const wasConnected = this.connection.connected;
                // mark as lost first, so the 'end' event of client.end() below logs no second warning
                this.connection.connected = false;
                this.clearNoDataTimer();
                if (isAuthError(error)) {
                    // wrong access code (LAN) or rejected cloud login – retrying does not help (#298)
                    if (!this.connection.authErrorShown) {
                        this.log.error(
                            `Printer rejected the login (${error.message || error}). Check the access code${
                                this.mode === 'cloud' ? ' and the Bambu cloud login' : ' in the printer settings'
                            }. The adapter keeps retrying every 30 seconds.`,
                        );
                        this.connection.authErrorShown = true;
                    }
                } else if ((wasConnected || !this.connection.connectError) && !this.adapter.unloading) {
                    // switched off printers are normal (e.g. power plug automation) – warning, not error
                    this.log.warn(`Connection issue occurred: ${error} - printer may be powered off or unreachable`);
                }
                // Close MQTT connection (force: socket is dead after keepalive timeout)
                if (this.client) {
                    this.client.end(true);
                }
                this.setOnline(false);

                // Try to reconnect by creating a new client instead of using reconnect()
                if (this.timeouts.reconnect) {
                    this.adapter.clearTimeout(this.timeouts.reconnect);
                    this.timeouts.reconnect = null;
                }
                this.timeouts.reconnect = this.adapter.setTimeout(() => {
                    if (this.adapter.cloudAuthHold) {
                        return;
                    }
                    // Create a new MQTT connection instead of reconnecting the ended client
                    this.mqttMessageHandle().catch(err => {
                        if (
                            err instanceof bambuCloud.BambuCloudAuthError &&
                            (err.code === 'verifyCodeSent' || err.code === 'verifyCodePending')
                        ) {
                            this.log.warn(err.message || err);
                        } else {
                            this.log.error(`MQTT reconnect failed: ${err.message || err}`);
                        }
                        this.connection.initiated = false;
                    });
                }, 30000);
                this.connection.connected = false;
                this.connection.connectError = true;
                this.connection.initiated = false;
            });
        } catch (e) {
            if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'verifyCodeSent') {
                // Kein Fehler: Bambu hat Code per Mail geschickt, Nutzer muss ihn eintragen
                this.log.warn(e.message || e);
                await this.adapter.markCloudEmailRequested();
                this.adapter.cloudAuthHold = true;
            } else if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'verifyCodePending') {
                this.log.warn(e.message || e);
                this.adapter.cloudAuthHold = true;
            } else if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'codeIncorrect') {
                this.log.error(e.message || e);
                this.adapter.cloudAuthHold = true;
            } else if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'codeExpired') {
                this.log.warn(`${e.message} Removing the old code from the settings and requesting a new mail…`);
                await this.adapter.recoverFromExpiredEmailCode();
            } else if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'emailCodeFailed') {
                this.log.error(e.message || e);
                this.adapter.cloudAuthHold = true;
            } else if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'tokenInvalid') {
                this.log.error(e.message || e);
                this.adapter.config.cloudAccessToken = '';
                await this.adapter.clearCloudCredentialsFile();
                this.adapter.cloudAuthHold = true;
                this.log.warn(
                    'Empty "Cloud access token" in the instance settings and save. Then start the instance – you get one e-mail with a code.',
                );
            } else if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'preferenceFailed') {
                this.log.error(e.message || e);
                this.adapter.cloudAuthHold = true;
                const freshToken = (e.cloudAccessTokenFromLogin || '').trim();
                if (freshToken) {
                    try {
                        await this.adapter.writeCloudCredentialsFile({
                            accessToken: freshToken,
                            cloudMqttUsername: (this.adapter.config.cloudMqttUsername || '').trim(),
                            cloudUserId: (this.adapter.config.cloudUserId || '').trim(),
                        });
                        this.log.warn(
                            'Login token saved in cloud-credentials.json. Enter "Cloud MQTT username" (u_…) from MQTTX, save, restart the instance.',
                        );
                    } catch (writeErr) {
                        this.log.warn(
                            `Cloud: token could not be saved (${writeErr.message || writeErr}) – enter it in the instance settings under "Cloud access token".`,
                        );
                    }
                }
            } else {
                this.log.error(`[MQTT Message handler] ${e} | ${e.stack}`);
            }
            this.connection.initiated = false;
        }
    }

    /**
     * Handle MQTT messages to ioBroker states
     *
     * @param {object} message - MQTT message to process
     */
    async messageHandler(message) {
        // Message buffer (throttle with merge): the first report is processed immediately,
        // reports arriving within the next `messageBuffer` seconds are merged and processed
        // once at the end of the window. Nothing is dropped, so delta reports stay consistent.
        // Changes of gcode_state / print_error are processed at once (no delay for status/alerts).
        const bufferSec = Number(this.config.messageBuffer) || 0;
        if (bufferSec <= 0) {
            return this.processReport(message);
        }

        if (!this.timeouts.messageBuffer && !this.pendingReport && !this.reportBusy) {
            this.startReportWindow(bufferSec);
            return this.processReport(message);
        }

        this.pendingReport = this.pendingReport ? mergeReport(this.pendingReport, message) : message;

        const pm = message.print;
        const urgent =
            pm &&
            ((pm.gcode_state !== undefined && pm.gcode_state !== this.lastGcodeState) ||
                (pm.print_error !== undefined && pm.print_error !== this.lastPrintError));
        if (urgent) {
            this.log.debug('Message buffer active, status change processed immediately');
            this.urgentPending = true;
            return this.flushPendingReport();
        }
        if (!this.timeouts.messageBuffer) {
            this.startReportWindow(bufferSec);
        }
        this.log.debug('Message buffer active, report merged');
    }

    /**
     * Start the buffer window; at its end buffered reports are processed.
     *
     * @param {number} bufferSec - window length in seconds
     */
    startReportWindow(bufferSec) {
        this.timeouts.messageBuffer = this.adapter.setTimeout(() => {
            this.timeouts.messageBuffer = null;
            if (this.pendingReport) {
                // keep throttling while reports keep coming
                this.startReportWindow(bufferSec);
                this.flushPendingReport();
            }
        }, bufferSec * 1000);
    }

    /** Process the buffered (merged) report, serialized so two runs never overlap. */
    async flushPendingReport() {
        if (this.reportBusy) {
            // a run is active – its end picks up pendingReport
            return;
        }
        while (this.pendingReport) {
            const report = this.pendingReport;
            this.pendingReport = null;
            this.urgentPending = false;
            await this.processReport(report);
        }
    }

    /**
     * Process one (possibly merged) MQTT report.
     *
     * @param {object} message - MQTT message to process
     */
    async processReport(message) {
        this.reportBusy = true;
        try {
            await this.processReportInner(message);
        } finally {
            this.reportBusy = false;
        }
        // reports merged while this run was active (status changes never wait for the window)
        if (this.pendingReport && (this.urgentPending || !this.timeouts.messageBuffer)) {
            await this.flushPendingReport();
        }
    }

    /**
     * @param {object} message - MQTT message to process
     */
    async processReportInner(message) {
        try {
            if (message.print) {
                if (message.print.gcode_state !== undefined) {
                    this.lastGcodeState = message.print.gcode_state;
                }
                if (message.print.print_error !== undefined) {
                    this.lastPrintError = message.print.print_error;
                }
            }

            if (message.print) {
                Object.assign(message.print, decodeH2NozzleTemperatures(message.print.device?.extruder?.info));
                Object.assign(message.print, decodeH2ChamberTemperatures(message.print.device?.ctc?.info?.temp));
                this.updatePrintFunFlags(message.print);
                const airduct = message.print.device && message.print.device.airduct;
                if (airduct && airduct.modeCur != null && this.isH2dPrinter()) {
                    this.h2dAirductModeCur = airduct.modeCur;
                }
                // H2D meldet Düsen-Temperaturen oft als große Rohwerte – vor jsonExplorer normalisieren
                this.normalizeH2dPrintTemperatures(message.print);

                // Modify values of JSON for states which need modification
                message.print.control = {};
                if (message.print.cooling_fan_speed != null) {
                    message.print.cooling_fan_speed = convert.fanSpeed(message.print.cooling_fan_speed);
                    message.print.control.cooling_fan_speed = message.print.cooling_fan_speed;
                }
                if (message.print.heatbreak_fan_speed != null) {
                    message.print.heatbreak_fan_speed = convert.fanSpeed(message.print.heatbreak_fan_speed);
                    message.print.control.heatbreak_fan_speed = message.print.heatbreak_fan_speed;
                }
                // Store original stg_cur value for printer state checking before conversion.
                // Delta reports (A1, P1, H2D) often have no stg_cur: keep the last known state then,
                // otherwise every partial report unlocks the G-code safety block (#301)
                const originalStgCur = message.print.stg_cur;
                if (originalStgCur != null) {
                    this.currentPrintingState = originalStgCur;
                }

                if (message.print.stg_cur != null) {
                    const stgCurLabel = convert.stageParser(originalStgCur);
                    message.print.stg_cur = stgCurLabel;
                    message.print.control.stg_cur = stgCurLabel;
                }
                if (message.print.big_fan1_speed != null) {
                    message.print.big_fan1_speed = convert.fanSpeed(message.print.big_fan1_speed);
                    message.print.control.big_fan1_speed = message.print.big_fan1_speed;
                }
                if (message.print.big_fan2_speed != null) {
                    message.print.big_fan2_speed = convert.fanSpeed(message.print.big_fan2_speed);
                    message.print.control.big_fan2_speed = message.print.big_fan2_speed;
                }
                if (message.print.spd_lvl != null) {
                    message.print.control.spd_lvl = message.print.spd_lvl;
                }
                if (message.print.bed_target_temper != null) {
                    message.print.control.bed_target_temper = message.print.bed_target_temper;
                }
                if (message.print.nozzle_target_temper != null) {
                    message.print.control.nozzle_target_temper = message.print.nozzle_target_temper;
                }
                if (message.print.mc_remaining_time != null) {
                    // finishTime only while a job runs, cleared only when the job really ended.
                    // Unknown state (no gcode_state/stg_cur received yet): leave finishTime as it is (#301)
                    const active = this.isPrintingOrActiveState();
                    if (active) {
                        const finish = new Date(Date.now() + Number(message.print.mc_remaining_time) * 60000);
                        message.print.finishTime = finish.toISOString();
                        // local time of the ioBroker system for visualisations and voice output (#316)
                        message.print.finishTimeLocal = `${String(finish.getHours()).padStart(2, '0')}:${String(
                            finish.getMinutes(),
                        ).padStart(2, '0')}`;
                    } else if (active === false) {
                        message.print.finishTime = '';
                        message.print.finishTimeLocal = '';
                    }
                    message.print.mc_remaining_time = convert.remainingTime(message.print.mc_remaining_time);
                }

                if (message.print.gcode_start_time != null) {
                    let gcode_start_timeFormatted = new Date(message.print.gcode_start_time * 1000).toString();
                    gcode_start_timeFormatted = gcode_start_timeFormatted.replace('"', '');
                    message.print.gcode_start_timeFormatted = gcode_start_timeFormatted;
                }
                if (message.print.vt_tray != null && message.print.vt_tray.bed_temp != null) {
                    message.print.vt_tray.bed_temp = +message.print.vt_tray.bed_temp;
                }
                // lights_report → Schreib-States (Kammer + Werklicht)
                this.syncLightsReportToControl(message.print);
                // Nutzer-Sollwert behalten, bis Drucker nachzieht (sonst springt z. B. Lüfter sofort auf 0)
                this.applyControlWriteOverrides(message.print);

                // Translate HMS Code & write to state.
                // Only reports that contain the hms list change the HMS states: delta reports without
                // it must not clear active errors (#303)
                if (Array.isArray(message.print.hms)) {
                    const hmsError = [];
                    for (const hms_code of Object.keys(message.print.hms).filter(k => /^\d+$/.test(k))) {
                        const attr = convert.DecimalHexTwosComplement(message.print.hms[hms_code].attr);
                        const code = convert.DecimalHexTwosComplement(message.print.hms[hms_code].code);

                        let full_code = (attr + code).replace(/(.{4})/g, '$1_');
                        full_code = full_code.substring(0, full_code.length - 1);
                        const urlEN = `https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/${full_code}`;

                        // system language first, then English, then a generic text
                        const hmsKey = full_code.replaceAll('_', '').toUpperCase();
                        const hmsEntry = this.adapter.errorCodesHMS[hmsKey] || this.adapter.errorCodesHMSEn[hmsKey];
                        const errorDesc = hmsEntry && hmsEntry.desc ? hmsEntry.desc : 'No description available';
                        const errorMessageArray = { code: `HMS_${full_code}`, 'url-EN': urlEN, description: errorDesc };
                        if (this.adapter.language.toUpperCase() !== 'EN') {
                            errorMessageArray['url-local'] =
                                `https://wiki.bambulab.com/${this.adapter.language}/x1/troubleshooting/hmscode/${full_code}`;
                        }
                        hmsError.push(errorMessageArray);
                    }

                    // only write when the list changed (usually "[]" on every report)
                    await this.adapter.setStateChangedAsync(`${this.serial}.hms.hmsErrorCode`, {
                        val: JSON.stringify(hmsError),
                        ack: true,
                    });
                    await this.adapter.setStateChangedAsync(`${this.serial}.hms.hmsErrorCount`, {
                        val: hmsError.length,
                        ack: true,
                    });
                    await this.adapter.setStateChangedAsync(`${this.serial}.hms.hmsErrors`, {
                        val: hmsError.length > 0,
                        ack: true,
                    });
                }

                // AMS-Temperaturen/remain_g: nicht nur bei einem AMS (bits „1“), auch bei zwei („3“), drei, …
                // AMS-Temperaturen/remain_g bei 1..n Einheiten (exist_bits: 1, 3, 7, …)
                const amsUnits = message.print.ams && message.print.ams.ams;
                const hasAmsList = Array.isArray(amsUnits)
                    ? amsUnits.length > 0
                    : amsUnits != null && typeof amsUnits === 'object';
                if (hasAmsList) {
                    const amsHandled = this.handleAMSUnits(message);
                    message.print.ams.ams = amsHandled.amsData;
                    this._amsTraysClearedThisMessage = amsHandled.cleared;
                }
                // Externe Spule (vt_tray): gleiche Gramm-Schätzung wie AMS-Slots
                const vtTray = message.print.vt_tray;
                if (vtTray && vtTray.remain_g == null) {
                    const pct = Number(vtTray.remain);
                    const nominalG = Number(vtTray.tray_weight);
                    if (!Number.isNaN(pct) && pct >= 0 && !Number.isNaN(nominalG) && nominalG > 0) {
                        vtTray.remain_g = Math.round((nominalG * pct) / 100);
                    }
                }
                if (vtTray) {
                    this.amsTrayCache[EXTERNAL_TRAY] = { ...this.amsTrayCache[EXTERNAL_TRAY], ...vtTray };
                }
                // H2 series: external spools as list, id 255 (right) and 254 (left)
                for (const spool of Array.isArray(message.print.vir_slot) ? message.print.vir_slot : []) {
                    if (spool && spool.id != null) {
                        const key = `${EXTERNAL_TRAY}-${spool.id}`;
                        this.amsTrayCache[key] = { ...this.amsTrayCache[key], ...spool };
                    }
                }
                this.addActiveFilament(message.print);
            }

            // Door sensor (#307)
            const doorOpen = doorOpenFromReport(this.model, message.print);
            if (doorOpen !== undefined) {
                message.print.doorOpen = doorOpen;
            }

            // Typ-Korrektur vor jsonExplorer (H2D: err_code/tar_id, siehe lib/mqtt_print_coerce.js)
            mqttPrintCoerce.coerceMqttPrintTypes(message.print);

            // H2D/H3C/P2S/X2D send many fields state_attr.js does not describe (yet) – no Sentry/warning spam
            const strictStateAttr = !models.isLenientStateAttr(this.model);

            mqttPrintCoerce.coerceMqttPrintTypes(message.print);

            // Explore JSON & create states
            const returnJONexplorer = await reportStates.exploreReport(
                this.adapter,
                message.print,
                this.serial,
                strictStateAttr,
                this.knownFolders,
            );
            if (this._amsTraysClearedThisMessage && this._amsTraysClearedThisMessage.length > 0) {
                await amsTrayNormalize.syncClearedTrayStates(
                    this.adapter,
                    this.serial,
                    this._amsTraysClearedThisMessage,
                );
                this._amsTraysClearedThisMessage = [];
            }
            if (this.debugEnabled()) {
                this.log.debug(`Response of JSONexploer: ${JSON.stringify(returnJONexplorer)}`);
            }
        } catch (e) {
            this.log.error(`[messageHandler] ${e} | ${e.stack}`);
        }
        // Only while connected: a buffered report can be processed after the connection was lost.
        // Setting initiated=true then blocks every reconnect ("connection already in progress").
        if (this.connection.connected) {
            this.connection.initiated = true;
        }
    }

    handleAMSUnits(message) {
        const amsData = message.print.ams.ams;
        const trayExistBits = message.print.ams && message.print.ams.tray_exist_bits;
        const cleared = [];
        // handle conversion for all AMS units
        for (const unit in amsData) {
            if (amsData[unit] !== null) {
                const amsUnitId = amsData[unit].id != null ? amsData[unit].id : unit;
                for (const tray in amsData[unit].tray) {
                    const trayObj = amsData[unit].tray[tray];
                    // #204: { id } nur ODER tray_exist_bits (H2D hält altes cols-JSON oft noch)
                    const trayId = trayObj && trayObj.id != null ? trayObj.id : tray;
                    const cacheKey = `${amsUnitId}-${trayId}`;
                    if (amsTrayNormalize.shouldClearAmsTray(trayObj, trayExistBits, amsUnitId)) {
                        amsTrayNormalize.applyEmptyAmsTrayDefaults(trayObj);
                        cleared.push({ unit, tray });
                        delete this.amsTrayCache[cacheKey];
                        continue;
                    }
                    // delta reports only hold changed keys: merge them into the last known data
                    this.amsTrayCache[cacheKey] = { ...this.amsTrayCache[cacheKey], ...trayObj };
                    if (trayObj.bed_temp != null) {
                        trayObj.bed_temp = parseInt(trayObj.bed_temp, 10);
                    }
                    // Gramm-Schätzung wie in der Bambu-App (RFID-Nenngewicht × Rest-%), nur wenn der Drucker kein remain_g sendet.
                    if (trayObj.remain_g == null) {
                        const pct = Number(trayObj.remain);
                        const nominalG = Number(trayObj.tray_weight);
                        if (!Number.isNaN(pct) && pct >= 0 && !Number.isNaN(nominalG) && nominalG > 0) {
                            trayObj.remain_g = Math.round((nominalG * pct) / 100);
                        }
                    }
                }
            }
        }
        return { amsData, cleared };
    }

    /**
     * Active filament (#224): slot, filament type and colour as own states.
     *
     * Printers that report the filament source of their extruders (device.extruder) use that value. Their
     * ams.tray_now is not unique with several AMS units or two nozzles. All others use ams.tray_now:
     * 255 = none, 254 = external spool, 128–253 = AMS HT unit (one slot), otherwise AMS unit * 4 + slot.
     *
     * @param {Record<string, any>} print - print part of the report, changed in place
     */
    addActiveFilament(print) {
        const extruder = print.device && print.device.extruder;
        if (extruder) {
            for (const info of Array.isArray(extruder.info) ? extruder.info : []) {
                if (info && info.id != null && Number.isInteger(info.snow)) {
                    this.extruderSources[info.id] = info.snow;
                }
            }
            // bits 4–7: extruder in use, 15 while the printer switches the nozzle
            const current = (Number(extruder.state) >> 4) & 0xf;
            if (extruder.state != null && current <= 1) {
                this.activeExtruder = current;
            }
        }
        const trayNow = print.ams && print.ams.tray_now;
        if (trayNow != null && trayNow !== '') {
            this.lastTrayNow = trayNow;
        }

        const source = this.extruderSources[this.activeExtruder];
        if (source === undefined && this.lastTrayNow === null) {
            return;
        }
        const active = source === undefined ? activeTrayFromTrayNow(this.lastTrayNow) : activeTrayFromExtruder(source);
        let tray = {};
        if (active) {
            const external = active.key.startsWith(EXTERNAL_TRAY) ? this.amsTrayCache[EXTERNAL_TRAY] : undefined;
            tray = this.amsTrayCache[active.key] || external || {};
        }
        const values = {
            active_tray: active ? active.label : '',
            active_filament_type: tray.tray_type || '',
            active_filament_color: tray.tray_color ? `#${String(tray.tray_color).substring(0, 6)}` : '',
        };
        const text = JSON.stringify(values);
        // also without tray_now in the report: the filament of the active slot or the extruder can change alone
        if (trayNow != null || text !== this.lastActiveFilament) {
            print.ams = Object.assign(print.ams || {}, values);
            this.lastActiveFilament = text;
        }
    }

    /**
     * Bambu user_id für pushall / system-Befehle (Cloud: aus Login, LAN: Platzhalter wie bisher).
     */
    mqttCommandUserId() {
        const fromConfig = this.adapter.cloudUserId || String(this.adapter.config.cloudUserId || '').trim();
        if (fromConfig) {
            return fromConfig;
        }
        return '1234567890';
    }

    /**
     * Cloud: user_id nur in print.* (OpenBambu/HA) – nicht an system.ledctrl (Kammer funktioniert ohne).
     * Zusätzliche user_id an der Wurzel kann print.gcode_line am H2D ablehnen.
     *
     * @param msg
     */
    applyMqttUserId(msg) {
        if (!msg || this.mode !== 'cloud') {
            return msg;
        }
        const uid = this.mqttCommandUserId();
        if (uid === '1234567890') {
            this.log.warn(
                'Cloud: user_id missing – control commands can fail. Log in to the cloud once (e-mail code).',
            );
        }
        if (msg.print && msg.print.user_id == null) {
            msg.print.user_id = uid;
        }
        return msg;
    }

    nextMqttSequenceId() {
        this.mqttPublishSeq = (this.mqttPublishSeq + 1) % 100000;
        return String(this.mqttPublishSeq);
    }

    /**
     * Drucker-Antwort auf Steuerbefehl (Fehler → Warnung im Log).
     *
     * @param message
     */
    logMqttControlReport(message) {
        if (!message) {
            return;
        }
        const sys = message.system;
        if (sys && sys.command === 'ledctrl') {
            const result = sys.result || sys.reason || sys.msg;
            const resultStr = result != null ? String(result).toUpperCase() : '';
            if (result != null && resultStr !== 'SUCCESS') {
                const sentAt = this.ledCommandSentAt && this.ledCommandSentAt[sys.led_node];
                const ownCommand = sentAt && Date.now() - sentAt < 30000;
                if (ownCommand) {
                    this.log.warn(`LED ${sys.led_node || '?'}: ${result}`);
                } else {
                    // answer to a command of another client or a node this printer does not have
                    this.log.debug(`LED ${sys.led_node || '?'}: ${result} (not sent by ioBroker)`);
                }
            }
            const workNode = this.workHeadLedNode();
            if (sys.led_node === workNode && this.serial) {
                if (resultStr === 'SUCCESS') {
                    const on = sys.led_mode === 'on' || sys.led_mode === 'flashing';
                    this.adapter.setState(`${this.serial}.control.lightWorkHead`, on, true).catch(() => {});
                } else if (this.isH2dPrinter() && sys.led_node === 'heatbed_light') {
                    this.log.warn(
                        'H2D heatbed_light: printer answers fail – the light can still change; the switch state keeps the written value.',
                    );
                }
            }
        }
        const pr = message.print;
        if (pr && pr.result != null && String(pr.result).toUpperCase() !== 'SUCCESS') {
            // Kalibrier-Abfragen (oft während Filamentwechsel) – kein Pause/Lüfter-Befehl vom Adapter
            const caliNoise = pr.command === 'extrusion_cali_get' || pr.command === 'extrusion_cali_sel';
            if (caliNoise) {
                this.log.debug(`print.${pr.command}: ${pr.result} (firmware/AMS, not sent by ioBroker)`);
            } else if (
                this.mode === 'cloud' &&
                (pr.command === 'pause' || pr.command === 'resume' || pr.command === 'stop')
            ) {
                this.log.warn(
                    `print.${pr.command}: ${pr.result} – job control over the cloud is often blocked (like fans); use LAN mode for full control.`,
                );
            } else {
                const sentAt = this.printCommandSentAt && this.printCommandSentAt[pr.command];
                if (sentAt && Date.now() - sentAt < 30000) {
                    this.log.warn(`print.${pr.command || '?'}: ${pr.result}`);
                } else {
                    // answer to a command of another client (Bambu Studio, Handy, display)
                    this.log.debug(`print.${pr.command || '?'}: ${pr.result} (not sent by ioBroker)`);
                }
            }
            // only failures of own commands: other clients (Bambu Studio, app) get answers on the same topic
            const ownSentAt = this.printCommandSentAt && this.printCommandSentAt[pr.command];
            const ownCommand = ownSentAt && Date.now() - ownSentAt < 30000;
            if (ownCommand && (pr.command === 'set_fan' || pr.command === 'gcode_line')) {
                this.markCloudPrintControlBlocked();
            }
        }
    }

    /**
     * Firmware-Flag print.fun (Hex) – Bit 0x20000000 = Remote-G-Code/Lüfter oft gesperrt
     *
     * @param print
     */
    updatePrintFunFlags(print) {
        if (!print || print.fun == null || print.fun === '') {
            return;
        }
        const funHex = String(print.fun).trim();
        this.adapter.setState(`${this.serial}.info.mqttPrintFun`, funHex, true).catch(() => {});
        const funInt = parseInt(funHex, 16);
        if (Number.isNaN(funInt)) {
            return;
        }
        if ((funInt & 0x20000000) !== 0) {
            this.markCloudPrintControlBlocked('fun');
        } else if (this.cloudPrintControlBlocked && this.cloudPrintControlBlockedBy === 'fun') {
            // the firmware no longer reports the lock
            this.cloudPrintControlBlocked = false;
            this.cloudPrintControlBlockedBy = null;
            this.adapter.setState(`${this.serial}.info.cloudPrintControlBlocked`, false, true).catch(() => {});
            this.applyCloudPrintBlockedUi().catch(() => {});
        }
    }

    /**
     * The printer rejects print.* commands sent through the Bambu cloud. Only in cloud mode:
     * over LAN the same answers or flags must not lock the controls.
     *
     * @param {'fun'|'failure'} [reason] - print.fun flag or a failed own command
     */
    markCloudPrintControlBlocked(reason = 'failure') {
        if (this.mode !== 'cloud' || this.cloudPrintControlBlocked) {
            return;
        }
        this.cloudPrintControlBlocked = true;
        this.cloudPrintControlBlockedBy = reason;
        this.adapter.setState(`${this.serial}.info.cloudPrintControlBlocked`, true, true).catch(() => {});
        // info, not warn: expected state of some printers in cloud mode, not an error
        this.log.info(
            'Cloud: the printer rejects remote print commands (fans, G-code, pause, …) → info.cloudPrintControlBlocked=true. Full control only in LAN mode (printer IP + access code). The lock is checked again on the next cloud connection.',
        );
        this.applyCloudPrintBlockedUi().catch(err => {
            this.log.debug(`Cloud-Sperre UI (write-Flags): ${err.message || err}`);
        });
    }

    /**
     * Cloud lock: the control states for fans, temperatures, G-code and pause/resume/stop become
     * read-only, so a visualisation does not suggest they work. The H2D also rejects pause/stop
     * over the cloud, so those are locked as well.
     */
    async applyCloudPrintBlockedUi() {
        const serial = this.serial;
        if (!serial) {
            return;
        }
        const cloud = this.mode === 'cloud';
        const writeAllowed = !cloud || !this.cloudPrintControlBlocked;
        const names = [
            'cooling_fan_speed',
            'heatbreak_fan_speed',
            'big_fan1_speed',
            'big_fan2_speed',
            'bed_target_temper',
            'nozzle_target_temper',
            'spd_lvl',
            '_customGcode',
            'pause',
            'resume',
            'stop',
        ];
        for (const name of names) {
            const id = `${serial}.control.${name}`;
            try {
                const obj = await this.adapter.getObjectAsync(id);
                if (!obj || !obj.common) {
                    continue;
                }
                if (obj.common.write === writeAllowed) {
                    continue;
                }
                await this.adapter.extendObjectAsync(id, { common: { write: writeAllowed } });
            } catch {
                // State existiert erst nach erstem MQTT (jsonExplorer) – ok
            }
        }
    }

    /**
     * Cloud-H2D: gesperrte print.*-Befehle nicht senden (H2D-Test: auch pause → failed).
     *
     * @param msg
     */
    shouldSkipCloudPrintCommand(msg) {
        if (this.mode !== 'cloud' || !this.cloudPrintControlBlocked || !msg?.print) {
            return false;
        }
        const cmd = msg.print.command;
        if (!cmd) {
            return false;
        }
        // pushing.* / reine Status-Abfragen haben kein print.command – hier nicht betroffen
        return true;
    }

    setControlWriteOverride(controlName, val, seconds = 45) {
        this.controlWriteOverrides[controlName] = {
            val,
            until: Date.now() + seconds * 1000,
        };
    }

    isControlWriteOverrideActive(controlName) {
        const o = this.controlWriteOverrides[controlName];
        if (!o) {
            return false;
        }
        if (o.until <= Date.now()) {
            delete this.controlWriteOverrides[controlName];
            return false;
        }
        return true;
    }

    /**
     * Schreib-States aus MQTT nur anwenden, wenn kein frischer Nutzer-Override aktiv ist
     *
     * @param print
     */
    applyControlWriteOverrides(print) {
        if (!print || !print.control) {
            return;
        }
        const fanKeys = ['cooling_fan_speed', 'big_fan1_speed', 'big_fan2_speed', 'heatbreak_fan_speed'];
        for (const key of fanKeys) {
            if (this.isControlWriteOverrideActive(key)) {
                const v = this.controlWriteOverrides[key].val;
                print.control[key] = v;
                print[key] = v;
            }
        }
        if (this.isControlWriteOverrideActive('lightWorkHead')) {
            print.control.lightWorkHead = !!this.controlWriteOverrides.lightWorkHead.val;
        }
    }

    /**
     * H2D sends some nozzle temperatures as packed 32-bit word: target in the high 16 bits,
     * current temperature in the low 16 bits (same format as decodeH2NozzleTemperatures).
     *
     * @param {any} raw - value from the report
     * @param {'current'|'target'} [part] - which half to return
     * @returns {any} temperature in °C, other values unchanged
     */
    decodeExtruderTempValue(raw, part = 'current') {
        if (raw == null || typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0xffff) {
            return raw;
        }
        return part === 'target' ? (raw >>> 16) & 0xffff : raw & 0xffff;
    }

    normalizeH2dPrintTemperatures(print) {
        if (!/^H2D/i.test(this.model) || !print) {
            return;
        }
        const infos = print.device?.extruder?.info;
        if (Array.isArray(infos)) {
            for (const ex of infos) {
                if (ex && ex.temp != null) {
                    ex.temp = this.decodeExtruderTempValue(ex.temp);
                }
            }
        }
        if (print.nozzle_temper != null) {
            print.nozzle_temper = this.decodeExtruderTempValue(print.nozzle_temper);
        }
        if (print.nozzle_target_temper != null) {
            print.nozzle_target_temper = this.decodeExtruderTempValue(print.nozzle_target_temper, 'target');
        }
    }

    /** H2D: zwei LED-Leisten (chamber_light + chamber_light2), sonst eine. */
    usesDualChamberLights() {
        return /^H2D/i.test(this.model);
    }

    isH2dPrinter() {
        return /^H2D/i.test(this.model);
    }

    /**
     * Werklicht-Knoten: H2D und H3C nutzen heatbed_light (HA), X1 nutzt work_light.
     * work_light am H2D zu schicken bewirkt nichts – daher Modell-abhängig wählen.
     */
    workHeadLedNode() {
        return models.usesHeatbedLight(this.model) ? 'heatbed_light' : 'work_light';
    }

    /**
     * Lüfter-Sollwert (0–100 %) → G-code S0–255 (wie ha-bambulab: 10 %-Schritte, ceil).
     * Format: "M106 P1 S127\n" – eine Zeile, kein M145 (Mehrzeiler löst am H2D oft „MQTT fehlgeschlagen“ aus).
     *
     * @param fanP
     * @param percent
     */
    buildFanSpeedGcode(fanP, percent) {
        let p = Number(percent);
        if (Number.isNaN(p)) {
            p = 0;
        }
        p = Math.round(p / 10) * 10;
        p = Math.max(0, Math.min(100, p));
        const s = Math.ceil((255 * p) / 100);
        return `M106 P${fanP} S${s}\n`;
    }

    buildPrintGcodeLineMessage(gcodeParam) {
        return {
            print: {
                sequence_id: this.nextMqttSequenceId(),
                command: 'gcode_line',
                param: gcodeParam,
            },
        };
    }

    buildPrintCommand(fields) {
        return {
            print: {
                sequence_id: this.nextMqttSequenceId(),
                ...fields,
            },
        };
    }

    /**
     * Pause/Stop/Resume laut OpenBambuAPI: param leer, eigene sequence_id (nicht ständig „0“).
     *
     * @param command
     */
    buildPrintJobControlMessage(command) {
        return this.buildPrintCommand({
            command,
            param: '',
        });
    }

    /**
     * H2D: Lüfter laufen im Kühl-Luftkanal (modeId 0) – sonst oft „MQTT fehlgeschlagen“.
     *
     * @param modeId
     */
    buildSetAirductMessage(modeId) {
        return this.buildPrintCommand({
            command: 'set_airduct',
            modeId,
            submode: -1,
        });
    }

    ensureH2dCoolingAirductForFans() {
        if (!this.isH2dPrinter()) {
            return;
        }
        // Kühlmodus vor Lüfter – auch bei modeCur 0 senden, falls Firmware sonst set_fan ablehnt
        this.log.debug(`H2D set_airduct cooling mode (0) before fan command`);
        this.publishMQTTmessages(this.buildSetAirductMessage(0));
    }

    /**
     * H2D Cloud: gcode_line schlägt oft fehl → Bambu-Studio-Protokoll set_fan (fan_index 1–3).
     *
     * @param fanIndex
     * @param percent
     */
    buildSetFanMessage(fanIndex, percent) {
        let p = Number(percent);
        if (Number.isNaN(p)) {
            p = 0;
        }
        p = Math.round(p / 10) * 10;
        p = Math.max(0, Math.min(100, p));
        return this.buildPrintCommand({
            command: 'set_fan',
            fan_index: fanIndex,
            speed: p,
        });
    }

    /**
     * M106 P-Nummer → set_fan fan_index (Part=1, AUX=2, Kammer=3).
     *
     * @param fanP
     */
    fanPToSetFanIndex(fanP) {
        const map = { 1: 1, 2: 2, 3: 3, 10: 4 };
        return map[fanP] != null ? map[fanP] : fanP;
    }

    publishFanSpeedCommand(fanP, percent, logLabel, controlStateName) {
        if (controlStateName) {
            this.setControlWriteOverride(controlStateName, Number(percent), 60);
            if (this.serial) {
                this.adapter
                    .setState(`${this.serial}.control.${controlStateName}`, Number(percent), true)
                    .catch(() => {});
            }
        }
        if (this.mode === 'cloud' && this.cloudPrintControlBlocked) {
            this.log.warn(
                `${logLabel}: skipped – the printer rejects print commands over the cloud (see info.cloudPrintControlBlocked).`,
            );
            return;
        }
        this.ensureH2dCoolingAirductForFans();
        if (this.isH2dPrinter()) {
            const fanIndex = this.fanPToSetFanIndex(fanP);
            this.log.info(`${logLabel} → ${percent}% (set_fan index ${fanIndex})`);
            this.publishMQTTmessages(this.buildSetFanMessage(fanIndex, percent));
            return;
        }
        const msg = this.buildPrintGcodeLineMessage(this.buildFanSpeedGcode(fanP, percent));
        this.log.info(`${logLabel} → ${percent}% (M106 P${fanP})`);
        this.publishMQTTmessages(msg);
    }

    /** jsonExplorer legt Lüfter-States an – explizit subscriben, sonst kein onStateChange. */
    async subscribeWritablePrintControls() {
        const serial = this.serial;
        if (!serial) {
            return;
        }
        const names = [
            'lightChamber',
            'lightWorkHead',
            'lightToolHeadLogo',
            'cooling_fan_speed',
            'heatbreak_fan_speed',
            'big_fan1_speed',
            'big_fan2_speed',
            'spd_lvl',
            'bed_target_temper',
            'nozzle_target_temper',
        ];
        // fanSpeedChamber: Legacy-Name älterer Instanzen – gleiche Funktion wie big_fan2_speed
        names.push('fanSpeedChamber');
        for (const name of names) {
            await this.adapter.subscribeStatesAsync(`${serial}.control.${name}`);
        }
    }

    chamberLightLedNodes() {
        return this.usesDualChamberLights() ? ['chamber_light', 'chamber_light2'] : ['chamber_light'];
    }

    buildChamberLedCtrlMessage(ledNode, turnOn) {
        return {
            system: {
                sequence_id: this.nextMqttSequenceId(),
                command: 'ledctrl',
                led_node: ledNode,
                led_mode: turnOn ? 'on' : 'off',
                led_on_time: 500,
                led_off_time: 500,
                loop_times: 0,
                interval_time: 0,
            },
        };
    }

    /**
     * Werklicht (work_light): wie HA heatbed_light – Zeiten 0 (Kammer-LED nutzt 500 ms).
     * Kammer und Werklicht teilen sich sonst dasselbe JSON; nur die Zeiten unterscheiden sich.
     *
     * @param turnOn
     */
    buildWorkHeadLedCtrlMessage(turnOn) {
        const ledNode = this.workHeadLedNode();
        // H2D heatbed_light: gleiche Zeiten wie Kammer-LED (0 ms führt oft zu fail/pulsieren)
        const steadyChamberStyle = this.isH2dPrinter() && ledNode === 'heatbed_light';
        return {
            system: {
                sequence_id: this.nextMqttSequenceId(),
                command: 'ledctrl',
                led_node: ledNode,
                led_mode: turnOn ? 'on' : 'off',
                led_on_time: steadyChamberStyle ? 500 : 0,
                led_off_time: steadyChamberStyle ? 500 : 0,
                loop_times: 0,
                interval_time: 0,
            },
        };
    }

    publishWorkHeadLightCommand(turnOn) {
        const ledNode = this.workHeadLedNode();
        this.setControlWriteOverride('lightWorkHead', turnOn, 30);
        if (this.serial) {
            this.adapter.setState(`${this.serial}.control.lightWorkHead`, turnOn, true).catch(() => {});
        }
        this.log.info(`Work light (${ledNode}) → ${turnOn ? 'on' : 'off'}`);
        this.publishMQTTmessages(this.buildWorkHeadLedCtrlMessage(turnOn));
    }

    /**
     * Ein Schalter: alle Kammer-LED-Kanäle des Modells schalten (wie Bambu-App).
     *
     * @param turnOn
     */
    publishChamberLightCommand(turnOn) {
        for (const node of this.chamberLightLedNodes()) {
            this.publishMQTTmessages(this.buildChamberLedCtrlMessage(node, turnOn));
        }
    }

    /**
     * lights_report → control.* (Schreib-States spiegeln MQTT).
     * H2D Kammer: mindestens eine LED „on“ → lightChamber true.
     * Werklicht: node work_light → lightWorkHead.
     *
     * @param print
     */
    syncLightsReportToControl(print) {
        if (!print || !Array.isArray(print.lights_report)) {
            return;
        }
        if (!print.control) {
            print.control = {};
        }

        const nodes = new Set(this.chamberLightLedNodes());
        const chamberLights = print.lights_report.filter(entry => entry && nodes.has(entry.node));
        if (chamberLights.length) {
            const anyOn = chamberLights.some(entry => entry.mode === 'on' || entry.mode === 'flashing');
            print.control.lightChamber = anyOn;
            for (const entry of chamberLights) {
                entry.mode = entry.mode === 'on' || entry.mode === 'flashing';
            }
        }

        if (this.isControlWriteOverrideActive('lightWorkHead')) {
            print.control.lightWorkHead = !!this.controlWriteOverrides.lightWorkHead.val;
        }
        const workNode = this.workHeadLedNode();
        const workLight = print.lights_report.find(entry => entry && entry.node === workNode);
        if (workLight && !this.isControlWriteOverrideActive('lightWorkHead')) {
            print.control.lightWorkHead = workLight.mode === 'on' || workLight.mode === 'flashing';
            workLight.mode = workLight.mode === 'on' || workLight.mode === 'flashing';
        } else if (this.isH2dPrinter() && !this.isControlWriteOverrideActive('lightWorkHead')) {
            // Fallback X1-Knoten, falls Firmware doch work_light meldet
            const legacy = print.lights_report.find(entry => entry && entry.node === 'work_light');
            if (legacy) {
                print.control.lightWorkHead = legacy.mode === 'on' || legacy.mode === 'flashing';
                legacy.mode = legacy.mode === 'on' || legacy.mode === 'flashing';
            }
        }
    }

    publishMQTTmessages(msg) {
        if (this.shouldSkipCloudPrintCommand(msg)) {
            const cmd = msg.print.command;
            this.log.warn(
                `MQTT print.${cmd} skipped – print commands over the cloud are blocked (info.cloudPrintControlBlocked).`,
            );
            return;
        }
        msg = this.applyMqttUserId(msg);
        const brief =
            msg.system?.command ||
            (msg.print && `${msg.print.command}${msg.print.param ? '' : ''}`) ||
            msg.pushing?.command ||
            'mqtt';
        // pushall läuft am H2D alle requestInterval-Sekunden – nur debug, sonst Log-Flut
        if (brief === 'pushall') {
            this.log.debug(`MQTT → ${brief}`);
        } else {
            this.log.info(`MQTT → ${brief}`);
        }
        if (this.debugEnabled()) {
            this.log.debug(`Publish message ${JSON.stringify(msg)}`);
        }

        const topic = `device/${canonicalizeSerial(this.serial)}/request`;
        const cmd = msg.print && msg.print.command;
        const qos = cmd === 'pause' || cmd === 'resume' || cmd === 'stop' ? 1 : 0;
        // client is null/disconnected while the printer is off or the connection was lost.
        // Publishing then throws "Cannot read properties of null" and terminates the instance.
        if (!this.client || !this.client.connected) {
            this.log.debug(`MQTT → ${brief} skipped: not connected`);
            return;
        }
        // remember own LED commands: the printer reports ledctrl results of ALL clients
        // (Bambu Studio, Handy, printer display); only answers to our commands are warnings
        if (msg.system && msg.system.command === 'ledctrl' && msg.system.led_node) {
            if (!this.ledCommandSentAt) {
                this.ledCommandSentAt = {};
            }
            this.ledCommandSentAt[msg.system.led_node] = Date.now();
        }
        if (msg.print && msg.print.command) {
            if (!this.printCommandSentAt) {
                this.printCommandSentAt = {};
            }
            this.printCommandSentAt[msg.print.command] = Date.now();
        }
        this.client.publish(topic, JSON.stringify(msg), { qos, retain: false }, error => {
            if (error) {
                this.log.warn(`MQTT publish failed: ${error.message || error}`);
            }
        });
    }

    requestData() {
        // Cloud: echte Bambu-user_id; LAN: Platzhalter reicht oft, Cloud eher nicht
        // Prepare MQTT message
        const msg = {
            pushing: {
                sequence_id: this.nextMqttSequenceId(),
                command: 'pushall',
            },
        };

        // Try to request data
        this.publishMQTTmessages(msg);

        // Poll in the set interval the models that only send changes (A1, P1, P2S, H2D, X2D) and
        // unknown models, without polling their values become stale (#299). See lib/models.js.
        if (this.timeouts.dataPolling) {
            this.adapter.clearTimeout(this.timeouts.dataPolling);
            this.timeouts.dataPolling = null;
        }
        if (!models.needsPolling(this.model)) {
            return;
        }
        const intervalSec = Number(this.config.requestInterval) > 0 ? Number(this.config.requestInterval) : 60;
        this.timeouts.dataPolling = this.adapter.setTimeout(() => this.requestData(), intervalSec * 1000);
    }

    requestVersion() {
        this.publishMQTTmessages({ info: { sequence_id: '0', command: 'get_version' } });
    }

    createControlStates() {
        const controlStates = {
            homing: {
                name: 'Homing print head',
                type: 'boolean',
                role: 'button',
                read: false,
                write: true,
            },
            _customGcode: {
                name: 'Custom G-Code',
                type: 'string',
                role: 'state',
                read: true,
                write: true,
                def: '',
            },
            lightToolHeadLogo: {
                name: 'Tool head Logo',
                type: 'boolean',
                role: 'state',
                read: true,
                write: true,
                def: false,
            },
            pause: {
                name: 'Pause printing',
                type: 'boolean',
                role: 'button.pause',
                read: false,
                write: true,
            },
            stop: {
                name: 'Stop Printing',
                type: 'boolean',
                role: 'button.stop',
                read: false,
                write: true,
            },
            resume: {
                name: 'Resume Printing',
                type: 'boolean',
                role: 'button.resume',
                read: false,
                write: true,
            },
            updateHMSErrorCodeTranslation: {
                name: 'Update HMS error code translations',
                type: 'boolean',
                role: 'button',
                read: false,
                write: true,
            },
        };

        const hmstates = {
            hmsErrorCode: {
                role: 'indicator.maintenance',
                name: 'Health Management System (HMS)',
                type: 'string',
                read: true,
                write: false,
                def: '',
            },
            hmsErrorCount: {
                role: 'indicator.maintenance',
                name: 'HMS Alarm count',
                type: 'number',
                read: true,
                write: false,
                def: 0,
            },
            hmsErrors: {
                role: 'indicator.alarm',
                name: 'HMS Alarm ',
                type: 'boolean',
                read: true,
                write: false,
                def: false,
            },
        };

        this.adapter.extendObject(`${this.serial}.control`, {
            type: 'channel',
            common: {
                name: `Control device`,
            },
        });

        for (const state in controlStates) {
            this.adapter.extendObject(`${this.serial}.control.${state}`, {
                type: 'state',
                common: controlStates[state],
            });

            this.adapter.subscribeStates(`${this.serial}.control.${state}`);
        }

        this.adapter.extendObject(`${this.serial}.hms`, {
            type: 'channel',
            common: {
                name: 'Printer error messages (HMS)',
            },
        });

        for (const state in hmstates) {
            this.adapter.extendObject(`${this.serial}.hms.${state}`, {
                type: 'state',
                common: hmstates[state],
            });
        }

        this.subscribeWritablePrintControls().catch(err => {
            this.log.warn(`Subscribe fan/speed states: ${err.message || err}`);
        });
    }

    /**
     * Check if a job is running, so dangerous G-code must be blocked and finishTime is valid.
     * gcode_state is used when known (sent by all models), otherwise stg_cur. Both are only
     * updated by reports that contain them, delta reports keep the last value (#301).
     *
     * @returns {boolean|null} true = job running, false = no job, null = state not known yet
     */
    isPrintingOrActiveState() {
        const gcodeState = typeof this.lastGcodeState === 'string' ? this.lastGcodeState.toUpperCase() : '';
        if (ACTIVE_GCODE_STATES.has(gcodeState)) {
            return true;
        }
        if (INACTIVE_GCODE_STATES.has(gcodeState)) {
            return false;
        }
        const stage = this.currentPrintingState;
        if (stage == null || stage === '' || !Number.isFinite(Number(stage))) {
            return null;
        }
        // -2 offline, -1 idle, 255 idle on P1/P2 series
        return convert.isActiveStage(stage);
    }

    /**
     * Check if a G-code command should be blocked during printing.
     * Every line is checked, so a blocked command in the second line is found too (#311).
     *
     * @param {string|number} gcodeParam - The G-code command parameter
     * @returns {boolean} True if command should be blocked
     */
    shouldBlockGcodeCommand(gcodeParam) {
        if (!this.isPrintingOrActiveState()) {
            return false; // Allow all commands when not actively working
        }
        // real line breaks and a typed "\n" (scripts, VIS input fields)
        return String(gcodeParam)
            .split(/\r?\n|\\n/)
            .some(line => isBlockedGcodeLine(line));
    }

    /**
     * Handle a write (ack=false) to one of this printer's control states (#305).
     * Buttons only react to true; nothing is sent without a connection (warning instead);
     * a sent command is confirmed with ack=true.
     *
     * @param {string} controlState - name of the state below <serial>.control
     * @param {ioBroker.State} state - new state value
     */
    async handleControl(controlState, state) {
        if (CONTROL_BUTTONS.has(controlState) && state.val !== true) {
            // resetting a button to false (script, VIS) must not trigger it
            this.log.debug(`control.${controlState} = ${state.val} ignored, buttons only react to true`);
            return;
        }
        if (!this.client || !this.client.connected) {
            this.log.warn(`control.${controlState} not sent: printer is not connected`);
            return;
        }
        const sent = await this.sendControl(controlState, state);
        if (sent) {
            await this.adapter
                .setState(`${this.serial}.control.${controlState}`, { val: sent.val, ack: true })
                .catch(() => {});
        }
    }

    /**
     * Send the command of a control state.
     *
     * @param {string} controlState - name of the state below <serial>.control
     * @param {ioBroker.State} state - new state value
     * @returns {Promise<{ val: any } | null>} value to confirm with ack=true, null if nothing was sent
     */
    async sendControl(controlState, state) {
        let msg;
        switch (controlState) {
            case '_customGcode':
                // Check if this G-code command should be blocked during printing
                if (this.shouldBlockGcodeCommand(state.val)) {
                    this.log.warn(
                        `Blocked dangerous G-code command "${state.val}" during active printing/working state (stg_cur: ${this.currentPrintingState}). Command ignored for safety.`,
                    );
                    return null; // Exit without sending the command
                }

                msg = {
                    print: {
                        command: 'gcode_line',
                        param: `${state.val}`,
                        sequence_id: '0',
                    },
                };
                break;
            case 'lightChamber':
                if (state.val !== true && state.val !== false) {
                    return null;
                }
                this.publishChamberLightCommand(state.val);
                return { val: state.val };
            case 'lightWorkHead':
                if (state.val !== true && state.val !== false) {
                    return null;
                }
                // publishWorkHeadLightCommand confirms the state itself
                this.publishWorkHeadLightCommand(state.val === true);
                return null;
            case 'lightToolHeadLogo':
                if (this.isH2dPrinter()) {
                    // H2D: kein Toolhead-Logo – linke Kammerleiste einzeln (rechts = chamber_light2 / oft schon lightChamber)
                    if (state.val === true || state.val === false) {
                        this.log.info(
                            `H2D: logo state → left chamber LED (chamber_light); right strip = lightChamber or app`,
                        );
                        this.publishMQTTmessages(this.buildChamberLedCtrlMessage('chamber_light', state.val === true));
                        return { val: state.val };
                    }
                    return null;
                }
                if (state.val === true) {
                    msg = this.buildPrintGcodeLineMessage('M960 S5 P1\n');
                } else if (state.val === false) {
                    msg = this.buildPrintGcodeLineMessage('M960 S5 P0\n');
                }
                break;
            case 'pause':
                this.log.info('Button pause → MQTT print.pause');
                msg = this.buildPrintJobControlMessage('pause');
                break;
            case 'stop':
                this.log.info('Button stop → MQTT print.stop');
                msg = this.buildPrintJobControlMessage('stop');
                break;
            case 'resume':
                this.log.info('Button resume → MQTT print.resume');
                msg = this.buildPrintJobControlMessage('resume');
                break;
            case 'fanSpeedChamber':
            case 'big_fan2_speed': {
                if (controlState === 'fanSpeedChamber') {
                    this.log.info(
                        'control.fanSpeedChamber is deprecated – please use control.big_fan2_speed in scripts and visualisations.',
                    );
                }
                const fanLabel =
                    controlState === 'fanSpeedChamber'
                        ? 'Chamber fan (fanSpeedChamber, deprecated)'
                        : 'Chamber fan (big_fan2)';
                return this.sendFanControl(controlState, 3, state.val, fanLabel, 'big_fan2_speed');
            }
            case 'heatbreak_fan_speed':
                if (this.isH2dPrinter()) {
                    this.log.warn('Heatbreak fan of the H2D cannot be controlled by MQTT – command skipped.');
                    return null;
                }
                return this.sendFanControl(controlState, 4, state.val, 'Heatbreak fan', 'heatbreak_fan_speed');
            case 'spd_lvl':
                msg = this.buildPrintCommand({
                    command: 'print_speed',
                    param: String(state.val),
                });
                this.log.info(`Speed profile → level ${state.val} (print_speed)`);
                break;
            case 'bed_target_temper': {
                const temp = Number(state.val);
                if (state.val === '' || typeof state.val === 'boolean' || !Number.isFinite(temp) || temp < 0) {
                    this.log.warn(`control.bed_target_temper: "${state.val}" is no temperature, command not sent`);
                    return null;
                }
                msg = {
                    print: {
                        command: 'gcode_line',
                        param: `M140 S${Math.round(temp)} \n`,
                        sequence_id: '0',
                    },
                };
                break;
            }
            case 'nozzle_target_temper': {
                const temp = Number(state.val);
                if (state.val === '' || typeof state.val === 'boolean' || !Number.isFinite(temp) || temp < 0) {
                    this.log.warn(`control.nozzle_target_temper: "${state.val}" is no temperature, command not sent`);
                    return null;
                }
                msg = {
                    print: {
                        command: 'gcode_line',
                        param: `M104 S${Math.round(temp)} \n`,
                        sequence_id: '0',
                    },
                };
                break;
            }
            case 'big_fan1_speed':
                return this.sendFanControl(controlState, 2, state.val, 'Aux fan (big_fan1)', 'big_fan1_speed');
            case 'cooling_fan_speed':
                return this.sendFanControl(controlState, 1, state.val, 'Part cooling fan', 'cooling_fan_speed');
            case 'homing':
                // Block homing (G28) command during active printing/working state
                if (this.isPrintingOrActiveState()) {
                    this.log.warn(
                        `Blocked homing command (G28) during active printing/working state (stg_cur: ${this.currentPrintingState}). Command ignored for safety.`,
                    );
                    return null; // Exit without sending the command
                }

                msg = {
                    print: {
                        command: 'gcode_line',
                        param: 'G28 \n',
                        reason: 'SUCCESS',
                        result: 'SUCCESS',
                        sequence_id: '20086',
                    },
                };
                break;
        }

        if (!msg) {
            return null;
        }
        if (msg.print && msg.print.command === 'gcode_line') {
            this.log.debug(`MQTT gcode_line: ${JSON.stringify(msg.print.param).substring(0, 120)}`);
        }
        this.publishMQTTmessages(msg);
        return { val: state.val };
    }

    /**
     * Check a fan value (0–100 %, rounded to 10 % steps) and send it (#304).
     *
     * @param {string} controlState - written control state
     * @param {number} fanP - M106 fan number (1 part cooling, 2 aux, 3 chamber, 4 heatbreak)
     * @param {any} value - written value
     * @param {string} logLabel - fan name for the log
     * @param {string} controlStateName - control state that mirrors this fan
     * @returns {null} publishFanSpeedCommand confirms the state itself
     */
    sendFanControl(controlState, fanP, value, logLabel, controlStateName) {
        const percent = convert.fanPercent(value);
        if (percent === null) {
            this.log.warn(`control.${controlState}: "${value}" is no fan speed (0–100 %), command not sent`);
            return null;
        }
        if (percent !== Number(value)) {
            this.log.info(`control.${controlState}: ${value} % set as ${percent} % (fans run in 10 % steps)`);
        }
        this.publishFanSpeedCommand(fanP, percent, logLabel, controlStateName);
        return null;
    }
}

module.exports = { Printer, mergeReport, activeTrayFromTrayNow };
