'use strict';

const jsonExplorer = require('iobroker-jsonexplorer');

/**
 * Create the folders of arrays with objects, for example `ams.ams` and `ams.ams.0.tray`.
 *
 * traverseJson() only creates objects for the items (`ams.ams.0`), not for the array above them (#345).
 *
 * @param {Record<string, any>} adapter - adapter instance
 * @param {Record<string, any>} data - object or array that is passed to traverseJson()
 * @param {string} parent - object id of data without namespace, empty = root of the instance
 * @param {Set<string>} known - ids of the folders that were created already, new ones are added
 */
async function createArrayFolders(adapter, data, parent, known) {
    for (const [key, value] of Object.entries(data)) {
        if (value === null || typeof value !== 'object') {
            continue;
        }
        const id = (parent ? `${parent}.${key}` : key).replace(adapter.FORBIDDEN_CHARS, '_');
        if (Array.isArray(value)) {
            // Arrays without objects are written as one JSON state, empty objects create nothing
            if (!value.some(item => item !== null && typeof item === 'object' && Object.keys(item).length > 0)) {
                continue;
            }
            if (!known.has(id)) {
                await adapter.setObjectNotExistsAsync(id, { type: 'folder', common: { name: key }, native: {} });
                known.add(id);
            }
        }
        await createArrayFolders(adapter, value, id, known);
    }
}

/**
 * Create the missing folders above all existing objects of the instance. Called once at the start.
 *
 * createArrayFolders() only sees the lists of the current report. An idle printer sends some of them empty
 * (`job.stage`, `2D.bs.bi`), but the states of an earlier print still exist below them (#345).
 *
 * @param {Record<string, any>} adapter - adapter instance
 */
async function repairFolders(adapter) {
    const prefix = `${adapter.namespace}.`;
    const existing = new Set(Object.keys(await adapter.getAdapterObjectsAsync()));
    for (const id of [...existing]) {
        if (!id.startsWith(prefix)) {
            continue;
        }
        for (let end = id.lastIndexOf('.'); end >= prefix.length; end = id.lastIndexOf('.', end - 1)) {
            const parent = id.substring(0, end);
            if (!existing.has(parent)) {
                existing.add(parent);
                await adapter.setObjectNotExistsAsync(parent.substring(prefix.length), {
                    type: 'folder',
                    common: { name: parent.substring(parent.lastIndexOf('.') + 1) },
                    native: {},
                });
            }
        }
    }
}

/**
 * Create and update the states of a report below the device object of the printer.
 *
 * traverseJson() replaces the object of the parent it is called with, `native` included. Called with
 * the serial number it erased the connection settings of the printer with the first report, and the
 * printer was gone after the next restart (#334). So the library only gets the parts below the device.
 *
 * @param {Record<string, any>} adapter - adapter instance
 * @param {Record<string, any>} print - print part of the report
 * @param {string} serial - serial number, id of the device object
 * @param {boolean} validateAttribute - log fields that state_attr.js does not describe
 * @param {Set<string>} knownFolders - see createArrayFolders()
 */
async function exploreReport(adapter, print, serial, validateAttribute, knownFolders) {
    /** @type {Record<string, any>} */
    const nested = {};
    for (const [key, value] of Object.entries(print)) {
        const id = `${serial}.${key}`;
        const isNested = Array.isArray(value)
            ? value.some(item => item !== null && typeof item === 'object')
            : value !== null && typeof value === 'object';
        if (isNested) {
            nested[id] = value;
        } else if (!Array.isArray(value)) {
            await jsonExplorer.stateSetCreate(id, key, value, validateAttribute);
        } else if (value.length) {
            await jsonExplorer.stateSetCreate(id, key, JSON.stringify(value), validateAttribute);
        }
    }
    await createArrayFolders(adapter, print, serial, knownFolders);
    // level 1 = below the device, same object types as before
    await jsonExplorer.traverseJson(nested, null, false, false, 1, validateAttribute);
}

module.exports = { createArrayFolders, exploreReport, repairFolders };
