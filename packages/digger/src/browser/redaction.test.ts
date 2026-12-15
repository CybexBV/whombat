import { VAULT_SCRUBBED } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { BrowserRedactor, hasSecretInUrl, REDACTED_MARKER } from './redaction.js';

describe('BrowserRedactor', () => {
  it('scrubs registered Vault passwords across raw, URL, JSON, and base64 encodings', () => {
    const redactor = new BrowserRedactor();
    const password = 'Tricky/Pass<word>&42!';
    const username = 'alice@example.com';
    redactor.registerSecret(password, { username });

    const b64 = Buffer.from(password, 'utf8').toString('base64');
    const basicB64 = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
    const urlEnc = encodeURIComponent(password);
    const jsonSlash = password.replace(/\//g, '\\/');
    const jsonHtml = password.replace('<', '\\u003c').replace('>', '\\u003e').replace('&', '\\u0026');

    const text = [
      `raw=${password}`,
      `url=${urlEnc}`,
      `b64=${b64}`,
      `basic=${basicB64}`,
      `slash=${jsonSlash}`,
      `html=${jsonHtml}`,
    ].join('\n');

    const out = redactor.redactText(text);
    for (const leak of [password, urlEnc, b64, basicB64, jsonSlash, jsonHtml]) {
      expect(out).not.toContain(leak);
    }
    expect(out).toContain(VAULT_SCRUBBED);
  });

  it('scrubs one-time codes (including spaced and dashed user entries)', () => {
    const redactor = new BrowserRedactor();
    redactor.registerSecret('482 913', { blockInUrls: false });
    redactor.registerSecret('482913', { blockInUrls: false });

    const snapshot = '- textbox "Code": "482913"\n- text "Entered 482 913"';
    const out = redactor.redactText(snapshot);
    expect(out).not.toContain('482913');
    expect(out).not.toContain('482 913');
    expect(out).toContain(VAULT_SCRUBBED);
  });

  it('scrubs turn secrets and clears them cleanly on session close', () => {
    const redactor = new BrowserRedactor(['mcp-turn-token-xyz987', 'brave-key-abc456']);
    expect(redactor.size).toBe(2);

    const out = redactor.redactText('Echo: mcp-turn-token-xyz987 and brave-key-abc456');
    expect(out).not.toContain('mcp-turn-token-xyz987');
    expect(out).not.toContain('brave-key-abc456');

    redactor.clear();
    expect(redactor.size).toBe(0);
    expect(redactor.redactText('mcp-turn-token-xyz987')).toBe('mcp-turn-token-xyz987');
  });

  it('redacts vendor keys, private keys, auth headers, JWTs, DSNs, and assignments without mangling prose', () => {
    const redactor = new BrowserRedactor();
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop123456';
    const text = [
      'key=sk-ant-api03-1234567890abcdef',
      'gh=ghp_1234567890abcdefghij',
      'aws=AKIAIOSFODNN7EXAMPLE',
      'Authorization: Bearer super_opaque_secret_value_12345',
      `jwt=${jwt}`,
      'dsn=postgres://admin:MyDbPass99@db.example.com:5432/app',
      'git=https://SuperSecretGitToken123@github.com/org/repo.git',
      '-----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBg\n-----END PRIVATE KEY-----',
      '{"api_key": "opaque-json-secret-123", "redact_secrets": true}',
      'Secretary: Alice Smith',
      'tokenizer: cl100k_base',
    ].join('\n');

    const out = redactor.redactText(text);
    expect(out).not.toContain('sk-ant-api03-1234567890abcdef');
    expect(out).not.toContain('ghp_1234567890abcdefghij');
    expect(out).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(out).not.toContain('super_opaque_secret_value_12345');
    expect(out).not.toContain(jwt);
    expect(out).not.toContain('MyDbPass99');
    expect(out).not.toContain('SuperSecretGitToken123');
    expect(out).not.toContain('MIIBVQIBADANBg');
    expect(out).not.toContain('opaque-json-secret-123');
    expect(out).toContain(REDACTED_MARKER);
    // Ordinary prose and boolean config literals survive untouched.
    expect(out).toContain('Secretary: Alice Smith');
    expect(out).toContain('tokenizer: cl100k_base');
    expect(out).toContain('"redact_secrets": true');
  });

  it('deeply redacts object keys and values and caps nesting depth', () => {
    const redactor = new BrowserRedactor(['secret-val-77']);
    const nested: Record<string, unknown> = { 'key-secret-val-77': { inner: ['secret-val-77'] } };
    const result = redactor.redactValue(nested);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret-val-77');
    expect(serialized).toContain(VAULT_SCRUBBED);

    // Deeply nested page-controlled structure terminates safely with "[…]".
    let deep: Record<string, unknown> = { leaf: 'ok' };
    for (let i = 0; i < 40; i++) deep = { child: deep };
    const walked = redactor.redactValue(deep, 10);
    expect(JSON.stringify(walked)).toContain('[…]');
  });

  it('detects secrets embedded in URLs', () => {
    const redactor = new BrowserRedactor(['secret-token-canary']);
    expect(hasSecretInUrl('https://example.com/?k=ghp_1234567890abcdef')).toBe(true);
    expect(hasSecretInUrl('https://example.com/?k=AIzaSyD9a8b7c6d5e4f3g2h1j0k9l8m7n6o5p4')).toBe(true);
    expect(hasSecretInUrl('https://example.com/?k=AKIAIOSFODNN7EXAMPLE')).toBe(true);
    expect(hasSecretInUrl('https://example.com/?k=secret-token-canary', redactor)).toBe(true);
    expect(hasSecretInUrl('https://example.com/?k=secret%2Dtoken%2Dcanary', redactor)).toBe(true);
    expect(hasSecretInUrl('https://example.com/%E0%A4%A?k=secret-token-canary', redactor)).toBe(true);
    expect(hasSecretInUrl('https://example.com/?q=hello+world', redactor)).toBe(false);
  });

  it('catches zero-punctuation keys, overlapping secrets, long shared prefixes and marker overlaps', () => {
    const redactor = new BrowserRedactor();
    const longSharedA = 'SharedPrefix12345678_SecretAlpha';
    const longSharedB = 'SharedPrefix12345678_SecretBeta';
    for (const sec of [longSharedA, longSharedB, 'AABBCCDD', 'CCDDXXYY']) {
      redactor.registerSecret(sec);
    }

    // Zero-punctuation keys (no hyphens/underscores/dots/colons) must always be caught.
    const plainKeys = [
      'AIzaSyD9a8b7c6d5e4f3g2h1j0k9l8m7n6o5p4',
      'AKIAIOSFODNN7EXAMPLE',
      'ASIAIOSFODNN7EXAMPLE',
      'gAAAAABm1234567890abcdefghij1234567890',
      'GR1348941abcdefghij1234567890',
    ];
    for (const key of plainKeys) {
      const out = redactor.redactText(`token ${key} done`);
      expect(out, key).not.toContain(key);
      expect(out, key).toContain(REDACTED_MARKER);
    }

    // Long secrets sharing a >16-char prefix must not false-positive on the prefix alone,
    // yet must still match when the full secret appears after a decoy prefix.
    expect(redactor.containsSecretInUrl('https://example.com/?a=SharedPrefix12345678_NotSecret')).toBe(false);
    expect(
      redactor.containsSecretInUrl(`https://example.com/?a=SharedPrefix12345678_NotSecret&b=${longSharedB}`),
    ).toBe(true);
    expect(redactor.redactText('SharedPrefix12345678_NotSecret stays')).toBe(
      'SharedPrefix12345678_NotSecret stays',
    );
    expect(redactor.redactText(`decoy SharedPrefix12345678_NotSecret real ${longSharedA}`)).toBe(
      `decoy SharedPrefix12345678_NotSecret real ${VAULT_SCRUBBED}`,
    );

    // Overlapping registered secrets follow longest-first then registration-order tie-breaking.
    expect(redactor.redactText('AABBCCDDXXYY')).toBe(`${VAULT_SCRUBBED}XXYY`);
    expect(redactor.redactText('clean prose without secrets')).toBe('clean prose without secrets');

    // Marker-overlap cascade: replacing a long secret introduces VAULT_SCRUBBED, so a shorter
    // secret overlapping VAULT_SCRUBBED must still match and redact.
    const markerRedactor = new BrowserRedactor();
    const markerHead = VAULT_SCRUBBED.slice(0, 4);
    const markerTail = VAULT_SCRUBBED.slice(-3);
    markerRedactor.registerSecret(longSharedA);
    markerRedactor.registerSecret(markerHead);
    markerRedactor.registerSecret(`${markerTail}TAIL`);
    expect(markerRedactor.redactText(`${longSharedA}TAIL`)).not.toContain('TAIL');
    expect(markerRedactor.redactText(longSharedA)).toBe(
      VAULT_SCRUBBED.split(markerHead).join(VAULT_SCRUBBED),
    );
  });
});
