'use strict';

// Zigbee Green Power AES-128-CCM* cipher helper built on Node's built-in crypto module.
// Replaces the optional zigbee-on-host dependency for zigbee-herdsman without bundling the GPL-3.0 zoh stack.
const { createCipheriv } = require('node:crypto');

/**
 * Applies AES-128-CCM* (L = 2, 13-byte nonce, M-byte trailing MIC) using Node's `aes-128-ccm`.
 * Returns `[authTag, output]` where `output` is the CTR-transformed payload and `authTag` is the
 * trailing M-byte MIC XORed with keystream block A0.
 *
 * @param {number} m Tag length in bytes (4 for Zigbee Green Power; also accepts 8 or 16).
 * @param {Buffer} key 16-byte AES-128 key.
 * @param {Buffer} nonce 13-byte CCM* nonce.
 * @param {Buffer} data Payload bytes followed by the M-byte authentication tag / MIC.
 * @returns {[Buffer, Buffer]}
 */
function aes128CcmStar(m, key, nonce, data) {
  if (m !== 4 && m !== 8 && m !== 16) {
    throw new RangeError(`Unsupported CCM* tag length: ${m}`);
  }
  if (!Buffer.isBuffer(key) || key.length !== 16) {
    throw new RangeError('AES-128-CCM* requires a 16-byte key');
  }
  if (!Buffer.isBuffer(nonce) || nonce.length !== 13) {
    throw new RangeError('AES-128-CCM* requires a 13-byte nonce');
  }
  if (!Buffer.isBuffer(data) || data.length < m) {
    throw new RangeError(`AES-128-CCM* data must be at least ${m} bytes`);
  }

  const payload = data.subarray(0, data.length - m);
  const tagIn = data.subarray(data.length - m);

  // CCM* CTR encryption and decryption are symmetric and share the exact counter schedule of AES-128-CCM (L = 2).
  const cipher = createCipheriv('aes-128-ccm', key, nonce, { authTagLength: m });
  const output = Buffer.concat([cipher.update(payload), cipher.final()]);

  // Block A0 = [flags (L - 1 = 1), nonce (13 bytes), counter (0x0000)] masks the M-byte tag.
  const a0 = Buffer.alloc(16);
  a0[0] = 0x01;
  nonce.copy(a0, 1, 0, 13);
  const ecb = createCipheriv('aes-128-ecb', key, null);
  ecb.setAutoPadding(false);
  const s0 = Buffer.concat([ecb.update(a0), ecb.final()]);

  const authTag = Buffer.alloc(m);
  for (let i = 0; i < m; i++) {
    authTag[i] = tagIn[i] ^ s0[i];
  }

  return [authTag, output];
}

module.exports = { aes128CcmStar };
