'use strict';

const jsonExplorer = require('iobroker-jsonexplorer');

/**
 * Create and update the states of a report below the device object of the printer.
 *
 * traverseJson() replaces the object of the parent it is called with, `native` included. Called with
 * the serial number it erased the connection settings of the printer with the first report, and the
 * printer was gone after the next restart (#334). So the library only gets the parts below the device.
 *
 * @param {Record<string, any>} print - print part of the report
 * @param {string} serial - serial number, id of the device object
 * @param {boolean} validateAttribute - log fields that state_attr.js does not describe
 */
async function exploreReport(print, serial, validateAttribute) {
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
    // level 1 = below the device, same object types as before
    await jsonExplorer.traverseJson(nested, null, false, false, 1, validateAttribute);
}

module.exports = { exploreReport };
