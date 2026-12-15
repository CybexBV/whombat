import { VAULT_SCRUBBED } from '@whombat/core';
import { BrowserRedactor, hasSecretInUrl, REDACTION_UNAVAILABLE } from '@whombat/digger/browser/redaction';
import { redactSummarySecrets, redactUrlCredentials } from '@whombat/digger/compress/prompt';
import { describe, expect, it } from 'vitest';
import {
  BrowserRedactorBaseline,
  hasSecretInUrlBaseline,
  redactSummarySecretsBaseline,
  redactUrlCredentialsBaseline,
} from '../baselines/10-digger-redaction-baseline.ts';
import { SeededRng } from '../lib/prng.ts';

const credUrl = (scheme: string, user: string, pass: string, rest: string) =>
  `${scheme}://${user}:${pass}@${rest}`;

describe('Path 10: integrated Digger Browser & Summary Redaction equivalence & security', () => {
  it('catches zero-punctuation keys, URLs, and respects sk_live_ vs sk_ overlap ordering', () => {
    const base = new BrowserRedactorBaseline();
    const prod = new BrowserRedactor();

    const samples = [
      // Zero-punctuation vendor keys (must NEVER be skipped by punctuation heuristics)
      'Google key AIzaSyD9a8b7c6d5e4f3g2h1j0k9l8m7n6o5p4 end',
      'AWS keys AKIAIOSFODNN7EXAMPLE and ASIAIOSFODNN7EXAMPLE and AGPAIOSFODNN7EXAMPLE',
      'More AWS AIDA1234567890ABCDEF AROA1234567890ABCDEF ANPA1234567890ABCDEF',
      'Fernet gAAAAABm1234567890abcdefghij1234567890 end',
      `GitLab runner ${['GR134', '8941', 'abcdefghij1234567890'].join('')} end`,
      // Overlap ordering: sk_live_ before sk_, github_pat_ before ghp_, glc_eyJ before eyJ
      `Stripe ${['sk_li', 've_', '1234567890abcdef'].join('')} and generic sk_1234567890abcdef and ${['sk_te', 'st_', 'abcdefghijkl'].join('')}`,
      'GitHub ghp_1234567890abcdef and github_pat_1234567890abcdef',
      'Slack xoxb-1234567890-abcdef and xapp-1-abcdefghijkl',
      'Grafana glc_eyJ1234567890abcdefghijklmnopqrstuvwxyz== and glsa_1234567890_deadbeef',
      'PEM -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
      'PGP -----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG\n-----END PGP PRIVATE KEY BLOCK-----',
      'Age AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQQ end',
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
      expect(prod.redactText(s)).toBe(base.redactText(s));
    }
  });

  it('handles overlapping secrets, equal-length order, encoded forms, long prefixes, Unicode and marker overlaps', () => {
    const base = new BrowserRedactorBaseline();
    const prod = new BrowserRedactor();

    const markerSlice = VAULT_SCRUBBED.slice(0, Math.min(4, VAULT_SCRUBBED.length));
    const markerTail = VAULT_SCRUBBED.slice(-Math.min(3, VAULT_SCRUBBED.length));
    const secrets = [
      'LONG_SECRET_ALPHA_12345',
      'SECRET_ALPHA',
      'SharedPrefix12345678_AlphaSecret',
      'SharedPrefix12345678_BetaSecret',
      'AABBCCDD',
      'CCDDXXYY',
      markerSlice,
      `${markerTail}TAIL`,
      `WRAP_${VAULT_SCRUBBED}_END`,
      'p@ss/w0rd&test=1\nline2',
      'café_sëcret_ünicode_42',
      '🔑emoji_secret_99',
      '482 913',
    ];

    for (const s of secrets) {
      base.registerSecret(s, { username: 'alice' });
      prod.registerSecret(s, { username: 'alice' });
    }

    const encodedUrl = encodeURIComponent('p@ss/w0rd&test=1');
    const basicB64 = Buffer.from('alice:p@ss/w0rd&test=1', 'utf8').toString('base64');
    const jsonEscaped = 'p@ss\\/w0rd\\u0026test=1';

    const inputs = [
      'prefix LONG_SECRET_ALPHA_12345TAIL suffix',
      'overlap AABBCCDDXXYY end',
      'decoy SharedPrefix12345678_NotASecret and real SharedPrefix12345678_BetaSecret',
      `url ${encodedUrl} and b64 ${basicB64} and json ${jsonEscaped}`,
      'compact otp 482913 and raw 482 913',
      'nested SECRET_ALPHA inside LONG_SECRET_ALPHA_12345',
      'unicode café_sëcret_ünicode_42 and emoji 🔑emoji_secret_99 and clean café text',
    ];

    for (const text of inputs) {
      expect(prod.redactText(text)).toBe(base.redactText(text));
    }

    const urlCases = [
      'https://example.com/?q=SharedPrefix12345678_NotASecret',
      'https://example.com/?q=SharedPrefix12345678_NotASecret&r=SharedPrefix12345678_AlphaSecret',
      `https://example.com/?q=${encodeURIComponent('café_sëcret_ünicode_42')}`,
      'https://example.com/?k=AIzaSyD9a8b7c6d5e4f3g2h1j0k9l8m7n6o5p4',
      'https://example.com/?k=AKIAIOSFODNN7EXAMPLE',
      'https://example.com/?k=sk%2Dlivekey1234567890abcdef',
      'https://example.com/?k=clean-ordinary-query',
    ];
    for (const u of urlCases) {
      expect(prod.containsSecretInUrl(u), u).toBe(base.containsSecretInUrl(u));
      expect(hasSecretInUrl(u, prod), u).toBe(hasSecretInUrlBaseline(u, base));
      expect(hasSecretInUrl(u), `no-redactor ${u}`).toBe(hasSecretInUrlBaseline(u));
    }

    // Many long multi-encoding secrets exceeding the 8192-state AC budget (adaptive prefix cap):
    // must still match baseline identically on decoys, real secrets, and URLs.
    const bigBase = new BrowserRedactorBaseline();
    const bigProd = new BrowserRedactor();
    const bigSecrets = Array.from(
      { length: 128 },
      (_, i) => `BigPfx_${String(i).padStart(3, '0')}_<a/b&c>é_${'X'.repeat(30)}_${i}`,
    );
    for (const s of bigSecrets) {
      bigBase.registerSecret(s, { username: 'bob' });
      bigProd.registerSecret(s, { username: 'bob' });
    }
    const bigSamples = [
      'BigPfx_042_NotTheRealSecret',
      `before ${bigSecrets[42]} after`,
      `json ${bigSecrets[99]?.replace(/\//g, '\\/').replace('<', '\\u003c')}`,
      'ordinary page text without any secret',
    ];
    for (const sample of bigSamples) {
      expect(bigProd.redactText(sample)).toBe(bigBase.redactText(sample));
    }
    expect(bigProd.containsSecretInUrl('https://example.com/?q=BigPfx_042_NotTheRealSecret')).toBe(false);
    expect(bigProd.containsSecretInUrl(`https://example.com/?q=${bigSecrets[42]}`)).toBe(true);
  });

  it('matches baseline on clean and sensitive 400-node AX pages, 128-secret eviction, depth cap and fail-closed', () => {
    const base = new BrowserRedactorBaseline();
    const prod = new BrowserRedactor();
    const rng = new SeededRng(0x10cafe);

    // Register 135 secrets (including long secrets exercising prefix bounds) -> oldest 7 evicted
    const retainedSecrets: string[] = [];
    for (let i = 0; i < 135; i++) {
      const sec = `SecretVal_${String(i).padStart(3, '0')}_${rng.hex(16)}`;
      base.registerSecret(sec);
      prod.registerSecret(sec);
      if (i >= 7) retainedSecrets.push(sec);
    }
    expect(prod.size).toBe(base.size);
    expect(prod.size).toBe(128);

    // Clean 400-node AX page: zero modifications and exact parity with baseline
    const cleanPage = Array.from({ length: 400 }, (_, i) => ({
      role: i % 2 === 0 ? 'button' : 'link',
      name: `Workspace item ${i} on service-${i % 12}.example.com (healthy, 12ms)`,
      value: `item-${i}`,
      href: `https://app.example.com/items/${i}`,
    }));
    const cleanOut = prod.redactValue(cleanPage);
    expect(cleanOut).toEqual(base.redactValue(cleanPage));
    expect(cleanOut).toEqual(cleanPage);

    // Sensitive 400-node AX page: secrets in values, names, URLs and object keys
    const sensitivePage = cleanPage.map((node, i) => {
      if (i % 30 === 3) {
        return {
          ...node,
          name: `Contains ${retainedSecrets[i % retainedSecrets.length]} and AKIAIOSFODNN7EXAMPLE`,
        };
      }
      if (i % 30 === 11) {
        return {
          ...node,
          value: `AIzaSyD9a8b7c6d5e4f3g2h1j0k9l8m7n6o5p4 ${credUrl('postgres', 'admin', 'dbpass99', 'db.example.com/app')}`,
        };
      }
      if (i % 30 === 21) {
        const keyField = ['"api_', 'key"'].join('');
        const keyVal = ['opaque-', 'secret-1234'].join('');
        return {
          ...node,
          [`key_${retainedSecrets[0]}`]: `{${keyField}: "${keyVal}"} Authorization: Bearer tok1234567890abcdef`,
        };
      }
      return node;
    });
    expect(prod.redactValue(sensitivePage)).toEqual(base.redactValue(sensitivePage));

    // Short secret (< 6 chars) and explicit blockInUrls: false
    base.registerSecret('12345');
    prod.registerSecret('12345');
    base.registerSecret('NoUrlBlockSecret', { blockInUrls: false });
    prod.registerSecret('NoUrlBlockSecret', { blockInUrls: false });

    const testUrls = [
      'https://example.com/?q=12345',
      'https://example.com/?q=NoUrlBlockSecret',
      `https://example.com/?q=${retainedSecrets[3]}`,
      `https://example.com/?q=${encodeURIComponent(retainedSecrets[3] as string)}`,
      `https://example.com/%E0%A4%A?q=${retainedSecrets[3]}`,
      'https://example.com/clean',
    ];
    for (const u of testUrls) {
      expect(prod.containsSecretInUrl(u)).toBe(base.containsSecretInUrl(u));
      expect(hasSecretInUrl(u, prod)).toBe(hasSecretInUrlBaseline(u, base));
    }

    // Object-key redaction and depth limit
    const deepObj = {
      [retainedSecrets[3] as string]: {
        nested: {
          leaf: retainedSecrets[3],
        },
      },
      arr: [retainedSecrets[3], 42, null],
    };
    expect(prod.redactValue(deepObj, 2)).toEqual(base.redactValue(deepObj, 2));
    expect(prod.redactValue(deepObj, 10)).toEqual(base.redactValue(deepObj, 10));

    // Fail-closed on throwing getter
    const throwingObj = Object.defineProperty({}, 'boom', {
      enumerable: true,
      get() {
        throw new Error('explode');
      },
    });
    expect(prod.redactValue(throwingObj)).toBe(REDACTION_UNAVAILABLE);
    expect(prod.redactValue(throwingObj)).toBe(base.redactValue(throwingObj));

    // clear()
    base.clear();
    prod.clear();
    expect(prod.size).toBe(0);
    expect(prod.redactText(retainedSecrets[3] as string)).toBe(base.redactText(retainedSecrets[3] as string));
    expect(prod.containsSecretInUrl(`https://example.com/?q=${retainedSecrets[3]}`)).toBe(false);
  });

  it('integrated redactSummarySecrets and redactUrlCredentials match baseline byte-for-byte and stay idempotent', () => {
    const cases = [
      '',
      'Plain text with no secrets, no links, no keywords.',
      `Visit ${credUrl('https', 'user', 'mysecret', 'db.example.com:5432/app?api_key=abc123456&ok=1')}.`,
      'Reset link https://app.example.com/reset/A1b2C3d4E5f6G7h8I9 and invite https://app.example.com/invite/AbCdEf99',
      'Webhook https://hooks.slack.com/services/T000/B000/SecretToken12345 and https://discord.com/api/webhooks/12345678/SecretHook99',
      'Telegram https://api.telegram.org/bot12345678:AABBCCDD11223344/sendMessage',
      'Hash route https://app.example.com/#/reset/Token1234567890AB?sig=deadbeef99',
      // Edge cases for fast URL scanner: Unicode whitespace, invalid/long schemes, underscore prefix, nested URLs
      `Unicode space ${credUrl('https', 'u', 'p', 'example.com/a')}\u00A0after and a://skip and foo_${credUrl('https', 'u', 'p', 'example.com/')}`,
      `${credUrl('a'.repeat(40), 'user', 'pass', 'example.com/')} and ${'1'.repeat(32)}.${credUrl('https', 'user', 'pass', 'example.com/')}`,
      `Nested https://app.example.com/cb?next=${credUrl('https', 'user', 'pass', 'other.example.com/x')}&token=secret999`,
      `Empty tail http:// and then ${credUrl('https', 'user', 'pass', 'example.com/ok')}`,
      'Authorization: Bearer myLongTokenValue1234567890\nProxy-Authorization: Basic dXNlcjpwYXNz\nSet-Cookie: sid=abc123; HttpOnly',
      'PROXY-AUTHORIZATION: secretHdr99\nCOOKIE: sid=xyz789\nBEARER AbCdEfGhIjKlMnOpQrStUvWx\nBASIC dXNlcjpwYXNz',
      'Bearer tokens are documented here, while Bearer AbCdEfGhIjKlMnOpQrStUvWx is redacted.',
      'Keys: sk-ant-api03-abcdefghijkl123456, sk-ANT-1234567890abcdefghij, sk-learn-not-a-key, sk-1234567890abcdefghij1, ghp_1234567890abcdefghij12, github_pat_1234567890abcdefghij12, AKIAIOSFODNN7EXAMPLE, ASIAIOSFODNN7EXAMPLE, AIzaSyD9a8b7c6d5e4f3g2h1j0k9, xoxb-1234567890-abc, BSA1234567890abcdefg',
      'PEM -----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0\n-----END PRIVATE KEY-----',
      ...['sk', 'sk-proj', 'SK', 'xoxb', 'XOXB'].map(
        (prefix) =>
          `${prefix}${'-'.repeat(5)}BEGIN RSA PRIVATE KEY${'-'.repeat(5)}\nMIIEFAKEBODY\n${'-'.repeat(5)}END RSA PRIVATE KEY${'-'.repeat(5)}`,
      ),
      'The password for the NAS is "MyNasPass!99". Het wachtwoord is nu geheim123. The password is wrong.',
      'Boundary checks: my_password: MySecret99, apassword: stays123, secret_token_extra: RealTok99, password is "$SECRET_TOKEN" then token: NextTok88.',
      `${['api_', 'key'].join('')}: "${['sk-pro', 'j-1234567890abcdef'].join('')}", token=[REDACTED], password=***, ${['access_', 'key'].join('')} = ${['AbC123', 'Secret'].join('')}.`,
      // Already redacted idempotency
      'Authorization: Bearer [REDACTED]\nCookie: [REDACTED]\npassword: [REDACTED]\nhttps://[REDACTED]@db.example.com/?token=[REDACTED]',
    ];

    for (const c of cases) {
      expect(redactUrlCredentials(c), `url: ${c}`).toBe(redactUrlCredentialsBaseline(c));
      const expected = redactSummarySecretsBaseline(c);
      const actual = redactSummarySecrets(c);
      expect(actual, `summary: ${c}`).toBe(expected);
      expect(redactSummarySecrets(actual), `idempotent: ${c}`).toBe(actual);
    }
  });
});
