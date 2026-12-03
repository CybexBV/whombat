import { describe, expect, it } from 'vitest';
import {
  decodeNoisePsk,
  ESPHOME_NOISE_PROLOGUE,
  isValidNoisePsk,
  NoiseError,
  NoiseInitiator,
  NoiseResponder,
} from './noise.js';

const hexToBytes = (hex: string): Uint8Array => new Uint8Array(Buffer.from(hex, 'hex'));

describe('ESPHome Noise_NNpsk0_25519_ChaChaPoly_SHA256', () => {
  it('validates 32-byte base64 pre-shared keys', () => {
    const valid = Buffer.alloc(32, 0x42).toString('base64');
    expect(isValidNoisePsk(valid)).toBe(true);
    expect(isValidNoisePsk(`  ${valid}  `)).toBe(true);
    expect(decodeNoisePsk(valid)?.length).toBe(32);

    expect(isValidNoisePsk('')).toBe(false);
    expect(isValidNoisePsk('not-base64!!!')).toBe(false);
    expect(isValidNoisePsk(Buffer.alloc(16, 1).toString('base64'))).toBe(false);
    expect(isValidNoisePsk(Buffer.alloc(33, 1).toString('base64'))).toBe(false);
  });

  it('completes handshake and encrypts/decrypts multiple messages in both directions', () => {
    const psk = new Uint8Array(32).map((_, i) => (i * 11 + 5) & 0xff);
    const client = new NoiseInitiator(psk, ESPHOME_NOISE_PROLOGUE);
    const server = new NoiseResponder(psk, ESPHOME_NOISE_PROLOGUE);

    const m1 = client.writeMessage1();
    expect(m1.length).toBe(48);
    expect(server.readMessage1(m1).length).toBe(0);

    const m2 = server.writeMessage2();
    expect(m2.length).toBe(48);
    expect(client.readMessage2(m2).length).toBe(0);

    const c = client.split();
    const s = server.split();
    const ad = new Uint8Array(0);

    for (const text of ['first-frame', 'second-frame', 'third-frame']) {
      const pt = new Uint8Array(Buffer.from(text));
      const ct = c.encryptor.encryptWithAd(ad, pt);
      expect(Buffer.from(s.decryptor.decryptWithAd(ad, ct)).toString()).toBe(text);

      const replyPt = new Uint8Array(Buffer.from(`ack:${text}`));
      const replyCt = s.encryptor.encryptWithAd(ad, replyPt);
      expect(Buffer.from(c.decryptor.decryptWithAd(ad, replyCt)).toString()).toBe(`ack:${text}`);
    }
  });

  it('matches noise-c reference handshake and transport ciphertext vector', () => {
    // Recorded against reference `noise-c` (`Noise_NNpsk0_25519_ChaChaPoly_SHA256`, `NoiseAPIInit\x00\x00`).
    const psk = hexToBytes('0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20');
    const initPriv = hexToBytes('80c675dad802f7d2c8a823cac54f704fe46f64a363c70434c0a43556a97fe27d');
    const initPub = hexToBytes('c6ea5d3a02afa7ae581cc182755775ad29032252d00029708046ac67c4a7ed3f');
    const expectedM1 =
      'c6ea5d3a02afa7ae581cc182755775ad29032252d00029708046ac67c4a7ed3f7ffeb9d86b45c88fe0dbd5b62620978f';
    const m2 = hexToBytes(
      'a5bda43a81182a73403a72b138a69530d7434e3d87c11461b80bd0d4ff14bd54293004b77abbc18d8089d6b397ecf57c',
    );
    const serverCt = hexToBytes('df9b9495fbeb85aaa89481724a5873523f903f6aab6c4adc5ab15697386693ce8bac117e');

    const client = new NoiseInitiator(psk, ESPHOME_NOISE_PROLOGUE, () => ({
      privateKey: initPriv,
      publicKey: initPub,
    }));
    const m1 = client.writeMessage1();
    expect(Buffer.from(m1).toString('hex')).toBe(expectedM1);

    client.readMessage2(m2);
    const { decryptor } = client.split();
    const plaintext = decryptor.decryptWithAd(new Uint8Array(0), serverCt);
    expect(Buffer.from(plaintext).toString('utf8')).toBe('esphome-noise-vector');
  });

  it('rejects a mismatched PSK and tampered ciphertext without advancing nonce', () => {
    const serverPsk = new Uint8Array(32).fill(0x11);
    const wrongPsk = new Uint8Array(32).fill(0x22);

    const badClient = new NoiseInitiator(wrongPsk, ESPHOME_NOISE_PROLOGUE);
    const server = new NoiseResponder(serverPsk, ESPHOME_NOISE_PROLOGUE);
    expect(() => server.readMessage1(badClient.writeMessage1())).toThrow(NoiseError);

    const goodClient = new NoiseInitiator(serverPsk, ESPHOME_NOISE_PROLOGUE);
    const server2 = new NoiseResponder(serverPsk, ESPHOME_NOISE_PROLOGUE);
    server2.readMessage1(goodClient.writeMessage1());
    goodClient.readMessage2(server2.writeMessage2());
    const c = goodClient.split();
    const s = server2.split();
    const ad = new Uint8Array(0);

    const ct = c.encryptor.encryptWithAd(ad, new Uint8Array(Buffer.from('authentic')));
    const tampered = new Uint8Array(ct);
    tampered[0] = (tampered[0] as number) ^ 0xff;
    expect(() => s.decryptor.decryptWithAd(ad, tampered)).toThrow(NoiseError);
    // Nonce must not have incremented on the failed decryption, so the authentic frame still decrypts.
    expect(Buffer.from(s.decryptor.decryptWithAd(ad, ct)).toString()).toBe('authentic');
  });
});
