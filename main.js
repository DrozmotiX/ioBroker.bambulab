'use strict';

/*
 * Created with @iobroker/create-adapter v2.4.0
 */

// The adapter-core module gives you access to the core ioBroker functions
// you need to create an adapter
const fs = require('node:fs').promises;
const path = require('node:path');

const utils = require('@iobroker/adapter-core');

const { default: axios } = require('axios'); // Http request library

const jsonExplorer = require('iobroker-jsonexplorer'); // Use jsonExplorer library
const { installSentryFilter } = require('./lib/sentryFilter');
const stateAttr = require(`${__dirname}/lib/state_attr.js`); // Load attribute library
const bambuCloud = require('./lib/bambu-cloud'); // LAN vs. Cloud MQTT (Fork)
const { isEncryptedNativeValue } = require('./lib/encrypted_native');
const { Printer } = require('./lib/printer');
const { repairFolders } = require('./lib/reportStates');
const { CloudSync } = require('./lib/cloudSync');
const BambulabDeviceManagement = require('./lib/deviceManagement');
const { normalizePrinterModel } = require('./lib/models');

const HMS_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // re-download HMS translations at most once per day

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

        /**
         * Printers of this instance, key = serial number (first part of the state IDs)
         *
         */
        this.printers = new Map();
        /** Cloud account set up (setupCloud), at start or when the first cloud printer is added */
        this.cloudSetupDone = false;
        /** Translated HMS error codes (system language) */
        this.errorCodesHMS = {};
        /** English HMS texts as fallback for codes Bambu did not translate */
        this.errorCodesHMSEn = {};
        /** System language to handle error code translations, default EN */
        this.language = 'en';
        /** Bambu-Konto-ID für Cloud-MQTT (pushall) – aus JWT nach Login */
        this.cloudUserId = null;
        /**
         * Frisch eingeloggt – Zugangsdaten erst nach MQTT-Connect in Config schreiben (Native-Update = Neustart).
         * Enthält auch cloudMqttUsername/cloudUserId, weil die Preference-API nach Neustart oft 401 liefert.
         */
        this.pendingCloudCredentialSave = null;
        /** Cloud: kein erneuter Login/Mail bis Nutzer Code oder Token in der Config hat */
        this.cloudAuthHold = false;
        /** Spools and print history of the Bambu account, null = switched off */
        this.cloudSync = null;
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
        // Before anything else: error reports must not contain personal data
        installSentryFilter(this);

        // Get system language, use EN as fallback in case of errors
        const sys_conf = await this.getForeignObjectAsync('system.config');
        if (sys_conf && sys_conf.common.language) {
            this.language = sys_conf.common.language;
        }

        // 0.4.x stored the serial number encrypted; since 0.5.0 it is plain text (#320)
        await this.migrateEncryptedSerial();

        // Up to 0.5.x the printer was configured in the instance settings: move it to a device object (#56)
        if (await this.migrateInstanceSettingsToDevice()) {
            // the instance settings changed, js-controller restarts the instance
            return;
        }

        // Reset the connection indicator during startup
        await this.setState('info.connection', false, true);

        // Device manager: add, edit and delete printers (admin tab "Printers")
        this.deviceManagement = new BambulabDeviceManagement(this);

        // Download / Update HMS error Codes
        await this.loadHMSErrorCodeTranslations();

        this.printerConfigs = await this.getPrinterConfigs();
        if (!this.printerConfigs.length) {
            this.log.warn('No printer configured yet. Add your printer in the instance settings, tab "Printers".');
        }

        await this.setupCloud();

        try {
            await repairFolders(this);
        } catch (e) {
            // only the order in the object tree, no reason to stop the start
            this.log.warn(`Could not create missing folders: ${e.message || e}`);
        }

        // Create and connect the printers of this instance
        for (const printerConfig of this.printerConfigs) {
            await this.startPrinter(printerConfig);
        }
        this.updateConnectionState();

        if (this.config.cloudSync) {
            this.cloudSync = new CloudSync(this);
            await this.cloudSync.start();
        }
    }

    /**
     * Cloud account set-up: button to request a new e-mail code, token from the credentials file.
     * Runs at start and when the first cloud printer is added in the device manager.
     */
    async setupCloud() {
        if (this.cloudSetupDone || !this.usesCloud()) {
            return;
        }
        this.cloudSetupDone = true;
        await this.setObjectNotExistsAsync('control.cloudRequestEmailCode', {
            type: 'state',
            common: {
                name: 'Cloud: request a new e-mail code',
                type: 'boolean',
                role: 'button',
                read: false,
                write: true,
            },
            native: {},
        });
        await this.subscribeStatesAsync('control.cloudRequestEmailCode');

        // Cloud-JWT aus Datei (Native-Verschlüsselung kann das MQTT-Passwort nach Neustart ungültig machen)
        await this.loadCloudCredentialsFromFile();
        if ((this.config.cloudUserId || '').trim()) {
            this.cloudUserId = String(this.config.cloudUserId).trim();
        }
        this.warnCloudTokenExpiry();
    }

    /**
     * True if this instance needs the Bambu account: for a cloud printer or for spools and print history.
     *
     * @returns {boolean} cloud account settings are needed
     */
    usesCloud() {
        return !!this.config.cloudSync || this.hasCloudPrinter();
    }

    /**
     * True if at least one printer of this instance connects through the Bambu cloud.
     *
     * @returns {boolean} the MQTT connection of that printer does the cloud login
     */
    hasCloudPrinter() {
        return (this.printerConfigs || []).some(c => c.connectionMode === 'cloud');
    }

    /**
     * Access token for the cloud API. Without a cloud printer nothing else logs in, so it is done here.
     *
     * @returns {Promise<string>} token, empty if the login is not finished yet (reason is logged)
     */
    async getCloudAccessToken() {
        const token = (this.config.cloudAccessToken || '').trim();
        if (token && !bambuCloud.isAccessTokenExpired(token)) {
            return token;
        }
        if (this.hasCloudPrinter() || this.cloudAuthHold) {
            return '';
        }
        try {
            const login = await this.resolveMqttConnect({ connectionMode: 'cloud' });
            await this.saveCloudCredentials({
                accessToken: login.accessToken,
                cloudMqttUsername: login.mqttUsername,
                cloudUserId: login.cloudUserId,
            });
            return login.accessToken;
        } catch (e) {
            const freshToken = (e.cloudAccessTokenFromLogin || '').trim();
            if (freshToken) {
                // only the MQTT user is unknown, it is not needed for the cloud API
                await this.saveCloudCredentials({ accessToken: freshToken });
                return freshToken;
            }
            if (!(e instanceof bambuCloud.BambuCloudAuthError) || e.code === 'network') {
                throw e; // temporary problem, next try with the next interval
            }
            this.cloudAuthHold = true; // wait for new settings, no further e-mails
            if (e.code === 'verifyCodeSent') {
                await this.markCloudEmailRequested();
            }
            this.log.warn(e.message);
            if (e.code === 'codeExpired') {
                this.log.warn('Cloud: request a new code with the button control.cloudRequestEmailCode');
            }
            return '';
        }
    }

    /**
     * Moves the printer of the instance settings (up to 0.5.x) to a device object (#56).
     *
     * The device object `<serial>` already exists in most installations (it holds all states),
     * it only gets the connection settings in `native`. State IDs do not change. Afterwards the
     * printer fields of the instance settings are emptied, which restarts the instance once.
     *
     * @returns {Promise<boolean>} true if the instance settings were changed (restart follows)
     */
    async migrateInstanceSettingsToDevice() {
        const serial = String(this.config.serial || '').trim();
        if (!serial || isEncryptedNativeValue(serial)) {
            return false;
        }
        try {
            await this.savePrinterDevice({
                serial,
                name: '',
                host: String(this.config.host || '').trim(),
                Password: this.config.Password || '',
                printerModel: normalizePrinterModel(this.config.printerModel).model,
                connectionMode: this.config.connectionMode || 'lan',
            });
        } catch (e) {
            // keep the old settings, the printer keeps running from them (see getPrinterConfigs)
            this.log.warn(`Could not move the printer ${serial} to a device object: ${e.message || e}`);
            return false;
        }
        // states of 0.5.x that are kept per printer now (<serial>.info.*)
        for (const id of ['info.cloudPrintControlBlocked', 'info.mqttPrintFun']) {
            await this.delObjectAsync(id).catch(() => {});
        }
        this.log.info(
            `Printer ${serial} moved from the instance settings to the device list (tab "Printers"), the instance restarts once`,
        );
        await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, {
            native: { serial: '', host: '', Password: '', printerModel: '' },
        });
        return true;
    }

    /**
     * Connection settings of all printers of this instance, read from the device objects.
     *
     * @returns {Promise<Record<string, any>[]>} printer settings (PrinterConfig, see lib/printer.js)
     */
    async getPrinterConfigs() {
        const configs = [];
        const devices = await this.getDevicesAsync();
        for (const device of devices) {
            const native = device.native || {};
            if (!native.serial) {
                continue; // not a printer added by the adapter
            }
            await this.migratePrinterModel(device);
            let password = '';
            try {
                password = native.accessCode ? this.decrypt(native.accessCode) : '';
            } catch (e) {
                this.log.warn(`Access code of printer ${native.serial} cannot be decrypted: ${e.message || e}`);
            }
            configs.push(this.printerConfigFromDevice(device, password));
        }

        // Migration failed: keep using the instance settings as before
        const legacySerial = String(this.config.serial || '').trim();
        if (legacySerial && !configs.some(c => c.serial === legacySerial)) {
            configs.push({
                serial: legacySerial,
                name: legacySerial,
                host: this.config.host,
                Password: this.config.Password,
                printerModel: normalizePrinterModel(this.config.printerModel).model,
                connectionMode: this.config.connectionMode || 'lan',
                requestInterval: this.config.requestInterval,
                messageBuffer: this.config.messageBuffer,
            });
        }
        return configs;
    }

    /**
     * Old short model values ("X1", "P1") matched no option of the settings and switched off
     * data polling: store the current value in the device object, warn about unknown values (#299).
     *
     * @param {ioBroker.Object} device - device object <serial>, native is updated in place
     */
    async migratePrinterModel(device) {
        const native = device.native;
        const { model, changed, known } = normalizePrinterModel(native.printerModel);
        if (changed) {
            this.log.info(`Printer ${native.serial}: model "${native.printerModel}" migrated to "${model}"`);
            native.printerModel = model;
            await this.extendObjectAsync(device._id.substring(this.namespace.length + 1), {
                native: { printerModel: model },
            }).catch(e => this.log.warn(`Printer ${native.serial}: model not saved: ${e.message || e}`));
        } else if (!known) {
            this.log.warn(
                `Printer ${native.serial}: ${model ? `unknown model "${model}"` : 'no model selected'}. ` +
                    'Data is requested in the set interval, please select the model in the tab "Printers".',
            );
        }
    }

    /**
     * Printer settings from a device object.
     *
     * @param {ioBroker.Object} device - device object <serial>
     * @param {string} password - decrypted access code
     * @returns {Record<string, any>} printer settings (PrinterConfig)
     */
    printerConfigFromDevice(device, password) {
        const native = device.native || {};
        const name = typeof device.common.name === 'object' ? device.common.name.en : device.common.name;
        return {
            serial: String(native.serial).trim(),
            name: name || native.serial,
            host: native.host || '',
            Password: password,
            printerModel: native.printerModel || '',
            connectionMode: native.connectionMode || 'lan',
            requestInterval: this.config.requestInterval,
            messageBuffer: this.config.messageBuffer,
        };
    }

    /**
     * Create or update the device object of a printer. The access code is stored encrypted.
     *
     * @param {Record<string, any>} settings - serial, name, host, Password, printerModel, connectionMode
     */
    async savePrinterDevice(settings) {
        const serial = String(settings.serial).trim();
        const common = {
            statusStates: { onlineId: `${this.namespace}.${serial}.info.online` },
        };
        const existing = await this.getObjectAsync(serial);
        if (settings.name || !existing || !existing.common || !existing.common.name) {
            common.name = settings.name || `Bambu Lab ${settings.printerModel || ''} ${serial}`.replace(/\s+/g, ' ');
        }
        await this.extendObjectAsync(serial, {
            type: 'device',
            common,
            native: {
                serial,
                host: String(settings.host || '').trim(),
                accessCode: settings.Password ? this.encrypt(String(settings.Password)) : '',
                printerModel: settings.printerModel || '',
                connectionMode: settings.connectionMode || 'lan',
            },
        });
    }

    /**
     * Create, register and connect a printer.
     *
     * @param {Record<string, any>} printerConfig - printer settings (PrinterConfig)
     */
    async startPrinter(printerConfig) {
        const printer = new Printer(this, printerConfig);
        this.printers.set(printer.serial, printer);
        await printer.createInfoStates();
        printer.start();
    }

    /**
     * Add a printer or change its settings, then (re)connect it. Called by the device manager.
     *
     * @param {Record<string, any>} settings - serial, name, host, Password, printerModel, connectionMode
     */
    async addOrUpdatePrinter(settings) {
        const serial = String(settings.serial || '').trim();
        await this.savePrinterDevice({ ...settings, serial });
        const device = await this.getObjectAsync(serial);
        const config = this.printerConfigFromDevice(device, settings.Password || '');
        const running = this.printers.get(serial);
        if (running) {
            running.stop();
            this.printers.delete(serial);
        }
        this.printerConfigs = [...(this.printerConfigs || []).filter(c => c.serial !== serial), config];
        if (config.connectionMode === 'cloud') {
            this.log.info('Cloud printers need the Bambu account in the instance settings (tab "Bambu Cloud")');
            // first cloud printer added at runtime: set up the cloud account without a restart
            await this.setupCloud();
        }
        await this.startPrinter(config);
        this.updateConnectionState();
    }

    /**
     * Disconnect a printer and delete its device object with all states. Called by the device manager.
     *
     * @param {string} serial - serial number of the printer
     */
    async removePrinter(serial) {
        const printer = this.printers.get(serial);
        if (printer) {
            printer.stop();
            this.printers.delete(serial);
        }
        this.printerConfigs = (this.printerConfigs || []).filter(c => c.serial !== serial);
        await this.delObjectAsync(serial, { recursive: true });
        // cache of iobroker-jsonexplorer: without this the states are missing if the printer is added again
        for (const id of Object.keys(this.createdStatesDetails || {})) {
            if (id.startsWith(`${serial}.`)) {
                delete this.createdStatesDetails[id];
            }
        }
        this.updateConnectionState();
    }

    /**
     * info.connection is true while all printers of this instance are connected.
     */
    updateConnectionState() {
        const printers = [...this.printers.values()];
        const connected = printers.length > 0 && printers.every(p => p.connection.connected);
        this.setStateChanged('info.connection', connected, true);
        if (this.deviceManagement) {
            this.deviceManagement.refreshDeviceList();
        }
    }

    /**
     * Baut MQTT-URL und Optionen – LAN (Drucker) oder Cloud (Bambu-Konto).
     *
     * @param {Record<string, any>} printerConfig - settings of the printer to connect
     */
    async resolveMqttConnect(printerConfig) {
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
        // cloud account settings of the instance, connection settings of the printer
        const connectConfig = {
            ...this.config,
            ...printerConfig,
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
     * Native-Felder der eigenen Instanz patchen (system.adapter.bambulab.0).
     *
     * Only the patched keys are written: extendForeignObject merges them into the stored
     * native, all other (protected/encrypted) settings stay untouched. Since the printers
     * are device objects (#56) the instance settings no longer hold a serial number.
     *
     * @param {Record<string, any>} patch - native keys to change
     */
    async mergeCloudNativePatch(patch) {
        const id = `system.adapter.${this.namespace}`;
        await this.extendForeignObjectAsync(id, { native: patch });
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
        // After a successful login the token field of the settings is emptied (saveCloudCredentials).
        // A token in that field was entered later by the user and is newer than the file.
        const enteredToken = String(this.config.cloudAccessToken || '').trim();
        if (enteredToken && enteredToken !== cred.accessToken) {
            this.log.info('Cloud: using the access token from the instance settings instead of the stored one');
            return;
        }
        this.config.cloudAccessToken = cred.accessToken;
        if (cred.cloudMqttUsername) {
            this.config.cloudMqttUsername = cred.cloudMqttUsername;
        }
        if (cred.cloudUserId) {
            this.config.cloudUserId = cred.cloudUserId;
        }
        this.log.debug(`Cloud: credentials loaded from file (token length ${cred.accessToken.length}).`);
    }

    /**
     * JWT + MQTT-User aus Instanz-Datei laden. A token entered in the settings later wins.
     */
    async loadCloudCredentialsFromFile() {
        if (!this.usesCloud()) {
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
                this.log.warn(`Cloud: stored credentials not readable: ${err.message || err}`);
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
                'Cloud: token moved from the old adapter folder to iobroker-data – no new e-mail code needed after `iobroker url`.',
            );
            try {
                await fs.unlink(this.legacyCloudCredentialsFilePath());
            } catch {
                // ignore
            }
        } catch (err) {
            if (err && err.code !== 'ENOENT') {
                this.log.debug(`Cloud: no legacy credentials: ${err.message || err}`);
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
                this.log.warn(`Cloud: stored credentials could not be deleted: ${err.message || err}`);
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
        this.cloudAuthHold = false;
        this.log.info(
            `Cloud: token saved in ${this.cloudCredentialsFilePath()}, MQTT user in the settings – no e-mail code needed after a restart until the token expires.`,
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
        if (!this.usesCloud()) {
            return;
        }
        const email = (this.config.cloudEmail || '').trim();
        if (!email) {
            this.log.error('Cloud: Bambu account e-mail (cloudEmail) missing – cannot request a code.');
            return;
        }
        this.config.cloudVerifyCode = '';
        this.cloudAuthHold = false;
        await this.clearCloudEmailRequestMarker();
        try {
            await this.clearCloudVerifyCode();
        } catch (err) {
            this.log.warn(
                `Cloud: old code could not be removed from the settings (${err.message || err}) – empty the field in the instance settings and save.`,
            );
        }
        this._forceCloudEmailCodeRequest = true;
        try {
            for (const printer of this.printers.values()) {
                if (printer.mode === 'cloud') {
                    printer.connection.initiated = false;
                    await printer.mqttMessageHandle();
                }
            }
            if (this.cloudSync) {
                await this.cloudSync.refresh();
            }
        } catch (retryErr) {
            if (
                retryErr instanceof bambuCloud.BambuCloudAuthError &&
                (retryErr.code === 'verifyCodeSent' || retryErr.code === 'verifyCodePending')
            ) {
                this.log.warn(retryErr.message || retryErr);
            } else if (!(retryErr instanceof bambuCloud.BambuCloudAuthError)) {
                this.log.error(`Cloud: requesting the e-mail code failed: ${retryErr.message || retryErr}`);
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

    /** Vor Ablauf des Cloud-JWT warnen (kein Auto-Refresh – Nutzer meldet sich neu an). */
    warnCloudTokenExpiry() {
        if (!this.usesCloud()) {
            return;
        }
        const token = (this.config.cloudAccessToken || '').trim();
        if (!token) {
            return;
        }
        const days = bambuCloud.accessTokenDaysUntilExpiry(token);
        if (days === 0) {
            this.log.warn(
                'Cloud access token expired (JWT) – empty the field "Cloud access token", save, start the instance, enter the e-mail code.',
            );
        } else if (days != null && days <= 14) {
            this.log.warn(`Cloud access token expires in about ${days} day(s) – please log in again in time.`);
        }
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
        const lang = String(this.language || 'en').toLowerCase();
        const ok = await this.loadHMSLanguage(lang, this.errorCodesHMS, force, true);
        if (lang !== 'en') {
            await this.loadHMSLanguage('en', this.errorCodesHMSEn, force, false);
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
            if (this.cloudSync) {
                this.cloudSync.stop();
            }
            for (const printer of this.printers.values()) {
                printer.stop();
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
    async onStateChange(id, state) {
        if (!state || state.val == null) {
            // The state was deleted
            this.log.info(`state ${id} deleted`);
            return;
        }
        // Only act on trigger if value is not Acknowledged
        if (state.ack) {
            return;
        }
        this.log.debug(`${id} | ${state.val}`);

        // <namespace>.<serial>.control.<name> or <namespace>.control.<name> (instance level)
        const parts = id.substring(this.namespace.length + 1).split('.');
        const controlIndex = parts.indexOf('control');
        const controlState = controlIndex !== -1 ? parts[controlIndex + 1] : parts[parts.length - 1];

        //ToDo: Implement ACK based on success message of MQTT in relation to sequence ID.
        switch (controlState) {
            case 'cloudRequestEmailCode':
                if (state.val) {
                    await this.forceCloudEmailCodeRequest();
                }
                return;
            case 'updateHMSErrorCodeTranslation':
                // translations are shared by all printers of the instance
                await this.loadHMSErrorCodeTranslations(true);
                return;
        }

        const printer = this.printers.get(parts[0]);
        if (!printer) {
            this.log.debug(`No printer for ${id}`);
            return;
        }
        await printer.handleControl(controlState, state);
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
