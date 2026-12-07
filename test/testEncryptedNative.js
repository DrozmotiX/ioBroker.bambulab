'use strict';

const { expect } = require('chai');
const { isEncryptedNativeValue } = require('../lib/encrypted_native');

describe('encrypted_native', () => {
    it('detects values encrypted by js-controller', () => {
        expect(isEncryptedNativeValue('$/aes-192-cbc:862ea4d7aa:b57310a6bb')).to.equal(true);
        // canonicalizeSerial() upper-cased the ciphertext in 0.5.0 logs
        expect(isEncryptedNativeValue('$/AES-192-CBC:862EA4D7AA:B57310A6BB')).to.equal(true);
    });

    it('ignores plain serial numbers and empty values', () => {
        expect(isEncryptedNativeValue('01P00A000000000')).to.equal(false);
        expect(isEncryptedNativeValue('')).to.equal(false);
        expect(isEncryptedNativeValue(undefined)).to.equal(false);
        expect(isEncryptedNativeValue(null)).to.equal(false);
    });
});
