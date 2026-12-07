'use strict';

/**
 * Prefix js-controller writes in front of values listed in `encryptedNative`.
 */
const ENCRYPTED_PREFIX = '$/aes-192-cbc:';

/**
 * True if a native config value is still stored in the encrypted format of js-controller.
 *
 * Up to 0.4.x `serial` was listed in `encryptedNative`. Since 0.5.0 it is not, so js-controller
 * no longer decrypts it and the adapter received the ciphertext as serial number (#320).
 *
 * @param {unknown} value - value from `this.config`
 * @returns {boolean} true if the value is encrypted
 */
function isEncryptedNativeValue(value) {
    return typeof value === 'string' && value.trim().toLowerCase().startsWith(ENCRYPTED_PREFIX);
}

module.exports = { ENCRYPTED_PREFIX, isEncryptedNativeValue };
