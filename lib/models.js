'use strict';

/*
 * Printer models offered in the device manager and the behaviour that depends on them.
 *
 * The values are stored in the device object (native.printerModel), so existing values
 * must never be renamed. Sources for the newer models: ha-bambulab (pybambu/models.py,
 * supports_feature) and MQTT reports from users (#258 X2D, #275 P2S, #322 H3C).
 */

/** Model series as offered in the device manager, sorted by name */
const PRINTER_MODELS = [
    'A1-Series',
    'H2C-Series',
    'H2D-Series',
    'H3C-Series',
    'P1-Series',
    'P2S-Series',
    'X1-Series',
    'X2D-Series',
];

/**
 * Models that do not push their full status on their own: the adapter requests it
 * (pushall) every requestInterval seconds.
 */
const POLL_MODELS = ['P1-Series', 'P2S-Series', 'H2D-Series', 'X2D-Series'];

/**
 * Models that send many fields state_attr.js does not describe (yet). Their states are
 * created without the "State attribute definition missing" warning.
 */
const LENIENT_STATE_ATTR_MODELS = ['H2D-Series', 'H3C-Series', 'P2S-Series', 'X2D-Series'];

/** Models whose work light is the LED node heatbed_light instead of work_light */
const HEATBED_LIGHT_MODELS = ['H2D-Series', 'H3C-Series'];

/**
 * @param {string} model - printerModel of the device
 * @returns {boolean} true if the adapter has to request the status regularly
 */
function needsPolling(model) {
    return POLL_MODELS.includes(model);
}

/**
 * @param {string} model - printerModel of the device
 * @returns {boolean} true if missing state attribute definitions are expected and not logged
 */
function isLenientStateAttr(model) {
    return LENIENT_STATE_ATTR_MODELS.includes(model) || /^H2D/i.test(model || '');
}

/**
 * @param {string} model - printerModel of the device
 * @returns {boolean} true if the work light is switched with the LED node heatbed_light
 */
function usesHeatbedLight(model) {
    return HEATBED_LIGHT_MODELS.includes(model) || /^H2D/i.test(model || '');
}

module.exports = {
    PRINTER_MODELS,
    POLL_MODELS,
    needsPolling,
    isLenientStateAttr,
    usesHeatbedLight,
};
