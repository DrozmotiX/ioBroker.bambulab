'use strict';

/*
 * Integration with the ioBroker device manager (admin tab "Printers"):
 * list, add, edit and delete the printers of this instance (#56).
 *
 * Every printer is a device object `<serial>` whose `native` holds the connection settings,
 * the access code encrypted. The adapter (main.js) owns the printers, this class only shows
 * them and asks the adapter to add, change or remove one.
 */

const { DeviceManagement } = require('@iobroker/dm-utils');
// Not from the package root: that loads js-controller, which the unit tests do not have
const I18n = require('@iobroker/adapter-core/i18n');

/** State the device manager watches for list updates pushed by the adapter */
const COMMUNICATION_STATE = 'info.deviceManager';

/** Printer models as offered in the add / edit form (same values as up to 0.5.x) */
const PRINTER_MODELS = ['A1-Series', 'H2C-Series', 'H2D-Series', 'P1-Series', 'X1-Series'];

/**
 * Translated text of lib/i18n (the English text is the key)
 *
 * @param {string} text - English text
 * @returns {ioBroker.Translated} text in all languages
 */
function tr(text) {
    return I18n.getTranslatedObject(text);
}

class BambulabDeviceManagement extends DeviceManagement {
    /**
     * Listens for "dm:" messages right away, create it before onReady() awaits anything long.
     *
     * @param {import('@iobroker/adapter-core').AdapterInstance & Record<string, any>} adapter - adapter instance
     */
    constructor(adapter) {
        super(adapter, COMMUNICATION_STATE);
        this.translationsLoaded = I18n.init(__dirname, adapter).catch(error =>
            this.log.error(`[deviceManagement] Cannot load translations: ${String(error)}`),
        );
    }

    /** Let an open device manager reload the printer list, e.g. after a change of the online state */
    refreshDeviceList() {
        try {
            const result = this.sendCommandToGui({ command: 'all' });
            if (result && typeof result.catch === 'function') {
                result.catch(error => this.log.debug(`[deviceManagement] Cannot notify device manager: ${error}`));
            }
        } catch (error) {
            this.log.debug(`[deviceManagement] Cannot notify device manager: ${String(error)}`);
        }
    }

    async getInstanceInfo() {
        await this.translationsLoaded;
        return {
            apiVersion: 'v3',
            communicationStateId: COMMUNICATION_STATE,
            identifierLabel: tr('Serial number'),
            actions: [
                {
                    id: 'add',
                    icon: 'add',
                    title: tr('Add printer'),
                    description: tr('Add printer'),
                    handler: async context => ({ refresh: await this.addPrinter(context) }),
                },
            ],
        };
    }

    async loadDevices(context) {
        await this.translationsLoaded;
        const configs = this.adapter.printerConfigs || [];
        context.setTotalDevices(configs.length);
        for (const config of configs) {
            context.addDevice(this.printerInfo(config));
        }
    }

    async getDeviceDetails(serial) {
        await this.translationsLoaded;
        const config = this.findConfig(serial);
        if (!config) {
            return { error: `Unknown printer ${serial}` };
        }
        const values = {
            name: ['Name', config.name],
            serial: ['Serial number', config.serial],
            printerModel: ['Printer model', config.printerModel],
            connectionMode: [
                'Connection mode',
                config.connectionMode === 'cloud' ? 'Cloud (Bambu account)' : 'LAN (printer IP and access code)',
            ],
            host: ['Printer IP address', config.connectionMode === 'cloud' ? '' : config.host],
        };
        const items = {};
        const data = {};
        for (const [key, [label, value]] of Object.entries(values)) {
            if (value) {
                items[key] = { type: 'text', label: tr(label), readOnly: true, sm: 6 };
                data[key] = value;
            }
        }
        return { id: serial, schema: { type: 'panel', items }, data };
    }

    /**
     * Device manager entry of a printer
     *
     * @param {Record<string, any>} config - printer settings (PrinterConfig)
     * @returns {Record<string, any>} DeviceInfo
     */
    printerInfo(config) {
        const ns = this.adapter.namespace;
        return {
            id: config.serial,
            identifier: config.serial,
            name: config.name || config.serial,
            manufacturer: 'Bambu Lab',
            model: config.printerModel || undefined,
            status: {
                connection: {
                    stateId: `${ns}.${config.serial}.info.online`,
                    mapping: { true: 'connected', false: 'disconnected' },
                },
            },
            customInfo: {
                id: config.serial,
                schema: {
                    type: 'panel',
                    items: {
                        state: {
                            type: 'state',
                            oid: `${ns}.${config.serial}.gcode_state`,
                            foreign: true,
                            label: tr('Printer state'),
                        },
                        progress: {
                            type: 'state',
                            oid: `${ns}.${config.serial}.mc_percent`,
                            foreign: true,
                            label: tr('Progress'),
                        },
                    },
                },
            },
            actions: [
                {
                    id: 'edit',
                    icon: 'settings',
                    description: tr('Edit printer'),
                    handler: async (id, context) => ({
                        refresh: (await this.editPrinter(id, context)) ? 'devices' : 'none',
                    }),
                },
                {
                    id: 'delete',
                    icon: 'delete',
                    description: tr('Delete printer'),
                    handler: async (id, context) => ({
                        refresh: (await this.deletePrinter(id, context)) ? 'devices' : 'none',
                    }),
                },
            ],
            hasDetails: true,
        };
    }

    /**
     * Ask for the settings of a new printer and add it
     *
     * @param {Record<string, any>} context - action context to talk to the user
     * @returns {Promise<boolean>} true if the printer was added
     */
    async addPrinter(context) {
        const form = await context.showForm(this.printerSchema(false, tr('Serial number and access code hint')), {
            data: { serial: '', name: '', connectionMode: 'lan', host: '', accessCode: '', printerModel: 'P1-Series' },
            title: tr('Add printer'),
        });
        if (!form) {
            return false;
        }
        const settings = this.normalizeForm(form);
        if (!settings.serial) {
            await context.showMessage(tr('Please enter the serial number of the printer'));
            return false;
        }
        if (this.findConfig(settings.serial)) {
            await context.showMessage(tr('A printer with this serial number already exists'));
            return false;
        }
        if (settings.connectionMode === 'lan' && (!settings.host || !settings.Password)) {
            await context.showMessage(tr('Please enter the IP address and access code of the printer'));
            return false;
        }
        return this.save(context, settings);
    }

    /**
     * Ask for new settings of a printer and reconnect it
     *
     * @param {string} serial - serial number of the printer
     * @param {Record<string, any>} context - action context to talk to the user
     * @returns {Promise<boolean>} true if the printer was changed
     */
    async editPrinter(serial, context) {
        const config = this.findConfig(serial);
        if (!config) {
            await context.showMessage(tr('Unknown printer'));
            return false;
        }
        const form = await context.showForm(this.printerSchema(true, tr('Leave the access code empty to keep it')), {
            data: {
                serial,
                name: config.name || '',
                connectionMode: config.connectionMode || 'lan',
                host: config.host || '',
                accessCode: '',
                printerModel: config.printerModel || '',
            },
            title: tr('Edit printer'),
        });
        if (!form) {
            return false;
        }
        const settings = this.normalizeForm({ ...form, serial });
        if (!settings.Password) {
            settings.Password = config.Password || ''; // keep the current access code
        }
        if (settings.connectionMode === 'lan' && (!settings.host || !settings.Password)) {
            await context.showMessage(tr('Please enter the IP address and access code of the printer'));
            return false;
        }
        return this.save(context, settings);
    }

    /**
     * Ask for confirmation and delete a printer with all its states
     *
     * @param {string} serial - serial number of the printer
     * @param {Record<string, any>} context - action context to talk to the user
     * @returns {Promise<boolean>} true if the printer was deleted
     */
    async deletePrinter(serial, context) {
        if (!(await context.showConfirmation(tr('Delete this printer? All its states will be removed.')))) {
            return false;
        }
        try {
            await this.adapter.removePrinter(serial);
        } catch (error) {
            await context.showMessage(`${String(error)}`);
            return false;
        }
        return true;
    }

    /**
     * Save the printer settings and (re)connect the printer
     *
     * @param {Record<string, any>} context - action context to talk to the user
     * @param {Record<string, any>} settings - printer settings from the form
     * @returns {Promise<boolean>} true if saved
     */
    async save(context, settings) {
        try {
            await this.adapter.addOrUpdatePrinter(settings);
        } catch (error) {
            await context.showMessage(`${String(error)}`);
            return false;
        }
        await context.showMessage(
            tr(
                settings.connectionMode === 'cloud'
                    ? 'Printer saved. Cloud printers use the Bambu account of the instance settings.'
                    : 'Printer saved, the adapter connects to it now.',
            ),
        );
        return true;
    }

    /**
     * Printer settings from the form values, trimmed
     *
     * @param {Record<string, any>} form - form values
     * @returns {Record<string, any>} serial, name, host, Password, printerModel, connectionMode
     */
    normalizeForm(form) {
        return {
            serial: String(form.serial || '')
                .trim()
                .toUpperCase(),
            name: String(form.name || '').trim(),
            connectionMode: form.connectionMode === 'cloud' ? 'cloud' : 'lan',
            host: String(form.host || '').trim(),
            Password: String(form.accessCode || '').trim(),
            printerModel: PRINTER_MODELS.includes(form.printerModel) ? form.printerModel : '',
        };
    }

    /**
     * @param {string} serial - serial number
     * @returns {Record<string, any> | undefined} settings of this printer
     */
    findConfig(serial) {
        return (this.adapter.printerConfigs || []).find(c => c.serial === serial);
    }

    /**
     * Form for the printer settings
     *
     * @param {boolean} serialReadOnly - true when editing, the serial number is the ID of all states
     * @param {ioBroker.Translated} hint - explanation shown below the fields
     * @returns {Record<string, any>} JSON config schema
     */
    printerSchema(serialReadOnly, hint) {
        return {
            type: 'panel',
            items: {
                serial: {
                    type: 'text',
                    label: tr('Serial number'),
                    readOnly: serialReadOnly,
                    sm: 6,
                },
                name: {
                    type: 'text',
                    label: tr('Name'),
                    sm: 6,
                },
                printerModel: {
                    type: 'select',
                    label: tr('Printer model'),
                    options: PRINTER_MODELS.map(m => ({ label: m, value: m })),
                    newLine: true,
                    sm: 6,
                },
                connectionMode: {
                    type: 'select',
                    label: tr('Connection mode'),
                    options: [
                        { label: tr('LAN (printer IP and access code)'), value: 'lan' },
                        { label: tr('Cloud (Bambu account)'), value: 'cloud' },
                    ],
                    sm: 6,
                },
                host: {
                    type: 'text',
                    label: tr('Printer IP address'),
                    newLine: true,
                    sm: 6,
                    hidden: "data.connectionMode === 'cloud'",
                },
                accessCode: {
                    type: 'password',
                    label: tr('Access code'),
                    sm: 6,
                    hidden: "data.connectionMode === 'cloud'",
                },
                hint: { type: 'staticText', text: hint, newLine: true, sm: 12 },
            },
        };
    }
}

module.exports = BambulabDeviceManagement;
