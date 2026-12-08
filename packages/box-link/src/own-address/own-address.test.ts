import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  OwnAddressCertResponse,
  OwnAddressCtResponse,
  OwnAddressStateResponse,
} from '@whombat/control-contracts/local';
import { describe, expect, it } from 'vitest';
import {
  coversHost,
  foreignCertificates,
  OWN_ADDRESS_SOON_FOR_MS,
  OWN_ADDRESS_SOON_POLL_MS,
  OWN_ADDRESS_WAITING_POLL_MS,
  OwnAddressCertManager,
  ownAddressReadDue,
  spkiSha256,
  summaryFailure,
  UNCHECKED_AFTER_MS,
  uncheckedSince,
  verifyOwnAddressCert,
} from './index';

/** A self-signed certificate valid from now for 90 days, naming `sanHost` (default `host`) as its only DNS name. */
function generateTestCert(
  host: string,
  sanHost = host,
): { keyPem: string; certPem: string; spki: string; validFrom: Date } {
  const dir = mkdtempSync(join(tmpdir(), 'wb-own-cert-'));
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '90',
      '-subj',
      `/CN=${host}`,
      '-addext',
      `subjectAltName=DNS:${sanHost}`,
    ],
    { stdio: 'ignore' },
  );
  const keyPem = readFileSync(keyPath, 'utf8');
  const certPem = readFileSync(certPath, 'utf8');
  return {
    keyPem,
    certPem,
    spki: spkiSha256(certPem),
    validFrom: new X509Certificate(certPem).validFromDate,
  };
}

const HOST = 'maple-otter-river.dev.whombat.app';
const OLD_HOST = 'cedar-fox-lake.dev.whombat.app';

const ctCert = (spki: string, dnsNames: string[], notAfter = '2099-01-01T00:00:00Z') => ({
  id: '1',
  spkiSha256: spki,
  dnsNames,
  notBefore: '2026-11-01T00:00:00Z',
  notAfter,
  issuer: 'R11',
});

describe('CT foreign certificate checks', () => {
  it('matches the host, subdomains, and the exact zone wildcard only', () => {
    expect(coversHost(HOST, HOST)).toBe(true);
    expect(coversHost(`sub.${HOST}`, HOST)).toBe(true);
    expect(coversHost('*.dev.whombat.app', HOST)).toBe(true);
    expect(coversHost('*.whombat.app', HOST)).toBe(false);
    expect(coversHost('other.dev.whombat.app', HOST)).toBe(false);
  });

  it('reports foreign certificates not in own keys, deduplicated by key keeping latest notAfter', () => {
    const own = new Set(['a'.repeat(64)]);
    const found = foreignCertificates({
      hosts: [HOST],
      own,
      at: Date.parse('2026-11-20T00:00:00Z'),
      certs: [
        ctCert('a'.repeat(64), [HOST]),
        ctCert('b'.repeat(64), [HOST], '2027-01-01T00:00:00Z'),
        ctCert('b'.repeat(64), [`x.${HOST}`], '2028-01-01T00:00:00Z'),
      ],
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ spkiSha256: 'b'.repeat(64), notAfter: '2028-01-01T00:00:00Z' });
  });

  it('flags unchecked CT after two days', () => {
    const now = new Date('2026-11-20T12:00:00Z');
    const recent = new Date(now.getTime() - UNCHECKED_AFTER_MS + 1000).toISOString();
    const stale = new Date(now.getTime() - UNCHECKED_AFTER_MS).toISOString();
    expect(uncheckedSince({ lastFreshAt: recent, checkingSince: '2026-01-01T00:00:00Z' }, now)).toBeNull();
    expect(uncheckedSince({ lastFreshAt: stale, checkingSince: '2026-01-01T00:00:00Z' }, now)).toBe(stale);
  });
});

describe('certificate verification and poll pacing', () => {
  it('verifies cert host and SPKI SHA-256 and rejects mismatches', () => {
    const { keyPem, certPem, spki } = generateTestCert(HOST);
    const pair: OwnAddressCertResponse = {
      v: 1,
      host: HOST,
      serial: 'ser-1',
      spkiSha256: spki,
      notBefore: '2026-11-01T00:00:00Z',
      notAfter: '2027-02-01T00:00:00Z',
      certPem,
      keyPem,
    };
    const served = verifyOwnAddressCert(pair, HOST);
    expect(served.host).toBe(HOST);
    expect(served.spkiSha256).toBe(spki);
    // The window comes from the certificate, not from the dates the manager names.
    const x509 = new X509Certificate(certPem);
    expect(served.notBefore).toEqual(x509.validFromDate);
    expect(served.notAfter).toEqual(x509.validToDate);
    expect(() => verifyOwnAddressCert(pair, OLD_HOST)).toThrow(/another host/);
    expect(() => verifyOwnAddressCert({ ...pair, spkiSha256: '0'.repeat(64) }, HOST)).toThrow(/key/);
    // Host names match case-insensitively, as a browser matches them.
    const upper = HOST.toUpperCase();
    expect(verifyOwnAddressCert({ ...pair, host: upper }, upper).host).toBe(upper);
  });

  it('rejects a certificate whose names don’t include the host, even when the manager says it does', () => {
    const other = generateTestCert(HOST, OLD_HOST);
    const pair: OwnAddressCertResponse = {
      v: 1,
      host: HOST,
      serial: 'ser-2',
      spkiSha256: other.spki,
      notBefore: '2026-11-01T00:00:00Z',
      notAfter: '2027-02-01T00:00:00Z',
      certPem: other.certPem,
      keyPem: other.keyPem,
    };
    expect(() => verifyOwnAddressCert(pair, HOST)).toThrow(/doesn’t name this host/);
    // Only the subject alternative names count: a common name for the host is not enough.
    const cnOnly = generateTestCert(HOST, `www.${HOST}`);
    expect(() =>
      verifyOwnAddressCert(
        { ...pair, spkiSha256: cnOnly.spki, certPem: cnOnly.certPem, keyPem: cnOnly.keyPem },
        HOST,
      ),
    ).toThrow(/doesn’t name this host/);
  });

  it('paces polls quickly during initial wait, slower while renewing, and validates failure summaries', () => {
    const t0 = 1_790_000_000_000;
    expect(
      ownAddressReadDue({
        at: t0 + OWN_ADDRESS_SOON_POLL_MS,
        lastPollAt: t0,
        soonUntil: t0 + OWN_ADDRESS_SOON_FOR_MS,
        waiting: true,
        renewing: false,
      }),
    ).toBe(true);
    expect(
      ownAddressReadDue({
        at: t0 + OWN_ADDRESS_WAITING_POLL_MS - 1,
        lastPollAt: t0,
        soonUntil: t0,
        waiting: true,
        renewing: false,
      }),
    ).toBe(false);
    expect(
      summaryFailure({ state: 'failing', error: 'rate_limited', nextAttemptAt: '2026-11-22T14:05:00Z' }),
    ).toEqual({ reason: 'rate_limited', retryAt: '2026-11-22T14:05:00.000Z' });
    expect(summaryFailure({ state: 'idle' })).toBeUndefined();
  });
});

describe('OwnAddressCertManager', () => {
  it('loads current and leaving certificates, updates accepts(), and flags foreign CT certificates', async () => {
    const current = generateTestCert(HOST);
    const leaving = generateTestCert(OLD_HOST);
    // The generated certificates are valid from now: the fake clock starts just after.
    const start = Date.now() + 60_000;
    let now = new Date(start);
    const state: OwnAddressStateResponse = {
      v: 1,
      enabled: true,
      label: 'maple-otter-river',
      host: HOST,
      cert: {
        serial: 'ser-cur',
        spkiSha256: current.spki,
        notBefore: '2026-11-01T00:00:00Z',
        notAfter: '2027-02-01T00:00:00Z',
      },
      leaving: {
        label: 'cedar-fox-lake',
        host: OLD_HOST,
        until: new Date(start + 14 * 86_400_000).toISOString(),
      },
      acme: { state: 'idle' },
    };
    const ct: OwnAddressCtResponse = {
      v: 1,
      source: 'certspotter',
      checkingSince: '2026-11-01T00:00:00Z',
      lastFreshAt: new Date(start).toISOString(),
      missed: [],
      ordered: [],
      certs: [ctCert(current.spki, [HOST]), ctCert('f'.repeat(64), [HOST], '2027-03-01T00:00:00Z')],
    };

    const foreignSeen: string[] = [];
    let hostChanges = 0;
    const mgr = new OwnAddressCertManager({
      timers: false,
      clock: () => now,
      manager: {
        ownAddressState: async () => state,
        ownAddressCert: async (host) =>
          host === OLD_HOST
            ? {
                v: 1,
                host: OLD_HOST,
                serial: 'ser-old',
                spkiSha256: leaving.spki,
                notBefore: '2026-10-01T00:00:00Z',
                notAfter: '2027-01-01T00:00:00Z',
                certPem: leaving.certPem,
                keyPem: leaving.keyPem,
              }
            : {
                v: 1,
                host: HOST,
                serial: 'ser-cur',
                spkiSha256: current.spki,
                notBefore: '2026-11-01T00:00:00Z',
                notAfter: '2027-02-01T00:00:00Z',
                certPem: current.certPem,
                keyPem: current.keyPem,
              },
        ownAddressCt: async () => ct,
      },
    });
    mgr.onForeign = (found) => foreignSeen.push(...found.map((f) => f.spkiSha256));
    mgr.onHosts = () => {
      hostChanges += 1;
    };

    await mgr.start();
    expect(mgr.ready()).toBe(true);
    expect(mgr.serving()).toBe(true);
    expect(mgr.accepts()).toEqual(['web', 'acme']);
    expect(mgr.webHosts()).toEqual([HOST, OLD_HOST]);
    expect(mgr.contextFor(HOST)).not.toBeNull();
    expect(mgr.contextFor(OLD_HOST)).not.toBeNull();
    expect(foreignSeen).toEqual(['f'.repeat(64)]);
    expect(mgr.alert()).toEqual({ kind: 'own_address_foreign', since: now.toISOString() });
    expect(mgr.summary()?.state).toBe('ready');

    // Past the leaving host's deadline, only the current host remains served.
    now = new Date(start + 19 * 86_400_000);
    mgr.checkHosts();
    expect(mgr.webHosts()).toEqual([HOST]);
    expect(mgr.contextFor(OLD_HOST)).toBeNull();
    expect(hostChanges).toBe(1);
    expect(mgr.contextFor(HOST)).not.toBeNull();

    // A certificate before its own start date isn't served: a browser would refuse it.
    now = new Date(current.validFrom.getTime() - 3_600_000);
    expect(mgr.contextFor(HOST)).toBeNull();
    mgr.stop();
  });
});
