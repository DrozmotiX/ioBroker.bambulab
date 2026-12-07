'use strict';

/*
 * Created with @iobroker/create-adapter v2.4.0
 */

// The adapter-core module gives you access to the core ioBroker functions
// you need to create an adapter
const fs = require('fs').promises;
const path = require('path');

const utils = require('@iobroker/adapter-core');

const mqtt = require('mqtt'); // MQTT request library
const { default: axios } = require('axios'); // Http request library

const jsonExplorer = require('iobroker-jsonexplorer'); // Use jsonExplorer library
const convert = require('./lib/converter'); // Load converter functions
const stateAttr = require(`${__dirname}/lib/state_attr.js`); // Load attribute library
const { canonicalizeSerial, decodeH2NozzleTemperatures, decodeH2ChamberTemperatures } = require('./lib/h2');
const bambuCloud = require('./lib/bambu-cloud'); // LAN vs. Cloud MQTT (Fork)
const mqttPrintCoerce = require('./lib/mqtt_print_coerce');
const amsTrayNormalize = require('./lib/ams_tray_normalize');
const { isEncryptedNativeValue } = require('./lib/encrypted_native');

let client; // Memory to store client connection information
const clientConnection = {
    connected: false,
    connectError: false,
    initiated: false,
    reconnectMessageShown: false, // Track if we've shown the reconnection message
    /** Cloud: kein erneuter Login/Mail bis Nutzer Code oder Token in der Config hat */
    cloudAuthHold: false,
};

/**
 * Keys whose value always replaces the buffered value instead of being merged.
 * hms is sent as a complete list – merging old and new entries would keep resolved errors.
 */
const REPLACE_ON_MERGE = new Set(['hms']);

/**
 * Deep-merge a newer MQTT report into a buffered one (in place).
 * Objects and arrays are merged key by key (arrays by index), so partial delta reports
 * (P1/A1/H2 send only changed fields) are not lost while the message buffer is active.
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
            mergeReport(t, s);
        } else {
            target[key] = s;
        }
    }
    return target;
}

const HMS_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // re-download HMS translations at most once per day
const timeouts = {}; // Object array containing all running timers
const errorCodesHMS = {}; // Object array of translated error codes (system language)
const errorCodesHMSEn = {}; // English texts as fallback for codes Bambu did not translate
let language = 'en'; // System language to handle error code translations, default EN

// Array of G-code commands that should be blocked during printing for safety
const blockedCommandsDuringPrinting = ['G0', 'G1', 'G28', 'G90', 'G91'];
let currentPrintingState = null; // Track current printing state for safety checks
/** Bambu-Konto-ID für Cloud-MQTT (pushall) – aus JWT nach Login */
let cloudUserId = null;
/**
 * Frisch eingeloggt – Zugangsdaten erst nach MQTT-Connect in Config schreiben (Native-Update = Neustart).
 * Enthält auch cloudMqttUsername/cloudUserId, weil die Preference-API nach Neustart oft 401 liefert.
 */
let pendingCloudCredentialSave = null;

class Bambulab extends utils.Adapter {
    /**
     * @param {Partial<utils.AdapterOptions>} [options] - Adapter configuration options
     */
    constructor(options) {
        super({
            ...options,
            name: 'bambulab',
        });
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('unload', this.onUnload.bind(this));
        jsonExplorer.init(this, stateAttr);
        /** Fortlaufende sequence_id – manche Befehle lehnen ständig „0“ ab */
        this.mqttPublishSeq = 0;
        /** H2D Luftkanal-Modus (0=Kühl) – vor M106-Lüftern ggf. set_airduct */
        this.h2dAirductModeCur = null;
        /**
         * Nach Schreibversuch: MQTT-Wert kurz nicht überschreiben (pushall setzt sonst sofort wieder 0).
         * Schlüssel = control-State-Name, Wert = { val, until }.
         */
        this.controlWriteOverrides = {};
        /** Cloud-H2D: print.gcode_line / set_fan liefern „failed“ (Firmware-Sperre) */
        this.cloudPrintControlBlocked = false;
    }

    /**
     * Migrates a serial number that is still stored encrypted (#320).
     *
     * Up to 0.4.x `serial` was listed in `encryptedNative`. 0.5.0 removed it from that list, so
     * js-controller no longer decrypts it and the adapter subscribed to `device/<ciphertext>/report`,
     * which never receives data. The value is decrypted and written back as plain text. Writing the
     * instance object restarts the instance once; after that the serial number is plain text.
     */
    async migrateEncryptedSerial() {
        if (!isEncryptedNativeValue(this.config.serial)) {
            return;
        }
        let plain;
        try {
            plain = String(this.decrypt(String(this.config.serial).trim()) || '').trim();
        } catch (e) {
            plain = '';
            this.log.debug(`[migrateEncryptedSerial] ${e.message || e}`);
        }
        if (!plain || isEncryptedNativeValue(plain)) {
            this.log.error(
                'The serial number is stored encrypted and cannot be decrypted. Please enter the serial number again in the instance settings.',
            );
            return;
        }
        this.config.serial = plain;
        this.log.info('Serial number from version 0.4.x was stored encrypted, migrated to plain text (#320)');
        try {
            await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, { native: { serial: plain } });
        } catch (e) {
            this.log.warn(`Could not save the migrated serial number: ${e.message || e}`);
        }
    }

    /**
     * Is called when databases are connected and adapter received configuration.
     */
    async onReady() {
        // Initialize your adapter here

        // Get system language, use EN as fallback in case of errors
        const sys_conf = await this.getForeignObjectAsync('system.config');
        if (sys_conf && sys_conf.common.language) {
            language = sys_conf.common.language;
        }

        // 0.4.x stored the serial number encrypted; since 0.5.0 it is plain text (#320)
        await this.migrateEncryptedSerial();

        // Reset the connection indicator during startup
        await this.setState('info.connection', false, true);
        await this.setObjectNotExistsAsync('info.cloudPrintControlBlocked', {
            type: 'state',
            common: {
                name: 'Cloud: Drucker lehnt print-Befehle ab (Lüfter/G-Code)',
                type: 'boolean',
                role: 'indicator.warning',
                read: true,
                write: false,
                def: false,
            },
            native: {},
        });
        await this.setObjectNotExistsAsync('info.mqttPrintFun', {
            type: 'state',
            common: {
                name: 'MQTT print.fun (Hex, Firmware-Flags)',
                type: 'string',
                role: 'text',
                read: true,
                write: false,
                def: '',
            },
            native: {},
        });

        // Download / Update HMS error Codes
        await this.loadHMSErrorCodeTranslations();

        if ((this.config.connectionMode || 'lan') === 'cloud' && !(this.config.serial || '').trim()) {
            this.log.error(
                'Cloud: Seriennummer (serial) fehlt in der Instanz-Config – bitte im Admin eintragen und speichern, sonst kein MQTT und kein Token-Speichern.',
            );
        }

        if ((this.config.connectionMode || 'lan') === 'cloud') {
            await this.setObjectNotExistsAsync('control.cloudRequestEmailCode', {
                type: 'state',
                common: {
                    name: 'Cloud: E-Mail-Code erneut anfordern',
                    type: 'boolean',
                    role: 'button',
                    read: false,
                    write: true,
                },
                native: {},
            });
            await this.subscribeStatesAsync('control.cloudRequestEmailCode');
        }

        // Cloud-JWT aus Datei (Native-Verschlüsselung kann das MQTT-Passwort nach Neustart ungültig machen)
        await this.loadCloudCredentialsFromFile();
        if ((this.config.cloudUserId || '').trim()) {
            cloudUserId = String(this.config.cloudUserId).trim();
        }
        this.warnCloudTokenExpiry();

        // Handle MQTT messages (async: Cloud braucht vorher Login)
        this.mqttMessageHandle().catch(err => {
            if (err && (err.code === 'verifyCodeSent' || err.code === 'verifyCodePending')) {
                this.log.warn(err.message || err);
            } else {
                this.log.error(`MQTT setup failed: ${err.message || err}`);
            }
            clientConnection.initiated = false;
            clientConnection.connectError = true;
        });

        // Watchdog: rebuild the connection if it is lost and no reconnect succeeds
        timeouts['watchdog'] = this.setInterval(() => this.connectionWatchdog(), 60000);
    }

    /**
     * Rebuilds the MQTT connection when the printer has been disconnected for more than 3 minutes.
     * Covers cases where the regular reconnect is not scheduled (e.g. connection closed without
     * an 'error' event) or a stale connection attempt blocks it.
     */
    connectionWatchdog() {
        if (clientConnection.connected) {
            this.disconnectedSince = null;
            return;
        }
        if (clientConnection.cloudAuthHold) {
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
        clientConnection.initiated = false;
        this.mqttMessageHandle().catch(err => {
            this.log.debug(`Watchdog reconnect failed: ${err.message || err}`);
            clientConnection.initiated = false;
        });
    }

    /**
     * Baut MQTT-URL und Optionen – LAN (Drucker) oder Cloud (Bambu-Konto).
     */
    async resolveMqttConnect() {
        const logFn = (level, msg) => this.log[level](msg);
        let cloudEmailCodeRequestedAt = 0;
        try {
            const st = await this.getStateAsync('info.cloudEmailCodeRequestedAt');
            if (st && st.val != null && st.val !== '') {
                cloudEmailCodeRequestedAt = Number(st.val);
            }
        } catch {
            // State evtl. noch nicht angelegt
        }
        const connectConfig = {
            ...this.config,
            cloudEmailCodeRequestedAt,
            forceCloudEmailCodeRequest: !!this._forceCloudEmailCodeRequest,
        };
        this._forceCloudEmailCodeRequest = false;
        return bambuCloud.buildMqttConnect(connectConfig, logFn);
    }

    /** Merkt Zeitpunkt der letzten Code-Mail (State, kein Native-Update → kein Instanz-Neustart). */
    async markCloudEmailRequested() {
        await this.setState('info.cloudEmailCodeRequestedAt', Date.now(), true);
    }

    async clearCloudEmailRequestMarker() {
        await this.setState('info.cloudEmailCodeRequestedAt', 0, true);
    }

    /**
     * Handle MQTT connection & message
     */
    async mqttMessageHandle() {
        try {
            const modeEarly = this.config.connectionMode || 'lan';
            const hasCloudToken = !!(this.config.cloudAccessToken || '').trim();
            const hasCloudCode = !!(this.config.cloudVerifyCode || '').trim();
            if (modeEarly === 'cloud') {
                if (hasCloudToken || hasCloudCode) {
                    clientConnection.cloudAuthHold = false;
                } else if (clientConnection.cloudAuthHold) {
                    this.log.debug(
                        'Cloud: Warte auf E-Mail-Code oder Access Token in der Config – keine neue Mail, kein Retry.',
                    );
                    return;
                }
            }

            // Prevent multiple concurrent connection attempts
            if (clientConnection.initiated) {
                this.log.debug(`MQTT connection already in progress, skipping`);
                return;
            }

            // Only log connection attempt if we haven't shown the reconnect message yet
            if (!clientConnection.reconnectMessageShown) {
                if (clientConnection.connectError) {
                    this.log.info(
                        `Attempting to reconnect to printer - will retry automatically every 30 seconds until connection is restored`,
                    );
                    clientConnection.reconnectMessageShown = true;
                } else {
                    this.log.info(`Try to connect to printer`);
                }
            } else {
                this.log.debug(`Retrying connection to printer`);
            }

            clientConnection.initiated = true;

            // Properly close existing client if present
            if (client) {
                client.removeAllListeners();
                client.on('error', () => {}); // late socket errors of the old client must not crash
                client.end(true); // force: destroy the socket, the printer only accepts few MQTT connections
                client = null;
            }

            const connect = await this.resolveMqttConnect();
            const mode = this.config.connectionMode || 'lan';

            // Cloud: user_id merken; Token erst NACH „Printer connected“ speichern (Native-Update = Instanz-Neustart)
            if (mode === 'cloud') {
                if (connect.accessToken) {
                    const stored = (this.config.cloudAccessToken || '').trim();
                    const usedVerifyCode = !!(this.config.cloudVerifyCode || '').trim();
                    const mqttUser = connect.mqttUsername || connect.options?.username || '';
                    const uid = connect.cloudUserId || '';
                    const needsSave =
                        usedVerifyCode ||
                        connect.accessToken !== stored ||
                        (mqttUser && mqttUser !== (this.config.cloudMqttUsername || '').trim()) ||
                        (uid && uid !== String(this.config.cloudUserId || '').trim());
                    if (needsSave) {
                        pendingCloudCredentialSave = {
                            accessToken: connect.accessToken,
                            cloudMqttUsername: mqttUser,
                            cloudUserId: uid,
                        };
                    }
                }
                if (connect.cloudUserId) {
                    cloudUserId = connect.cloudUserId;
                    this.log.debug(`Cloud user_id für pushall: ${cloudUserId}`);
                }
            }

            this.log.info(`MQTT ${mode === 'cloud' ? 'Cloud' : 'LAN'} → ${connect.url.replace(/\/\/.*@/, '//')}`);

            // Connect to printer (LAN) or Bambu cloud broker
            client = mqtt.connect(connect.url, connect.options);

            // Establish connection to printer by MQTT
            client.on('connect', () => {
                if (!clientConnection.connected) {
                    this.log.info(`Printer connected successfully`);
                }
                if (mode !== 'cloud') {
                    this.cloudPrintControlBlocked = false;
                    this.setState('info.cloudPrintControlBlocked', false, true).catch(() => {});
                    this.applyCloudPrintBlockedUi().catch(() => {});
                }
                this.setState('info.connection', true, true);
                clientConnection.connected = true;
                clientConnection.connectError = false;
                clientConnection.initiated = false; // Reset initiated flag on successful connection
                clientConnection.reconnectMessageShown = false; // Reset for future disconnections
                clientConnection.cloudAuthHold = false;

                // Cloud-Zugang persistent speichern (löst danach einen Neustart aus – MQTT war vorher schon OK)
                if (pendingCloudCredentialSave) {
                    const payload = pendingCloudCredentialSave;
                    pendingCloudCredentialSave = null;
                    this.saveCloudCredentials(payload).catch(err => {
                        const hint =
                            err && err.code === 'ENOENT'
                                ? 'Instanz-Datenordner fehlt (behoben ab cloud.21 mit mkdir) – bitte Adapter aktualisieren und einmal neu anmelden.'
                                : 'Serial in Admin prüfen; ggf. E-Mail-Code erneut.';
                        this.log.error(
                            `Cloud: Zugangsdaten nach Connect nicht speicherbar: ${err.message || err} – ${hint}`,
                        );
                    });
                }

                this.createControlStates();

                if (mode === 'cloud') {
                    this.getState('info.cloudPrintControlBlocked', (err, st) => {
                        if (!err && st && st.val) {
                            this.cloudPrintControlBlocked = true;
                            this.applyCloudPrintBlockedUi().catch(() => {});
                        }
                    });
                }

                // Subscribe on a printer topic after connection
                const mqttSerial = canonicalizeSerial(this.config.serial);
                client.subscribe([`device/${mqttSerial}/report`], () => {
                    this.log.debug(`Subscribed to printer data topic by serial | ${mqttSerial}`);
                    this.requestVersion();
                    this.requestData();
                });
            });

            // Receive MQTT messages
            client.on('message', async (topic, message) => {
                // Parse string to an JSON object
                const parsedMessage = JSON.parse(message.toString());
                message = parsedMessage;
                const printerInfo = parsedMessage.info;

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
                    await jsonExplorer.traverseJson(printerInfo, `${this.config.serial}.firmware`, false, false, 0);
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
                clientConnection.connected = true;
                clientConnection.connectError = false;
            });

            client.on('end', () => {
                if (clientConnection.connected && !this.unloading) {
                    this.log.warn(
                        `Printer connection lost - this could be due to printer being powered off or network issues`,
                    );
                }
                this.setState('info.connection', false, true);
                clientConnection.connected = false;
                clientConnection.connectError = true;
                clientConnection.initiated = false;
            });

            client.on('error', error => {
                if (!clientConnection.connectError && !this.unloading) {
                    // switched off printers are normal (e.g. power plug automation) – warning, not error
                    this.log.warn(`Connection issue occurred: ${error} - printer may be powered off or unreachable`);
                }
                // Close MQTT connection (force: socket is dead after keepalive timeout)
                if (client) {
                    client.end(true);
                }
                // "Connection issue occurred" above already says it – no second warning for the same event
                this.setState('info.connection', false, true);

                // Try to reconnect by creating a new client instead of using reconnect()
                if (timeouts[this.config.serial]) {
                    this.clearTimeout(timeouts[this.config.serial]);
                    timeouts[this.config.serial] = null;
                }
                timeouts[this.config.serial] = this.setTimeout(() => {
                    if (clientConnection.cloudAuthHold) {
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
                        clientConnection.initiated = false;
                    });
                }, 30000);
                clientConnection.connected = false;
                clientConnection.connectError = true;
                clientConnection.initiated = false;
            });
        } catch (e) {
            if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'verifyCodeSent') {
                // Kein Fehler: Bambu hat Code per Mail geschickt, Nutzer muss ihn eintragen
                this.log.warn(e.message || e);
                await this.markCloudEmailRequested();
                clientConnection.cloudAuthHold = true;
            } else if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'verifyCodePending') {
                this.log.warn(e.message || e);
                clientConnection.cloudAuthHold = true;
            } else if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'codeIncorrect') {
                this.log.error(e.message || e);
                clientConnection.cloudAuthHold = true;
            } else if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'codeExpired') {
                this.log.warn(`${e.message} Alten Code aus der Config entfernen und neue Mail anfordern…`);
                await this.recoverFromExpiredEmailCode();
            } else if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'emailCodeFailed') {
                this.log.error(e.message || e);
                clientConnection.cloudAuthHold = true;
            } else if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'tokenInvalid') {
                this.log.error(e.message || e);
                this.config.cloudAccessToken = '';
                await this.clearCloudCredentialsFile();
                clientConnection.cloudAuthHold = true;
                this.log.warn(
                    'Im Admin „Cloud access token“ leeren und speichern (kein Auto-Neustart). Dann Instanz starten – eine E-Mail mit Code.',
                );
            } else if (e instanceof bambuCloud.BambuCloudAuthError && e.code === 'preferenceFailed') {
                this.log.error(e.message || e);
                clientConnection.cloudAuthHold = true;
                const freshToken = (e.cloudAccessTokenFromLogin || '').trim();
                if (freshToken) {
                    try {
                        await this.writeCloudCredentialsFile({
                            accessToken: freshToken,
                            cloudMqttUsername: (this.config.cloudMqttUsername || '').trim(),
                            cloudUserId: (this.config.cloudUserId || '').trim(),
                        });
                        this.log.warn(
                            'Login-Token in cloud-credentials.json gesichert. „Cloud MQTT username“ (u_…) aus MQTTX eintragen, speichern, Instanz neu starten.',
                        );
                    } catch (writeErr) {
                        this.log.warn(
                            `Cloud: Token nicht speicherbar (${writeErr.message || writeErr}) – Token im Admin unter „Cloud access token“ eintragen.`,
                        );
                    }
                }
            } else {
                this.log.error(`[MQTT Message handler] ${e} | ${e.stack}`);
            }
            clientConnection.initiated = false;
        }
    }

    /**
     * Native-Felder der eigenen Instanz patchen (system.adapter.bambulab.0).
     *
     * WICHTIG: getForeignObjectAsync().native enthält oft KEINE protected/encrypted Felder
     * (serial, cloudAccessToken, …). Nur this.config als Basis nutzen – sonst gehen sie verloren
     * → NO_ADAPTER_CONFIG_FOUND.
     *
     * @param patch
     */
    async mergeCloudNativePatch(patch) {
        const id = `system.adapter.${this.namespace}`;
        if (!(this.config.serial || '').trim()) {
            throw new Error(
                'Seriennummer fehlt in der laufenden Config – Native wird nicht überschrieben. Bitte im Admin unter „Serial“ eintragen.',
            );
        }
        const native = { ...this.config, ...patch };
        await this.extendForeignObjectAsync(id, { native });
        Object.assign(this.config, patch);
    }

    /** Dateiname in iobroker-data/<instanz>/ – überlebt `iobroker url` (nicht node_modules). */
    cloudCredentialsFileName() {
        return 'cloud-credentials.json';
    }

    /** Persistenter Pfad: /opt/iobroker/iobroker-data/bambulab.0/cloud-credentials.json */
    cloudCredentialsFilePath() {
        return path.join(utils.getAbsoluteInstanceDataDir(this), this.cloudCredentialsFileName());
    }

    /** Alte Fork-Version: Token lag im Adapter-Ordner und ging bei jedem Update verloren. */
    legacyCloudCredentialsFilePath() {
        return path.join(this.adapterDir, this.cloudCredentialsFileName());
    }

    parseCloudCredentialsJson(raw) {
        const cred = JSON.parse(raw);
        const token = (cred.accessToken || '').trim();
        if (!token) {
            return null;
        }
        return {
            accessToken: token,
            cloudMqttUsername: cred.cloudMqttUsername ? String(cred.cloudMqttUsername).trim() : '',
            cloudUserId: cred.cloudUserId != null ? String(cred.cloudUserId).trim() : '',
        };
    }

    applyCloudCredentialsToConfig(cred) {
        this.config.cloudAccessToken = cred.accessToken;
        if (cred.cloudMqttUsername) {
            this.config.cloudMqttUsername = cred.cloudMqttUsername;
        }
        if (cred.cloudUserId) {
            this.config.cloudUserId = cred.cloudUserId;
        }
        this.log.debug(`Cloud: Zugangsdaten aus Datei (Token-Länge ${cred.accessToken.length}).`);
    }

    /**
     * JWT + MQTT-User aus Instanz-Datei laden (hat Vorrang vor Native cloudAccessToken).
     */
    async loadCloudCredentialsFromFile() {
        if ((this.config.connectionMode || 'lan') !== 'cloud') {
            return;
        }
        try {
            const raw = await fs.readFile(this.cloudCredentialsFilePath(), 'utf8');
            const cred = this.parseCloudCredentialsJson(raw);
            if (cred) {
                this.applyCloudCredentialsToConfig(cred);
            }
            return;
        } catch (err) {
            if (err && err.code !== 'ENOENT') {
                this.log.warn(`Cloud: Instanz-Zugangsdaten nicht lesbar: ${err.message || err}`);
            }
        }

        // Migration: einmalig aus altem Pfad unter node_modules/iobroker.bambulab/
        try {
            const raw = await fs.readFile(this.legacyCloudCredentialsFilePath(), 'utf8');
            const cred = this.parseCloudCredentialsJson(raw);
            if (!cred) {
                return;
            }
            await this.writeCloudCredentialsFile(cred);
            this.applyCloudCredentialsToConfig(cred);
            this.log.info(
                'Cloud: Token aus altem Adapter-Ordner nach iobroker-data verschoben – künftig kein E-Mail-Code mehr nach `iobroker url`.',
            );
            try {
                await fs.unlink(this.legacyCloudCredentialsFilePath());
            } catch {
                // ignore
            }
        } catch (err) {
            if (err && err.code !== 'ENOENT') {
                this.log.debug(`Cloud: Keine Legacy-Zugangsdaten: ${err.message || err}`);
            }
        }
    }

    async writeCloudCredentialsFile({ accessToken, cloudMqttUsername, cloudUserId }) {
        const payload = {
            accessToken: (accessToken || '').trim(),
            cloudMqttUsername: (cloudMqttUsername || '').trim(),
            cloudUserId: cloudUserId != null ? String(cloudUserId).trim() : '',
            savedAt: Date.now(),
        };
        const filePath = this.cloudCredentialsFilePath();
        // Docker/Neuinstallation: iobroker-data/bambulab.0/ existiert oft noch nicht
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, JSON.stringify(payload), {
            encoding: 'utf8',
            mode: 0o600,
        });
    }

    async clearCloudCredentialsFile() {
        try {
            await fs.unlink(this.cloudCredentialsFilePath());
        } catch (err) {
            if (err && err.code !== 'ENOENT') {
                this.log.warn(`Cloud: Instanz-Zugangsdaten nicht löschbar: ${err.message || err}`);
            }
        }
        try {
            await fs.unlink(this.legacyCloudCredentialsFilePath());
        } catch {
            // ignore
        }
    }

    /**
     * Nach erfolgreichem Cloud-MQTT: Token in Datei, MQTT-User in Native, E-Mail-Code löschen.
     * JWT nicht in encryptedNative speichern – ioBroker kann es verfälschen → MQTT „Not authorized“.
     *
     * @param root0
     * @param root0.accessToken
     * @param root0.cloudMqttUsername
     * @param root0.cloudUserId
     */
    async saveCloudCredentials({ accessToken, cloudMqttUsername, cloudUserId }) {
        const token = (accessToken || '').trim();
        if (!token) {
            return;
        }
        const mqttUser = (cloudMqttUsername || '').trim();
        const uid = cloudUserId != null ? String(cloudUserId).trim() : '';

        await this.writeCloudCredentialsFile({
            accessToken: token,
            cloudMqttUsername: mqttUser,
            cloudUserId: uid,
        });

        const patch = {
            cloudVerifyCode: '',
            cloudAccessToken: '',
        };
        if (mqttUser && /^u_\d+$/.test(mqttUser)) {
            patch.cloudMqttUsername = mqttUser;
        }
        if (uid && /^\d+$/.test(uid)) {
            patch.cloudUserId = uid;
        }

        await this.mergeCloudNativePatch(patch);
        this.config.cloudAccessToken = token;
        await this.clearCloudEmailRequestMarker();
        clientConnection.cloudAuthHold = false;
        this.log.info(
            `Cloud: Token in ${this.cloudCredentialsFilePath()} gespeichert, MQTT-User in Config – künftig kein E-Mail-Code bei Neustart/url (bis JWT abläuft).`,
        );
    }

    /** Abgelaufenen oder falschen Einmal-Code aus der Instanz-Config entfernen */
    async clearCloudVerifyCode() {
        if (!(this.config.cloudVerifyCode || '').trim()) {
            return;
        }
        await this.mergeCloudNativePatch({ cloudVerifyCode: '' });
    }

    /**
     * Bambu lehnt abgelaufene Codes ab, solange sie noch in cloudVerifyCode stehen wird keine neue Mail angefordert.
     * Code löschen, Cooldown zurücksetzen, direkt neue Mail auslösen (ohne manuelles Admin-Leeren).
     */
    async recoverFromExpiredEmailCode() {
        await this.forceCloudEmailCodeRequest();
    }

    /** Cooldown umgehen, alten Code verwerfen, Bambu sendemail/code direkt aufrufen. */
    async forceCloudEmailCodeRequest() {
        if ((this.config.connectionMode || 'lan') !== 'cloud') {
            return;
        }
        const email = (this.config.cloudEmail || '').trim();
        if (!email) {
            this.log.error('Cloud: Bambu-E-Mail (cloudEmail) fehlt – keine Code-Mail möglich.');
            return;
        }
        this.config.cloudVerifyCode = '';
        clientConnection.cloudAuthHold = false;
        clientConnection.initiated = false;
        await this.clearCloudEmailRequestMarker();
        try {
            await this.clearCloudVerifyCode();
        } catch (err) {
            this.log.warn(
                `Cloud: Alten Code nicht in Native speicherbar (${err.message || err}) – Feld im Admin leeren, speichern.`,
            );
        }
        this._forceCloudEmailCodeRequest = true;
        try {
            await this.mqttMessageHandle();
        } catch (retryErr) {
            if (
                retryErr instanceof bambuCloud.BambuCloudAuthError &&
                (retryErr.code === 'verifyCodeSent' || retryErr.code === 'verifyCodePending')
            ) {
                this.log.warn(retryErr.message || retryErr);
            } else if (!(retryErr instanceof bambuCloud.BambuCloudAuthError)) {
                this.log.error(`Cloud: E-Mail-Anforderung fehlgeschlagen: ${retryErr.message || retryErr}`);
            }
        }
    }

    /**
     * True if the instance logs at debug/silly level. Used to skip expensive
     * JSON.stringify() of full reports, which would otherwise run on every message
     * even though the debug line is discarded.
     *
     * @returns {boolean}
     */
    debugEnabled() {
        return this.log.level === 'debug' || this.log.level === 'silly';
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

        if (!timeouts['messageBuffer'] && !this.pendingReport && !this.reportBusy) {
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
        if (!timeouts['messageBuffer']) {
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
        timeouts['messageBuffer'] = this.setTimeout(() => {
            timeouts['messageBuffer'] = null;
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
        if (this.pendingReport && (this.urgentPending || !timeouts['messageBuffer'])) {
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
                // Store original stg_cur value for printer state checking before conversion
                const originalStgCur = message.print.stg_cur;

                // Update current printing state for safety checks
                currentPrintingState = originalStgCur;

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
                    // Only calculate finish time when printer is actively printing (not idle/offline)
                    // stg_cur values:
                    //   -2 = Offline
                    //   -1 = Idle
                    //    0 = Preparing
                    //    1 = Printing
                    //    2 = Paused
                    //    3 = Completed
                    //    4+ = Other working states (update as needed)
                    if (originalStgCur != null && originalStgCur >= 0) {
                        message.print.finishTime = new Date(
                            new Date().getTime() + message.print.mc_remaining_time * 60000,
                        ).toISOString();
                    } else {
                        // Clear finish time when printer is idle/offline to avoid stale data
                        message.print.finishTime = '';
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

                // Translate HMS Code & write to state
                const hmsError = [];
                if (message.print.hms != null) {
                    message.print.hms.hmsErrors = true;
                    // only the list entries – "hmsErrors" set above is a key of the array too and
                    // produced a phantom code HMS_1000_0010_0000 in every HMS message
                    const hmsIndexes = Object.keys(message.print.hms).filter(k => /^\d+$/.test(k));
                    for (const hms_code of hmsIndexes) {
                        const attr = convert.DecimalHexTwosComplement(message.print.hms[hms_code].attr);
                        const code = convert.DecimalHexTwosComplement(message.print.hms[hms_code].code);

                        let full_code = (attr + code).replace(/(.{4})/g, '$1_');
                        full_code = full_code.substring(0, full_code.length - 1);
                        const urlEN = `https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/${full_code}`;

                        // system language first, then English, then a generic text
                        const hmsKey = full_code.replaceAll('_', '').toUpperCase();
                        const hmsEntry = errorCodesHMS[hmsKey] || errorCodesHMSEn[hmsKey];
                        const errorDesc =
                            hmsEntry && hmsEntry.desc ? hmsEntry.desc : 'No description available';
                        const errorMessageArray = { code: `HMS_${full_code}`, 'url-EN': urlEN, description: errorDesc };
                        if (language.toUpperCase() !== 'EN') {
                            errorMessageArray['url-local'] =
                                `https://wiki.bambulab.com/${language}/x1/troubleshooting/hmscode/${full_code}`;
                        }
                        hmsError.push(errorMessageArray);
                    }
                } else {
                    message.print.hms = {
                        hmsErrorCount: 0,
                        hmsErrors: false,
                    };
                }

                // only write when the list changed (usually "[]" on every report)
                await this.setStateChangedAsync(`${this.config.serial}.hms.hmsErrorCode`, {
                    val: JSON.stringify(hmsError),
                    ack: true,
                });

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
            }

            // Translate home_flag to door state
            if (message.print.home_flag === 14796168) {
                message.print.doorOpen = true;
            } else if (message.print.home_flag === 6407560) {
                message.print.doorOpen = false;
            }

            // Typ-Korrektur vor jsonExplorer (H2D: err_code/tar_id, siehe lib/mqtt_print_coerce.js)
            mqttPrintCoerce.coerceMqttPrintTypes(message.print);

            // H2D sendet viele Felder, die in state_attr.js (noch) fehlen – ohne validateAttribute kein Sentry-/Warn-Spam
            const strictStateAttr = !/^H2D/i.test(this.config.printerModel || '');

            mqttPrintCoerce.coerceMqttPrintTypes(message.print);

            // Explore JSON & create states
            const returnJONexplorer = await jsonExplorer.traverseJson(
                message.print,
                this.config.serial,
                false,
                false,
                0,
                strictStateAttr,
            );
            if (this._amsTraysClearedThisMessage && this._amsTraysClearedThisMessage.length > 0) {
                await amsTrayNormalize.syncClearedTrayStates(
                    this,
                    this.config.serial,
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
        if (clientConnection.connected) {
            clientConnection.initiated = true;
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
                    if (amsTrayNormalize.shouldClearAmsTray(trayObj, trayExistBits, amsUnitId)) {
                        amsTrayNormalize.applyEmptyAmsTrayDefaults(trayObj);
                        cleared.push({ unit, tray });
                        continue;
                    }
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
     * Bambu user_id für pushall / system-Befehle (Cloud: aus Login, LAN: Platzhalter wie bisher).
     */
    mqttCommandUserId() {
        const fromConfig = cloudUserId || String(this.config.cloudUserId || '').trim();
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
        if (!msg || (this.config.connectionMode || 'lan') !== 'cloud') {
            return msg;
        }
        const uid = this.mqttCommandUserId();
        if (uid === '1234567890') {
            this.log.warn(
                'Cloud: user_id fehlt – Steuerbefehle können fehlschlagen. Einmal Cloud-Login (E-Mail-Code) durchführen.',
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
            if (sys.led_node === workNode && this.config.serial) {
                if (resultStr === 'SUCCESS') {
                    const on = sys.led_mode === 'on' || sys.led_mode === 'flashing';
                    this.setState(`${this.config.serial}.control.lightWorkHead`, on, true).catch(() => {});
                } else if (this.isH2dPrinter() && sys.led_node === 'heatbed_light') {
                    this.log.warn(
                        'H2D heatbed_light: Drucker meldet fail – Licht kann trotzdem pulieren; Schalter-State bleibt per Override gesetzt.',
                    );
                }
            }
        }
        const pr = message.print;
        if (pr && pr.result != null && String(pr.result).toUpperCase() !== 'SUCCESS') {
            // Kalibrier-Abfragen (oft während Filamentwechsel) – kein Pause/Lüfter-Befehl vom Adapter
            const caliNoise = pr.command === 'extrusion_cali_get' || pr.command === 'extrusion_cali_sel';
            if (caliNoise) {
                this.log.debug(`print.${pr.command}: ${pr.result} (Firmware/AMS, nicht ioBroker-Button)`);
            } else if (
                (this.config.connectionMode || 'lan') === 'cloud' &&
                (pr.command === 'pause' || pr.command === 'resume' || pr.command === 'stop')
            ) {
                this.log.warn(
                    `print.${pr.command}: ${pr.result} – Job-Steuerung über Cloud am H2D oft blockiert (wie Lüfter); LAN-Modus am Drucker + connectionMode=lan.`,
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
            if (pr.command === 'set_fan' || pr.command === 'gcode_line') {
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
        this.setState('info.mqttPrintFun', funHex, true).catch(() => {});
        const funInt = parseInt(funHex, 16);
        if (Number.isNaN(funInt)) {
            return;
        }
        if ((funInt & 0x20000000) !== 0) {
            this.markCloudPrintControlBlocked();
        }
    }

    markCloudPrintControlBlocked() {
        if (this.cloudPrintControlBlocked) {
            return;
        }
        this.cloudPrintControlBlocked = true;
        this.setState('info.cloudPrintControlBlocked', true, true).catch(() => {});
        // Einmalig info (kein warn): erwarteter Zustand an Cloud-H2D, kein Fehler
        this.log.info(
            'Cloud-H2D: Remote-print-Befehle (Lüfter/G-Code/Pause/…) firmwareseitig gesperrt → info.cloudPrintControlBlocked=true. Volle Steuerung nur per LAN (Drucker-IP + Access Code).',
        );
        this.applyCloudPrintBlockedUi().catch(err => {
            this.log.debug(`Cloud-Sperre UI (write-Flags): ${err.message || err}`);
        });
    }

    /**
     * Cloud + Firmware-Sperre: Schreib-States für Lüfter/Temp/G-Code in der Objekt-UI read-only,
     * damit Visu nicht suggeriert, man könne über Cloud steuern. Pause/Stop/Resume bleiben schreibbar.
     */
    async applyCloudPrintBlockedUi() {
        const serial = (this.config.serial || '').trim();
        if (!serial) {
            return;
        }
        const cloud = (this.config.connectionMode || 'lan') === 'cloud';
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
                const obj = await this.getObjectAsync(id);
                if (!obj || !obj.common) {
                    continue;
                }
                if (obj.common.write === writeAllowed) {
                    continue;
                }
                await this.extendObjectAsync(id, { common: { write: writeAllowed } });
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
        if ((this.config.connectionMode || 'lan') !== 'cloud' || !this.cloudPrintControlBlocked || !msg?.print) {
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

    /** Vor Ablauf des Cloud-JWT warnen (kein Auto-Refresh – Nutzer meldet sich neu an). */
    warnCloudTokenExpiry() {
        if ((this.config.connectionMode || 'lan') !== 'cloud') {
            return;
        }
        const token = (this.config.cloudAccessToken || '').trim();
        if (!token) {
            return;
        }
        const days = bambuCloud.accessTokenDaysUntilExpiry(token);
        if (days === 0) {
            this.log.warn(
                'Cloud Access Token ist abgelaufen (JWT) – Token leeren, speichern, Instanz starten, E-Mail-Code eintragen.',
            );
        } else if (days != null && days <= 14) {
            this.log.warn(`Cloud Access Token läuft in ca. ${days} Tag(en) ab – rechtzeitig neu anmelden.`);
        }
    }

    /**
     * H2D meldet Düsen-Temperaturen teils als Encoder-Rohwert (>500) statt °C.
     *
     * @param raw
     */
    decodeExtruderTempValue(raw) {
        if (raw == null || typeof raw !== 'number') {
            return raw;
        }
        if (raw > 500) {
            return Math.round(raw / 58100);
        }
        return raw;
    }

    normalizeH2dPrintTemperatures(print) {
        if (!/^H2D/i.test(this.config.printerModel || '') || !print) {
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
            print.nozzle_target_temper = this.decodeExtruderTempValue(print.nozzle_target_temper);
        }
    }

    /** H2D: zwei LED-Leisten (chamber_light + chamber_light2), sonst eine. */
    usesDualChamberLights() {
        return /^H2D/i.test(this.config.printerModel || '');
    }

    isH2dPrinter() {
        return /^H2D/i.test(this.config.printerModel || '');
    }

    /**
     * Werklicht-Knoten: H2D/H2-Serie nutzt heatbed_light (HA), X1 nutzt work_light.
     * work_light am H2D zu schicken bewirkt nichts – daher Modell-abhängig wählen.
     */
    workHeadLedNode() {
        return this.isH2dPrinter() ? 'heatbed_light' : 'work_light';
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
        this.log.debug(`H2D set_airduct Kühlmodus (0) vor Lüfter`);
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
            if (this.config.serial) {
                this.setState(`${this.config.serial}.control.${controlStateName}`, Number(percent), true).catch(
                    () => {},
                );
            }
        }
        if ((this.config.connectionMode || 'lan') === 'cloud' && this.cloudPrintControlBlocked) {
            this.log.warn(
                `${logLabel}: übersprungen – Cloud-print-Befehle am H2D blockiert (siehe info.cloudPrintControlBlocked).`,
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

    /**
     * State-Name aus …control.<name> (Serial-Ordner oder Instanz-control).
     *
     * @param checkID
     */
    resolveControlStateName(checkID) {
        const idx = checkID.indexOf('control');
        if (idx === -1 || idx >= checkID.length - 1) {
            return null;
        }
        return checkID[idx + 1];
    }

    /** jsonExplorer legt Lüfter-States an – explizit subscriben, sonst kein onStateChange. */
    async subscribeWritablePrintControls() {
        const serial = (this.config.serial || '').trim();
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
            await this.subscribeStatesAsync(`${serial}.control.${name}`);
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
        if (this.config.serial) {
            this.setState(`${this.config.serial}.control.lightWorkHead`, turnOn, true).catch(() => {});
        }
        this.log.info(`Werklicht (${ledNode}) → ${turnOn ? 'an' : 'aus'}`);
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
                `MQTT print.${cmd} übersprungen – Cloud-print-Befehle blockiert (info.cloudPrintControlBlocked).`,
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

        const topic = `device/${this.config.serial}/request`;
        const cmd = msg.print && msg.print.command;
        const qos = cmd === 'pause' || cmd === 'resume' || cmd === 'stop' ? 1 : 0;
        // client is null/disconnected while the printer is off or the connection was lost.
        // Publishing then throws "Cannot read properties of null" and terminates the instance.
        if (!client || !client.connected) {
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
        client.publish(topic, JSON.stringify(msg), { qos, retain: false }, error => {
            if (error) {
                console.error(error);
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

        // Handle an interval only if not X1-Series
        if (timeouts['dataPolling']) {
            this.clearTimeout(timeouts['dataPolling']);
            timeouts['dataPolling'] = null;
        }
        timeouts['dataPolling'] = this.setTimeout(() => {
            // P1/H2D: Drucker pusht nicht ständig – Status per Intervall anfordern
            const pollModels = ['P1-Series', 'H2D-Series'];
            if (pollModels.includes(this.config.printerModel)) {
                this.requestData();
            }
        }, this.config.requestInterval * 1000);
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

        this.extendObject(`${this.config.serial}.control`, {
            type: 'channel',
            common: {
                name: `Control device`,
            },
        });

        for (const state in controlStates) {
            this.extendObject(`${this.config.serial}.control.${state}`, {
                type: 'state',
                common: controlStates[state],
            });

            this.subscribeStates(`${this.config.serial}.control.${state}`);
        }

        for (const state in hmstates) {
            this.extendObject(`${this.config.serial}.hms.${state}`, {
                type: 'state',
                common: hmstates[state],
            });
        }

        this.subscribeWritablePrintControls().catch(err => {
            this.log.warn(`Subscribe Lüfter/Speed-States: ${err.message || err}`);
        });
    }

    /**
     * Load HMS error code translations for the system language and English.
     *
     * Bambu does not translate every code (newer printers like X2D/H3C often only have English
     * texts). The English list is loaded as fallback so the user gets at least the English text
     * instead of "No description available".
     *
     * The translation JSON (~400 KB per language) is cached once in a shared file in the ioBroker
     * data directory instead of the state info.hmsErrorCodeTranslations. Before, every instance
     * stored its own copy in the states DB, which js-controller keeps in RAM and which was
     * downloaded again on every instance start. The state now holds a short summary only.
     *
     * @param {boolean} [force] - download even if the cache is younger than 24 h (button)
     * @returns {Promise<boolean>} true if translations for the system language are available
     */
    async loadHMSErrorCodeTranslations(force = false) {
        const lang = String(language || 'en').toLowerCase();
        const ok = await this.loadHMSLanguage(lang, errorCodesHMS, force, true);
        if (lang !== 'en') {
            await this.loadHMSLanguage('en', errorCodesHMSEn, force, false);
        }
        return ok;
    }

    /**
     * Load the HMS translations of one language into a lookup table.
     *
     * @param {string} lang - language code as used by the Bambu API (de, en, …)
     * @param {Record<string, {ecode: string, desc: string}>} target - lookup table to fill
     * @param {boolean} force - download even if the cache is younger than 24 h
     * @param {boolean} writeSummary - write the summary to info.hmsErrorCodeTranslations
     * @returns {Promise<boolean>} true if translations are available
     */
    async loadHMSLanguage(lang, target, force, writeSummary) {
        const cacheDir = path.join(utils.getAbsoluteDefaultDataDir(), 'bambulab');
        const cacheFile = path.join(cacheDir, `hms-translations-${lang}.json`);

        const loadTranslationsToMemory = tranJSON => {
            for (const errorType in tranJSON) {
                if (!tranJSON[errorType] || typeof tranJSON[errorType] !== 'object') {
                    continue;
                }
                const list = tranJSON[errorType][lang];
                for (const errorCode in list) {
                    const entry = list[errorCode];
                    if (entry != null && entry.ecode != null && entry.intro) {
                        target[String(entry.ecode).replaceAll('_', '').toUpperCase()] = {
                            ecode: entry.ecode,
                            desc: entry.intro,
                        };
                    }
                }
            }
        };

        const useTranslations = async (tran, source) => {
            loadTranslationsToMemory(tran);
            if (writeSummary) {
                await this.setStateAsync('info.hmsErrorCodeTranslations', {
                    val: JSON.stringify({
                        ver: tran.ver,
                        language: tran.language,
                        codes: Object.keys(target).length,
                        fallbackEN: lang !== 'en',
                        source,
                    }),
                    ack: true,
                });
            }
        };

        // 1. Shared file cache
        let cached = null;
        let cacheAge = Infinity;
        try {
            const stat = await fs.stat(cacheFile);
            cacheAge = Date.now() - stat.mtimeMs;
            cached = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
        } catch {
            cached = null;
        }

        // Migration: older versions stored the complete JSON in the state
        if (!cached && writeSummary) {
            try {
                const current = await this.getStateAsync('info.hmsErrorCodeTranslations');
                if (current && typeof current.val === 'string' && current.val.length > 1000) {
                    const obj = JSON.parse(current.val);
                    if (obj && obj.language && String(obj.language).toLowerCase() === lang) {
                        cached = obj;
                        cacheAge = Infinity; // refresh from server, but keep as fallback
                    }
                }
            } catch {
                // ignore invalid old state content
            }
        }

        if (cached && !force && cacheAge < HMS_CACHE_MAX_AGE_MS) {
            await useTranslations(cached, 'cache');
            this.log.info(`HMS code translations ${lang.toUpperCase()} ${cached.ver} loaded from cache`);
            return true;
        }

        // 2. Download
        try {
            this.log.info(`Try to get current HMS code translations (${lang.toUpperCase()})`);
            const response = await axios.get(`https://e.bambulab.com/query.php?lang=${lang}`, {
                timeout: 10000,
            });
            const onlineTran = response.data;
            if (onlineTran == null || onlineTran.data == null) {
                throw new Error('empty response');
            }
            const tran = onlineTran.data;
            tran.ver = onlineTran.ver;
            tran.language = lang.toUpperCase();

            await fs.mkdir(cacheDir, { recursive: true });
            const tmpFile = `${cacheFile}.${process.pid}.tmp`; // several instances may write at once
            await fs.writeFile(tmpFile, JSON.stringify(tran));
            await fs.rename(tmpFile, cacheFile);

            await useTranslations(tran, 'download');
            this.log.info(`HMS code translations ${lang.toUpperCase()} ${tran.ver} downloaded`);
            return true;
        } catch (e) {
            if (e.code === 'ECONNABORTED' || (e.message && e.message.includes('timeout'))) {
                this.log.warn(
                    `Translation definitions not updated, cannot connect to Bambulab documentation (timeout)`,
                );
            } else if (e.code === 'ENOTFOUND' || e.code === 'ECONNREFUSED') {
                this.log.warn(
                    `Translation definitions not updated, cannot connect to Bambulab documentation (network error)`,
                );
            } else {
                this.log.warn(`Translation definitions not updated, error downloading from Bambulab documentation`);
            }
            this.log.debug(`[loadHMSLanguage ${lang}] ${e.message} | ${e.stack}`);

            if (cached) {
                await useTranslations(cached, 'cache (outdated)');
                this.log.info(`Using cached HMS code translations ${lang.toUpperCase()} ${cached.ver}`);
                return true;
            }
            return false;
        }
    }

    /**
     * Is called when adapter shuts down - callback has to be called under any circumstances!
     *
     * @param {() => void} callback - Callback function to signal shutdown completion
     */
    onUnload(callback) {
        this.unloading = true; // suppress "connection lost" warnings caused by our own shutdown
        try {
            // Close running timers
            if (timeouts[this.config.serial]) {
                this.clearTimeout(timeouts[this.config.serial]);
                timeouts[this.config.serial] = null;
            }
            if (timeouts['dataPolling']) {
                this.clearTimeout(timeouts['dataPolling']);
                timeouts['dataPolling'] = null;
            }

            if (timeouts['messageBuffer']) {
                this.clearTimeout(timeouts['messageBuffer']);
                timeouts['messageBuffer'] = null;
            }
            this.pendingReport = null;
            if (timeouts['watchdog']) {
                this.clearInterval(timeouts['watchdog']);
                timeouts['watchdog'] = null;
            }

            // Close MQTT connection if present
            if (client) {
                client.end();
            }

            callback();
        } catch (e) {
            this.log.error(`[onUnload] ${e} | ${e.stack}`);
            callback();
        }
    }

    /**
     * Is called if a subscribed state changes
     *
     * @param {string} id - State ID that changed
     * @param {ioBroker.State | null | undefined} state - New state value
     */
    /**
     * Check if printer is currently in a state where dangerous G-code commands should be blocked
     *
     * @returns {boolean} True if dangerous G-code should be blocked
     */
    isPrintingOrActiveState() {
        // Block dangerous commands when printer is actively working
        // Based on stg_cur values:
        //   -2 = Offline (safe)
        //   -1 = Idle (safe)
        //    0+ = Active working states (potentially dangerous)
        return currentPrintingState != null && currentPrintingState >= 0;
    }

    /**
     * Check if a G-code command should be blocked during printing
     *
     * @param {string|number} gcodeParam - The G-code command parameter
     * @returns {boolean} True if command should be blocked
     */
    shouldBlockGcodeCommand(gcodeParam) {
        if (!this.isPrintingOrActiveState()) {
            return false; // Allow all commands when not actively working
        }

        // Convert to string and check if any blocked command is present
        const upperParam = String(gcodeParam).toUpperCase().trim();
        return blockedCommandsDuringPrinting.some(
            blockedCmd =>
                upperParam.startsWith(`${blockedCmd} `) ||
                upperParam === blockedCmd ||
                upperParam.startsWith(`${blockedCmd}\n`),
        );
    }

    async onStateChange(id, state) {
        if (state && state.val != null) {
            // Only act on trigger if value is not Acknowledged
            if (!state.ack) {
                console.debug(`${id} | ${state.val}`);
                let msg;
                const checkID = id.split('.');

                //ToDo: Implement ACK based on success message of MQTT in relation to sequence ID.
                // Handle control states

                let stateLocation = 3;
                if (checkID[3] === 'control') {
                    stateLocation = 4;
                }
                const controlState = this.resolveControlStateName(checkID) || checkID[stateLocation];

                switch (controlState) {
                    case 'cloudRequestEmailCode':
                        if (state.val) {
                            await this.forceCloudEmailCodeRequest();
                        }
                        return;
                    case '_customGcode':
                        // Check if this G-code command should be blocked during printing
                        if (this.shouldBlockGcodeCommand(state.val)) {
                            this.log.warn(
                                `Blocked dangerous G-code command "${state.val}" during active printing/working state (stg_cur: ${currentPrintingState}). Command ignored for safety.`,
                            );
                            return; // Exit without sending the command
                        }

                        msg = msg = {
                            print: {
                                command: 'gcode_line',
                                param: `${state.val}`,
                                sequence_id: '0',
                            },
                        };
                        break;
                    case 'lightChamber':
                        if (state.val === true) {
                            this.publishChamberLightCommand(true);
                        } else if (state.val === false) {
                            this.publishChamberLightCommand(false);
                        }
                        return;
                    case 'lightWorkHead':
                        if (state.val === true || state.val === false) {
                            this.publishWorkHeadLightCommand(state.val === true);
                        }
                        return;
                    case 'lightToolHeadLogo':
                        if (this.isH2dPrinter()) {
                            // H2D: kein Toolhead-Logo – linke Kammerleiste einzeln (rechts = chamber_light2 / oft schon lightChamber)
                            if (state.val === true || state.val === false) {
                                this.log.info(
                                    `H2D: Logo-State → linke Kammer-LED (chamber_light); rechte Leiste = lightChamber oder App`,
                                );
                                this.publishMQTTmessages(
                                    this.buildChamberLedCtrlMessage('chamber_light', state.val === true),
                                );
                            }
                            return;
                        }
                        if (state.val === true) {
                            msg = this.buildPrintGcodeLineMessage('M960 S5 P1\n');
                        } else if (state.val === false) {
                            msg = this.buildPrintGcodeLineMessage('M960 S5 P0\n');
                        }
                        break;
                    case 'pause':
                        this.log.info('Pause-Button → MQTT print.pause');
                        msg = this.buildPrintJobControlMessage('pause');
                        break;
                    case 'updateHMSErrorCodeTranslation':
                        await this.loadHMSErrorCodeTranslations(true);
                        break;
                    case 'stop':
                        this.log.info('Stop-Button → MQTT print.stop');
                        msg = this.buildPrintJobControlMessage('stop');
                        break;
                    case 'resume':
                        this.log.info('Resume-Button → MQTT print.resume');
                        msg = this.buildPrintJobControlMessage('resume');
                        break;
                    case 'fanSpeedChamber':
                    case 'big_fan2_speed': {
                        if (controlState === 'fanSpeedChamber') {
                            this.log.info(
                                'control.fanSpeedChamber ist veraltet – bitte control.big_fan2_speed in Skripten/Visu nutzen.',
                            );
                        }
                        const fanLabel =
                            controlState === 'fanSpeedChamber'
                                ? 'Lüfter Kammer (fanSpeedChamber, veraltet)'
                                : 'Lüfter Kammer (big_fan2)';
                        this.publishFanSpeedCommand(3, state.val, fanLabel, 'big_fan2_speed');
                        return;
                    }
                    case 'heatbreak_fan_speed':
                        if (this.isH2dPrinter()) {
                            this.log.warn(
                                'Heatbreak-Lüfter am H2D per MQTT meist nicht steuerbar (HA sendet kein M106 P4) – Befehl übersprungen.',
                            );
                            return;
                        }
                        this.publishFanSpeedCommand(4, state.val, 'Lüfter Heatbreak', 'heatbreak_fan_speed');
                        return;
                    case 'spd_lvl':
                        msg = this.buildPrintCommand({
                            command: 'print_speed',
                            param: String(state.val),
                        });
                        this.log.info(`Druck-Speed-Profil → Stufe ${state.val} (print_speed)`);
                        break;
                    case 'bed_target_temper':
                        msg = {
                            print: {
                                command: 'gcode_line',
                                param: `M140 S${state.val} \n`,
                                sequence_id: '0',
                            },
                        };
                        break;
                    case 'nozzle_target_temper':
                        msg = {
                            print: {
                                command: 'gcode_line',
                                param: `M104 S${state.val} \n`,
                                sequence_id: '0',
                            },
                        };
                        break;
                    case 'big_fan1_speed':
                        this.publishFanSpeedCommand(2, state.val, 'Lüfter AUX (big_fan1)', 'big_fan1_speed');
                        return;
                    case 'cooling_fan_speed':
                        this.publishFanSpeedCommand(1, state.val, 'Part-Cooling-Lüfter', 'cooling_fan_speed');
                        return;
                    case 'homing':
                        // Block homing (G28) command during active printing/working state
                        if (this.isPrintingOrActiveState()) {
                            this.log.warn(
                                `Blocked homing command (G28) during active printing/working state (stg_cur: ${currentPrintingState}). Command ignored for safety.`,
                            );
                            return; // Exit without sending the command
                        }

                        msg = msg = {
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

                if (msg) {
                    if (msg.print && msg.print.command === 'gcode_line') {
                        this.log.debug(`MQTT gcode_line: ${JSON.stringify(msg.print.param).substring(0, 120)}`);
                    }
                    this.publishMQTTmessages(msg);
                }
            }
        } else {
            // The state was deleted
            this.log.info(`state ${id} deleted`);
        }
    }
}

if (require.main !== module) {
    // Export the constructor in compact mode
    /**
     * @param {Partial<utils.AdapterOptions>} [options] - Adapter configuration options
     */
    module.exports = options => new Bambulab(options);
} else {
    // otherwise start the instance directly
    new Bambulab();
}
