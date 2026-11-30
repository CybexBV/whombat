import { describe, expect, it } from 'vitest';
import { BrowserRedactor } from './redaction.js';
import {
  checkExpressionUrlLiterals,
  checkUrlSafety,
  type HostResolver,
  isAlwaysBlockedIp,
  isNonPublicIp,
  normalizeOrigin,
  siteAllows,
} from './url-safety.js';

function fakeResolver(records: Record<string, string[]>): HostResolver {
  return async (hostname) => {
    const ips = records[hostname];
    if (!ips) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    return ips;
  };
}

const PUBLIC_DNS = fakeResolver({
  'example.com': ['93.184.216.34'],
  'sub.example.com': ['93.184.216.34'],
  'other.example.org': ['93.184.216.35'],
  'rebind-loopback.example': ['127.0.0.1'],
  'rebind-lan.example': ['10.100.0.42'],
  'rebind-meta.example': ['169.254.169.254'],
  'rebind-v6-meta.example': ['::ffff:169.254.169.254'],
  'rebind-v6-translated-meta.example': ['::ffff:0:169.254.169.254'],
  'rebind-cgnat.example': ['100.64.1.10'],
});

describe('URL safety checks', () => {
  it('allows about:blank and valid public http/https URLs', async () => {
    expect(await checkUrlSafety('about:blank', { sites: null, resolveHost: PUBLIC_DNS })).toBeNull();
    expect(
      await checkUrlSafety('about:blank', { sites: ['example.com'], resolveHost: PUBLIC_DNS }),
    ).toBeNull();
    expect(
      await checkUrlSafety('https://example.com/docs?q=1', { sites: null, resolveHost: PUBLIC_DNS }),
    ).toBeNull();
    expect(
      await checkUrlSafety('http://sub.example.com/', { sites: null, resolveHost: PUBLIC_DNS }),
    ).toBeNull();
  });

  it('rejects non-http(s) schemes and malformed URLs', async () => {
    for (const bad of [
      '',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'chrome://settings',
      'devtools://devtools/bundled/inspector.html',
      'ftp://example.com/file',
      'http:example.com',
      'https:/example.com',
    ]) {
      const reason = await checkUrlSafety(bad, { sites: null, resolveHost: PUBLIC_DNS });
      expect(reason, bad).not.toBeNull();
    }
  });

  it('rejects parser-differential authority tricks', async () => {
    for (const bad of [
      'http://127.0.0.1\\@example.com/',
      'https://example.com\r\n/evil',
      'https://user:pass@example.com/',
      'http://%31%32%37.0.0.1/',
    ]) {
      const reason = await checkUrlSafety(bad, { sites: null, resolveHost: PUBLIC_DNS });
      expect(reason, bad).not.toBeNull();
    }
  });

  it('always blocks cloud metadata endpoints even when allowPrivateUrls is true', async () => {
    const metadataUrls = [
      'http://169.254.169.254/latest/meta-data/',
      'http://169.254.170.2/v2/credentials',
      'http://169.254.169.253/',
      'http://169.254.10.20/',
      'http://100.100.100.200/latest/meta-data/',
      'http://168.63.129.16/machine',
      'http://[fd00:ec2::254]/latest/meta-data/',
      'http://[::ffff:169.254.169.254]/latest/meta-data/',
      'http://[::ffff:0:169.254.169.254]/latest/meta-data/',
      'http://0xa9fea9fe/latest/meta-data/',
      'http://169.254.169.254。/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://metadata.goog/',
      'https://rebind-meta.example/',
      'https://rebind-v6-meta.example/',
      'https://rebind-v6-translated-meta.example/',
    ];
    for (const url of metadataUrls) {
      const strict = await checkUrlSafety(url, {
        sites: null,
        allowPrivateUrls: false,
        resolveHost: PUBLIC_DNS,
      });
      const relaxed = await checkUrlSafety(url, {
        sites: null,
        allowPrivateUrls: true,
        resolveHost: PUBLIC_DNS,
      });
      expect(strict, `strict ${url}`).toMatch(/metadata|Blocked/i);
      expect(relaxed, `relaxed ${url}`).toMatch(/metadata|Blocked/i);
    }
  });

  it('blocks private, loopback, CGNAT, and internal addresses unless allowPrivateUrls is explicitly true', async () => {
    const privateUrls = [
      'http://127.0.0.1:8080/',
      'http://localhost:3000/',
      'http://app.localhost/',
      'http://[::1]:4400/',
      'http://10.100.0.10/',
      'http://172.16.5.4/',
      'http://192.168.1.1/',
      'http://100.64.0.5/',
      'http://[fc00::1]/',
      'http://[fe80::1]/',
      'http://0.0.0.0/',
      'http://0x7f000001/',
      'http://2130706433/',
      'http://0177.0.0.1/',
      'http://127.1/',
      'http://printer.local/',
      'http://router.lan/',
      'http://service.internal/',
      'https://rebind-loopback.example/',
      'https://rebind-lan.example/',
      'https://rebind-cgnat.example/',
    ];
    for (const url of privateUrls) {
      const blocked = await checkUrlSafety(url, { sites: null, resolveHost: PUBLIC_DNS });
      expect(blocked, `default should block ${url}`).not.toBeNull();
    }

    // Normal Whombat pod turns set allowPrivateUrls: true (Chromium sits behind commands' egress wall).
    expect(
      await checkUrlSafety('http://127.0.0.1:8080/', {
        sites: null,
        allowPrivateUrls: true,
        resolveHost: PUBLIC_DNS,
      }),
    ).toBeNull();
    expect(
      await checkUrlSafety('http://10.100.0.10/', {
        sites: null,
        allowPrivateUrls: true,
        resolveHost: PUBLIC_DNS,
      }),
    ).toBeNull();
  });

  it('enforces the allowed sites list (including subdomains) and never allows private addresses with sites', async () => {
    const opts = { sites: ['example.com'], allowPrivateUrls: true, resolveHost: PUBLIC_DNS };
    expect(await checkUrlSafety('https://example.com/login', opts)).toBeNull();
    expect(await checkUrlSafety('https://sub.example.com/page', opts)).toBeNull();
    expect(await checkUrlSafety('https://other.example.org/', opts)).toMatch(/only allows/i);
    expect(await checkUrlSafety('https://notexample.com/', opts)).toMatch(/only allows/i);
    expect(await checkUrlSafety('http://127.0.0.1:8080/', opts)).not.toBeNull();
    expect(await checkUrlSafety('http://localhost/', opts)).not.toBeNull();

    // Empty sites list fails closed for all http(s) URLs.
    expect(await checkUrlSafety('https://example.com/', { sites: [], resolveHost: PUBLIC_DNS })).toMatch(
      /no sites/i,
    );

    // DNS rebinding on an allowed domain is still blocked when sites is set.
    const rebindSites = fakeResolver({ 'example.com': ['127.0.0.1'] });
    expect(
      await checkUrlSafety('https://example.com/', {
        sites: ['example.com'],
        allowPrivateUrls: true,
        resolveHost: rebindSites,
      }),
    ).toMatch(/private/i);
  });

  it('refuses URLs carrying API keys or registered Vault/turn secrets (raw and percent-encoded)', async () => {
    const redactor = new BrowserRedactor(['turn-secret-canary-99']);
    redactor.registerSecret('VaultPass!42', { blockInUrls: true });

    expect(
      await checkUrlSafety('https://example.com/?k=sk-livekey1234567890abcdef', {
        sites: null,
        resolveHost: PUBLIC_DNS,
      }),
    ).toMatch(/secret|API key/i);
    expect(
      await checkUrlSafety('https://example.com/?k=sk%2Dlivekey1234567890abcdef', {
        sites: null,
        resolveHost: PUBLIC_DNS,
      }),
    ).toMatch(/secret|API key/i);
    expect(
      await checkUrlSafety('https://example.com/?pw=VaultPass%2142', {
        sites: null,
        redactor,
        resolveHost: PUBLIC_DNS,
      }),
    ).toMatch(/secret|API key/i);
    expect(
      await checkUrlSafety('https://example.com/?t=turn-secret-canary-99', {
        sites: null,
        allowPrivateUrls: true,
        redactor,
        resolveHost: PUBLIC_DNS,
      }),
    ).toMatch(/secret|API key/i);
  });

  it('handles DNS resolution failures cleanly with and without a configured proxy', async () => {
    const unresolvable = fakeResolver({});
    expect(
      await checkUrlSafety('https://unknown.example.com/', {
        sites: null,
        resolveHost: unresolvable,
        env: {},
      }),
    ).toMatch(/resolve/i);

    // With an egress proxy configured, hostname DNS is delegated to the proxy.
    expect(
      await checkUrlSafety('https://unknown.example.com/', {
        sites: null,
        resolveHost: unresolvable,
        env: { HTTPS_PROXY: 'http://127.0.0.1:47102' },
      }),
    ).toBeNull();
  });

  it('scans JavaScript expression URL literals for metadata and private addresses without DNS on comments', async () => {
    let dnsCalls = 0;
    const countingResolver: HostResolver = async (host) => {
      dnsCalls += 1;
      return PUBLIC_DNS(host);
    };

    // Regular JS comment `//TODO` must not trigger a DNS lookup or be blocked.
    expect(
      await checkExpressionUrlLiterals('//TODO inspect title\ndocument.title', {
        sites: null,
        resolveHost: countingResolver,
      }),
    ).toBeNull();
    expect(dnsCalls).toBe(0);

    // Cloud metadata literals (both http and scheme-relative) are always blocked.
    expect(
      await checkExpressionUrlLiterals("fetch('http://169.254.169.254/latest/meta-data/')", {
        sites: null,
        allowPrivateUrls: true,
        resolveHost: countingResolver,
      }),
    ).toMatch(/metadata/i);
    expect(
      await checkExpressionUrlLiterals("fetch('//169.254.169.254/latest/')", {
        sites: null,
        allowPrivateUrls: true,
        resolveHost: countingResolver,
      }),
    ).toMatch(/metadata/i);

    // Private literals blocked when allowPrivateUrls is false.
    expect(
      await checkExpressionUrlLiterals("fetch('http://127.0.0.1:8080/admin')", {
        sites: null,
        allowPrivateUrls: false,
        resolveHost: countingResolver,
      }),
    ).toMatch(/private/i);
  });

  it('exposes helper predicates accurately', () => {
    expect(isAlwaysBlockedIp('169.254.169.254')).toBe(true);
    expect(isAlwaysBlockedIp('::ffff:169.254.169.254')).toBe(true);
    expect(isAlwaysBlockedIp('::ffff:0:169.254.169.254')).toBe(true);
    expect(isAlwaysBlockedIp('100.100.100.200')).toBe(true);
    expect(isAlwaysBlockedIp('93.184.216.34')).toBe(false);

    expect(isNonPublicIp('127.0.0.1')).toBe(true);
    expect(isNonPublicIp('10.100.0.1')).toBe(true);
    expect(isNonPublicIp('93.184.216.34')).toBe(false);

    expect(siteAllows('https://api.example.com/v1', ['example.com'])).toBe(true);
    expect(siteAllows('https://badexample.com/', ['example.com'])).toBe(false);
    expect(normalizeOrigin('https://Example.COM:443/login?a=1')).toBe('https://example.com');
    expect(normalizeOrigin('about:blank')).toBeNull();
  });
});
