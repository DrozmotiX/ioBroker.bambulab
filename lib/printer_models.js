'use strict';

/*
 * Printer model values of the settings (#299).
 *
 * Old installations stored short values ("X1", "P1"; "X1" was the default in io-package.json),
 * the settings offer "<series>-Series" since 0.4.x. Short values matched no option and silently
 * switched off data polling. They are migrated on start.
 */

/** Short values of old installations and their current value */
const LEGACY_MODELS = {
    A1: 'A1-Series',
    P1: 'P1-Series',
    X1: 'X1-Series',
    H2C: 'H2C-Series',
    H2D: 'H2D-Series',
};

/**
 * Current value of a stored printer model.
 *
 * @param {any} value - stored model value
 * @returns {{ model: string, changed: boolean, known: boolean }} model to use; changed = old short
 *   value was migrated; known = the value is a "<series>-Series" value
 */
function normalizePrinterModel(value) {
    const raw = String(value == null ? '' : value).trim();
    const legacy = LEGACY_MODELS[raw.toUpperCase()];
    if (legacy) {
        return { model: legacy, changed: true, known: true };
    }
    return { model: raw, changed: false, known: /^[A-Z0-9]+-Series$/i.test(raw) };
}

module.exports = { LEGACY_MODELS, normalizePrinterModel };
