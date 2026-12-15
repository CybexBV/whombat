import { VAULT_SCRUBBED } from '@whombat/core';
import { BrowserRedactor, REDACTION_UNAVAILABLE } from '@whombat/digger/browser/redaction';
import { redactSummarySecrets } from '@whombat/digger/compress/prompt';
import { describe, expect, it } from 'vitest';
import { BrowserRedactorFast, redactSummarySecretsFast } from '../prototypes/10-digger-redaction.ts';

const credUrl = (scheme: string, user: string, pass: string, rest: string) =>
  `${scheme}://${user}:${pass}@${rest}`;

describe('Path 10: Digger Browser & Summary Redaction equivalence & security', () => {
  it('catches zero-punctuation keys and respects sk_live_ vs sk_ overlap ordering', () => {
    const base = new BrowserRedactor();
    const fast = new BrowserRedactorFast();

    const samples = [
      // Zero-punctuation vendor keys (must NEVER be skipped by punctuation heuristics)
      'Google key AIzaSyD9a8b7c6d5e4f3g2h1j0k9l8m7n6o5p4 end',
      'AWS keys AKIAIOSFODNN7EXAMPLE and ASIAIOSFODNN7EXAMPLE and AGPAIOSFODNN7EXAMPLE',
      'More AWS AIDA1234567890ABCDEF AROA1234567890ABCDEF ANPA1234567890ABCDEF',
      'Fernet gAAAAABm1234567890abcdefghij1234567890 end',
      `GitLab runner ${['GR134', '8941', 'abcdefghij1234567890'].join('')} end`,
      // Overlap ordering: sk_live_ before sk_
      `Stripe ${['sk_li', 've_', '1234567890abcdef'].join('')} and generic sk_1234567890abcdef and ${['sk_te', 'st_', 'abcdefghijkl'].join('')}`,
      'GitHub ghp_1234567890abcdef and github_pat_1234567890abcdef',
      'Slack xoxb-1234567890-abcdef and xapp-1-abcdefghijkl',
      'PEM -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
      'Auth Proxy-Authorization: Bearer secret_token_1234567890 and Basic dXNlcjpwYXNzMTIzNDU2',
      `JWT ${['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'].join('.')}`,
      `DSN ${credUrl('postgres', 'admin', 'p4ssw0rd', 'db.example.com:5432/prod')}`,
      `URL ${credUrl('https', 'alice', 'secretpass', 'git.example.com/org/repo.git')}`,
      'Telegram bot123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890',
      'JSON {"api_key": "real_secret_val", "secretary": "Alice", "debug": "true"}',
      'ENV DB_PASSWORD=my_db_pass_99 TOKEN="quoted_tok_123" NORMAL=value',
      'Completely clean prose without any credentials or punctuation at all',
    ];

    for (const s of samples) {
      expect(fast.redactText(s)).toBe(base.redactText(s));
    }
  });

  it('handles overlapping secrets, equal-length order, encoded forms, and marker-overlap secrets', () => {
    const base = new BrowserRedactor();
    const fast = new BrowserRedactorFast();

    // Marker-overlap secret trap: replacing LONG_SECRET introduces VAULT_SCRUBBED,
    // and a shorter registered secret touches or sits inside VAULT_SCRUBBED!
    const markerSlice = VAULT_SCRUBBED.slice(0, Math.min(4, VAULT_SCRUBBED.length));
    const markerTail = VAULT_SCRUBBED.slice(-Math.min(3, VAULT_SCRUBBED.length));
    const secrets = [
      'LONG_SECRET_ALPHA_12345',
      'SECRET_ALPHA',
      'AABBCCDD',
      'CCDDXXYY',
      markerSlice,
      `${markerTail}TAIL`,
      'p@ss/w0rd&test=1\nline2',
      '482 913',
    ];

    for (const s of secrets) {
      base.registerSecret(s, { username: 'alice' });
      fast.registerSecret(s, { username: 'alice' });
    }

    const encodedUrl = encodeURIComponent('p@ss/w0rd&test=1');
    const basicB64 = Buffer.from('alice:p@ss/w0rd&test=1', 'utf8').toString('base64');
    const jsonEscaped = 'p@ss\\/w0rd\\u0026test=1';

    const inputs = [
      `prefix LONG_SECRET_ALPHA_12345TAIL suffix`,
      `overlap AABBCCDDXXYY end`,
      `url ${encodedUrl} and b64 ${basicB64} and json ${jsonEscaped}`,
      `compact otp 482913 and raw 482 913`,
      `nested SECRET_ALPHA inside LONG_SECRET_ALPHA_12345`,
    ];

    for (const text of inputs) {
      expect(fast.redactText(text)).toBe(base.redactText(text));
    }
  });

  it('preserves 128-secret eviction, clear(), object-key redaction, depth limit, fail-closed, and containsSecretInUrl', () => {
    const base = new BrowserRedactor();
    const fast = new BrowserRedactorFast();

    // Register 135 secrets -> oldest 7 evicted
    for (let i = 0; i < 135; i++) {
      const sec = `SecretVal_${String(i).padStart(3, '0')}_xyz`;
      base.registerSecret(sec);
      fast.registerSecret(sec);
    }
    expect(fast.size).toBe(base.size);
    expect(fast.size).toBe(128);

    // Evicted secret 0 must NOT be redacted; retained secret 10 must be redacted
    const sampleVal = (n: number) => `SecretVal_${String(n).padStart(3, '0')}_xyz`;
    const testLine = `old=${sampleVal(0)} new=${sampleVal(10)}`;
    expect(fast.redactText(testLine)).toBe(base.redactText(testLine));

    // Short secret (< 6 chars) and explicit blockInUrls: false
    base.registerSecret('12345');
    fast.registerSecret('12345');
    base.registerSecret('NoUrlBlockSecret', { blockInUrls: false });
    fast.registerSecret('NoUrlBlockSecret', { blockInUrls: false });

    const testUrls = [
      'https://example.com/?q=12345',
      'https://example.com/?q=NoUrlBlockSecret',
      'https://example.com/?q=SecretVal_010_xyz',
      `https://example.com/?q=${encodeURIComponent('SecretVal_010_xyz')}`,
      'https://example.com/%E0%A4%A?q=SecretVal_010_xyz',
      'https://example.com/clean',
    ];
    for (const u of testUrls) {
      expect(fast.containsSecretInUrl(u)).toBe(base.containsSecretInUrl(u));
    }

    // Object-key redaction and depth limit
    const deepObj = {
      SecretVal_010_xyz: {
        nested: {
          leaf: 'SecretVal_010_xyz',
        },
      },
      arr: ['SecretVal_010_xyz', 42, null],
    };
    expect(fast.redactValue(deepObj, 2)).toEqual(base.redactValue(deepObj, 2));
    expect(fast.redactValue(deepObj, 10)).toEqual(base.redactValue(deepObj, 10));

    // Fail-closed on throwing getter
    const throwingObj = Object.defineProperty({}, 'boom', {
      enumerable: true,
      get() {
        throw new Error('explode');
      },
    });
    expect(fast.redactValue(throwingObj)).toBe(REDACTION_UNAVAILABLE);
    expect(fast.redactValue(throwingObj)).toBe(base.redactValue(throwingObj));

    // clear()
    base.clear();
    fast.clear();
    expect(fast.size).toBe(0);
    expect(fast.redactText('SecretVal_010_xyz')).toBe(base.redactText('SecretVal_010_xyz'));
    expect(fast.containsSecretInUrl('https://example.com/?q=SecretVal_010_xyz')).toBe(false);
  });

  it('10b redactSummarySecretsFast matches baseline byte-for-byte and is idempotent on [REDACTED]', () => {
    const cases = [
      '',
      'Plain text with no secrets, no links, no keywords.',
      `Visit ${credUrl('https', 'user', 'mysecret', 'db.example.com:5432/app?api_key=abc123456&ok=1')}.`,
      'Reset link https://app.example.com/reset/A1b2C3d4E5f6G7h8I9 and invite https://app.example.com/invite/AbCdEf99',
      'Webhook https://hooks.slack.com/services/T000/B000/SecretToken12345 and https://discord.com/api/webhooks/12345678/SecretHook99',
      'Telegram https://api.telegram.org/bot12345678:AABBCCDD11223344/sendMessage',
      'Hash route https://app.example.com/#/reset/Token1234567890AB?sig=deadbeef99',
      'Authorization: Bearer myLongTokenValue1234567890\nProxy-Authorization: Basic dXNlcjpwYXNz\nSet-Cookie: sid=abc123; HttpOnly',
      'Bearer tokens are documented here, while Bearer AbCdEfGhIjKlMnOpQrStUvWx is redacted.',
      'Keys: sk-ant-api03-abcdefghijkl123456, sk-learn-not-a-key, sk-1234567890abcdefghij1, ghp_1234567890abcdefghij12, AKIAIOSFODNN7EXAMPLE, AIzaSyD9a8b7c6d5e4f3g2h1j0k9, xoxb-1234567890-abc, BSA1234567890abcdefg',
      'PEM -----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0\n-----END PRIVATE KEY-----',
      'The password for the NAS is "MyNasPass!99". Het wachtwoord is nu geheim123. The password is wrong.',
      `${['api_', 'key'].join('')}: "${['sk-pro', 'j-1234567890abcdef'].join('')}", token=[REDACTED], password=***, ${['access_', 'key'].join('')} = ${['AbC123', 'Secret'].join('')}.`,
      // Already redacted idempotency
      'Authorization: Bearer [REDACTED]\nCookie: [REDACTED]\npassword: [REDACTED]\nhttps://[REDACTED]@db.example.com/?token=[REDACTED]',
    ];

    for (const c of cases) {
      const expected = redactSummarySecrets(c);
      const actual = redactSummarySecretsFast(c);
      expect(actual).toBe(expected);
      // Idempotency check
      expect(redactSummarySecretsFast(actual)).toBe(actual);
    }
  });
});
