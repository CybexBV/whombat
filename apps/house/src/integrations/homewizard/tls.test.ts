import { X509Certificate } from 'node:crypto';
import { getEventListeners } from 'node:events';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { fakeContext } from '../testing.js';
import {
  certIdMatchesDevice,
  expectedDeviceCertId,
  HOMEWIZARD_CA_CERT_PEM,
  HomeWizardTlsError,
  isTlsVerificationError,
  isValidHomeWizardCertId,
  serialFromCertId,
  verifyHomeWizardPeerIdentity,
} from './tls.js';
import { defaultHomeWizardTransport } from './transport.js';

// Synthetic EC P-256 test-only CA and leaf certificates (valid 2020–2099) for loopback TLS verification tests.
const TEST_CA_CERT = `-----BEGIN CERTIFICATE-----
MIIBfzCCASagAwIBAgIUT7YYRH66vDJjq/49LOyWGftUFVAwCgYIKoZIzj0EAwIw
HTEbMBkGA1UEAwwSVGVzdCBIb21lV2l6YXJkIENBMCAXDTIwMDEwMTAwMDAwMFoY
DzIwOTkxMjMxMjM1OTU5WjAdMRswGQYDVQQDDBJUZXN0IEhvbWVXaXphcmQgQ0Ew
WTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQ8/aQ5W5BRRE9cAEfINoebjkgq2cid
KsvOhOSKllHgkIT4oF0LtMMtRC0pKU8ALybQFqatZLX9oPAb7E1NIYG2o0IwQDAP
BgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBBjAdBgNVHQ4EFgQUJagKmXCc
yTSjn+U/naioGpes4i8wCgYIKoZIzj0EAwIDRwAwRAIgRIjvfcTKchs3HN3csAAQ
YyiKacoc4SO3q6adHWN0AgACIHsuDdD3Yhr9FbCqLFTausJgiXNiJkEkEB0nSC3K
5M3l
-----END CERTIFICATE-----`;

const TEST_GOOD_KEY = `-----BEGIN EC PRIVATE KEY-----
MHcCAQEEIA1aOAGeNOSN1G8y7a9ojWUh+vzZRVHaByHMSJRxLipnoAoGCCqGSM49
AwEHoUQDQgAERWZRdVRg5Xqe6Tz8Iz/FXHuNFQPIb8r6mjrSVAQCtLqW98kdgpt9
hjMW6brse7CodR+azetVJE3yrQFLQjaYMQ==
-----END EC PRIVATE KEY-----`;

const TEST_GOOD_CERT = `-----BEGIN CERTIFICATE-----
MIIBjDCCATOgAwIBAgIUNPgVAH289cgGn22XKCD+ETW95LQwCgYIKoZIzj0EAwIw
HTEbMBkGA1UEAwwSVGVzdCBIb21lV2l6YXJkIENBMCAXDTIwMDEwMTAwMDAwMFoY
DzIwOTkxMjMxMjM1OTU5WjAqMSgwJgYDVQQDDB9hcHBsaWFuY2UvcDFkb25nbGUv
NWMyZmFmYWFiYmNjMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAERWZRdVRg5Xqe
6Tz8Iz/FXHuNFQPIb8r6mjrSVAQCtLqW98kdgpt9hjMW6brse7CodR+azetVJE3y
rQFLQjaYMaNCMEAwHQYDVR0OBBYEFO2OefvXJ8TZdvTYmflF+ebqQOQ3MB8GA1Ud
IwQYMBaAFCWoCplwnMk0o5/lP52oqBqXrOIvMAoGCCqGSM49BAMCA0cAMEQCIACg
guT7PgBOTvKiZCr6kxdt5UPJ8OuIzLZqJWO8xfgUAiAhuHgg30NIhn1ad+VFlf9j
8zbFTygXEh5S2OjrUdIjAA==
-----END CERTIFICATE-----`;

const TEST_WRONG_CN_KEY = `-----BEGIN EC PRIVATE KEY-----
MHcCAQEEICrMNMyTsL9ZEfQaewilQPlr/sbsW6vMHqsW7+p2GOwvoAoGCCqGSM49
AwEHoUQDQgAEiW/51jOTX2RkKngjF+p4BpngZ2Rto1LizMoJGs+41O1fnvSG/kx8
Sn7YOWDyi4vuUiAYQIGBziuza6pgMcy6jg==
-----END EC PRIVATE KEY-----`;

const TEST_WRONG_CN_CERT = `-----BEGIN CERTIFICATE-----
MIIBjDCCATOgAwIBAgIUNPgVAH289cgGn22XKCD+ETW95LUwCgYIKoZIzj0EAwIw
HTEbMBkGA1UEAwwSVGVzdCBIb21lV2l6YXJkIENBMCAXDTIwMDEwMTAwMDAwMFoY
DzIwOTkxMjMxMjM1OTU5WjAqMSgwJgYDVQQDDB9hcHBsaWFuY2UvcDFkb25nbGUv
MDAxMTIyMzM0NDU1MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEiW/51jOTX2Rk
KngjF+p4BpngZ2Rto1LizMoJGs+41O1fnvSG/kx8Sn7YOWDyi4vuUiAYQIGBziuz
a6pgMcy6jqNCMEAwHQYDVR0OBBYEFOSa30mSV4sV8H2bv0ep7dA+DkdyMB8GA1Ud
IwQYMBaAFCWoCplwnMk0o5/lP52oqBqXrOIvMAoGCCqGSM49BAMCA0cAMEQCIA58
UZLZZshhaToUHMfVcs2QQVyVPE1TBlFPNuic9mmDAiBYVLiByG7BuXwkytaaPQHy
opz2EH6tZSQrHrspz7AU2g==
-----END CERTIFICATE-----`;

const TEST_UNTRUSTED_KEY = `-----BEGIN EC PRIVATE KEY-----
MHcCAQEEILwWIId5jSfsm1bQyPsVFi6too1uhP2lTj10Rg5hK1OdoAoGCCqGSM49
AwEHoUQDQgAER+nf4znbJi32r7YwpvmnYr4rQfP8cwB4nQz4lwSWGOQOUI1tYwe9
yUY9xKiTx9EFCeSavUfXfcucp4Cg0ORyYA==
-----END EC PRIVATE KEY-----`;

const TEST_UNTRUSTED_CERT = `-----BEGIN CERTIFICATE-----
MIIBeDCCAR+gAwIBAgIUDZfcK76GJMR0EgTrXbq0qUa1e08wCgYIKoZIzj0EAwIw
KjEoMCYGA1UEAwwfYXBwbGlhbmNlL3AxZG9uZ2xlLzVjMmZhZmFhYmJjYzAgFw0y
MDAxMDEwMDAwMDBaGA8yMDk5MTIzMTIzNTk1OVowKjEoMCYGA1UEAwwfYXBwbGlh
bmNlL3AxZG9uZ2xlLzVjMmZhZmFhYmJjYzBZMBMGByqGSM49AgEGCCqGSM49AwEH
A0IABEfp3+M52yYt9q+2MKb5p2K+K0Hz/HMAeJ0M+JcElhjkDlCNbWMHvclGPcSo
k8fRBQnkmr1H133LnKeAoNDkcmCjITAfMB0GA1UdDgQWBBTScK0PNvd0T6Frf3+Z
WqobMIIj/jAKBggqhkjOPQQDAgNHADBEAiAzZMv5wb1At8CajP7kEtGiX3JUoDba
y//ClWruEXlF8AIgaKk/lJSpdi5vZdkNgWwXDJf5KJJMqkbIdSZiNHZvzig=
-----END CERTIFICATE-----`;

describe('HomeWizard TLS CA and identity verification', () => {
  const servers: https.Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          }),
      ),
    );
  });

  async function startHttps(key: string, cert: string): Promise<{ server: https.Server; port: number }> {
    const server = https.createServer({ key, cert }, (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { server, port: (server.address() as AddressInfo).port };
  }

  it('bundles HomeWizard Appliance Access CA certificate', () => {
    const cert = new X509Certificate(HOMEWIZARD_CA_CERT_PEM);
    expect(cert.subject).toContain('CN=Appliance Access CA');
    expect(cert.subject).toContain('O=HomeWizard');
    expect(cert.fingerprint256).toBe(
      '4E:C2:77:E6:20:33:FA:E8:BC:37:3E:3F:2A:97:66:76:D3:F6:65:68:38:73:F1:EA:8E:3B:DF:78:AC:68:00:03',
    );
  });

  it('maps product types to legacy certificate identities and validates matches', () => {
    expect(expectedDeviceCertId('HWE-P1', '5C2FAFAABBCC')).toBe('appliance/p1dongle/5c2fafaabbcc');
    expect(expectedDeviceCertId('HWE-SKT', '112233445566')).toBe('appliance/energysocket/112233445566');
    expect(expectedDeviceCertId('HWE-KWH1', '112233445566')).toBe('appliance/energymeter/112233445566');
    expect(expectedDeviceCertId('HWE-KWH3', '112233445566')).toBe('appliance/energymeter/112233445566');
    expect(expectedDeviceCertId('SDM230-wifi', '112233445566')).toBe('appliance/energymeter/112233445566');
    expect(expectedDeviceCertId('SDM630-wifi', '112233445566')).toBe('appliance/energymeter/112233445566');
    expect(expectedDeviceCertId('HWE-WTR', '112233445566')).toBe('appliance/watermeter/112233445566');
    expect(expectedDeviceCertId('HWE-BAT', '112233445566')).toBe('appliance/battery/112233445566');
    expect(expectedDeviceCertId('HWE-FUTURE', '112233445566')).toBeNull();
    expect(expectedDeviceCertId('HWE-P1', 'not-a-serial')).toBeNull();

    expect(isValidHomeWizardCertId('appliance/p1dongle/5c2fafaabbcc')).toBe(true);
    expect(isValidHomeWizardCertId('example.com')).toBe(false);
    expect(serialFromCertId('appliance/p1dongle/5C2FAFAABBCC')).toBe('5c2fafaabbcc');

    expect(certIdMatchesDevice('appliance/p1dongle/5c2fafaabbcc', 'HWE-P1', '5c2fafaabbcc')).toBe(true);
    expect(certIdMatchesDevice('appliance/battery/5c2fafaabbcc', 'HWE-P1', '5c2fafaabbcc')).toBe(false);
    expect(certIdMatchesDevice('appliance/p1dongle/001122334455', 'HWE-P1', '5c2fafaabbcc')).toBe(false);
    expect(certIdMatchesDevice('appliance/future/5c2fafaabbcc', 'HWE-FUTURE', '5c2fafaabbcc')).toBe(true);
  });

  it('checks peer certificate CN and SAN against expected identity', () => {
    let matched = '';
    expect(
      verifyHomeWizardPeerIdentity(
        { subject: { CN: 'appliance/p1dongle/5c2fafaabbcc' } as never, subjectaltname: '' },
        'appliance/p1dongle/5C2FAFAABBCC',
        (id) => {
          matched = id;
        },
      ),
    ).toBeUndefined();
    expect(matched).toBe('appliance/p1dongle/5c2fafaabbcc');

    const mismatch = verifyHomeWizardPeerIdentity(
      { subject: { CN: 'appliance/p1dongle/001122334455' } as never, subjectaltname: '' },
      'appliance/p1dongle/5c2fafaabbcc',
    );
    expect(mismatch).toBeInstanceOf(HomeWizardTlsError);
    expect(isTlsVerificationError(mismatch)).toBe(true);

    const nonAppliance = verifyHomeWizardPeerIdentity(
      { subject: { CN: 'router.local' } as never, subjectaltname: '' },
      null,
    );
    expect(nonAppliance).toBeInstanceOf(HomeWizardTlsError);
  });

  it('accepts valid CA + matching CN over real HTTPS and captures peerCertId on manual discovery', async () => {
    const { port } = await startHttps(TEST_GOOD_KEY, TEST_GOOD_CERT);
    const ctx = fakeContext();

    const exact = await defaultHomeWizardTransport.httpsRequest(ctx, {
      host: '127.0.0.1',
      port,
      path: '/api',
      method: 'GET',
      expectedCertId: 'appliance/p1dongle/5c2fafaabbcc',
      caCertPem: TEST_CA_CERT,
    });
    expect(exact.status).toBe(200);
    expect(exact.peerCertId).toBe('appliance/p1dongle/5c2fafaabbcc');

    const discovered = await defaultHomeWizardTransport.httpsRequest(ctx, {
      host: '127.0.0.1',
      port,
      path: '/api',
      method: 'GET',
      expectedCertId: null,
      caCertPem: TEST_CA_CERT,
    });
    expect(discovered.status).toBe(200);
    expect(discovered.peerCertId).toBe('appliance/p1dongle/5c2fafaabbcc');
  });

  it('rejects wrong CN and untrusted CA over real HTTPS', async () => {
    const wrongCn = await startHttps(TEST_WRONG_CN_KEY, TEST_WRONG_CN_CERT);
    const untrusted = await startHttps(TEST_UNTRUSTED_KEY, TEST_UNTRUSTED_CERT);
    const ctx = fakeContext();

    await expect(
      defaultHomeWizardTransport.httpsRequest(ctx, {
        host: '127.0.0.1',
        port: wrongCn.port,
        path: '/api',
        method: 'GET',
        expectedCertId: 'appliance/p1dongle/5c2fafaabbcc',
        caCertPem: TEST_CA_CERT,
      }),
    ).rejects.toBeInstanceOf(HomeWizardTlsError);

    await expect(
      defaultHomeWizardTransport.httpsRequest(ctx, {
        host: '127.0.0.1',
        port: untrusted.port,
        path: '/api',
        method: 'GET',
        expectedCertId: 'appliance/p1dongle/5c2fafaabbcc',
        caCertPem: TEST_CA_CERT,
      }),
    ).rejects.toBeInstanceOf(HomeWizardTlsError);
  });

  it('verifies CA + CN over real WSS WebSocket connections', async () => {
    const { server, port } = await startHttps(TEST_GOOD_KEY, TEST_GOOD_CERT);
    const wss = new WebSocketServer({ server, path: '/api/ws' });
    wss.on('connection', (sock) => {
      sock.send(JSON.stringify({ type: 'authorization_requested', data: { api_version: '2.3.0' } }));
    });

    const ctx = fakeContext();
    const ws = defaultHomeWizardTransport.openWebSocket(ctx, {
      host: '127.0.0.1',
      port,
      path: '/api/ws',
      expectedCertId: 'appliance/p1dongle/5c2fafaabbcc',
      caCertPem: TEST_CA_CERT,
    });

    const firstMessage = await new Promise<string>((resolve, reject) => {
      ws.onMessage(resolve);
      ws.onError(reject);
    });
    expect(JSON.parse(firstMessage)).toEqual({
      type: 'authorization_requested',
      data: { api_version: '2.3.0' },
    });
    ws.close();

    // Wrong CN over WSS is rejected with HomeWizardTlsError.
    const badWs = defaultHomeWizardTransport.openWebSocket(ctx, {
      host: '127.0.0.1',
      port,
      path: '/api/ws',
      expectedCertId: 'appliance/p1dongle/001122334455',
      caCertPem: TEST_CA_CERT,
    });
    const wsErr = await new Promise<Error>((resolve) => {
      badWs.onError(resolve);
    });
    expect(wsErr).toBeInstanceOf(HomeWizardTlsError);
    badWs.close();

    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });

  it('closes refused WebSocket upgrades and removes ctx.signal listeners across three refusals', async () => {
    const closedSockets: Promise<void>[] = [];
    const server = https.createServer({ key: TEST_GOOD_KEY, cert: TEST_GOOD_CERT }, (_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'request:not-found' }));
    });
    server.on('connection', (socket) => {
      closedSockets.push(
        new Promise<void>((resolve) => {
          socket.once('close', () => resolve());
        }),
      );
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    const ctx = fakeContext();
    expect(getEventListeners(ctx.signal, 'abort')).toHaveLength(0);

    for (let i = 0; i < 3; i++) {
      const ws = defaultHomeWizardTransport.openWebSocket(ctx, {
        host: '127.0.0.1',
        port,
        path: '/api/ws',
        expectedCertId: 'appliance/p1dongle/5c2fafaabbcc',
        caCertPem: TEST_CA_CERT,
      });
      const status = await new Promise<number>((resolve) => {
        ws.onUnexpectedResponse(resolve);
      });
      expect(status).toBe(404);
    }

    expect(getEventListeners(ctx.signal, 'abort')).toHaveLength(0);
    expect(closedSockets).toHaveLength(3);
    await Promise.all(closedSockets);

    const openConnections = await new Promise<number>((resolve, reject) => {
      server.getConnections((err, count) => (err ? reject(err) : resolve(count)));
    });
    expect(openConnections).toBe(0);
  });

  it('reuses one keep-alive HTTPS agent per pinned session and closes sockets on close()', async () => {
    let connectionCount = 0;
    const closedSockets: Promise<void>[] = [];
    const server = https.createServer({ key: TEST_GOOD_KEY, cert: TEST_GOOD_CERT }, (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    server.on('connection', (socket) => {
      connectionCount += 1;
      closedSockets.push(
        new Promise<void>((resolve) => {
          socket.once('close', () => resolve());
        }),
      );
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    const ctx = fakeContext();
    const session = defaultHomeWizardTransport.createPinnedSession?.({
      expectedCertId: 'appliance/p1dongle/5c2fafaabbcc',
      caCertPem: TEST_CA_CERT,
    });
    expect(session).toBeDefined();
    if (!session) return;

    for (let i = 0; i < 3; i++) {
      const res = await session.transport.httpsRequest(ctx, {
        host: '127.0.0.1',
        port,
        path: '/api/measurement',
        method: 'GET',
        expectedCertId: 'appliance/p1dongle/5c2fafaabbcc',
      });
      expect(res.status).toBe(200);
      expect(res.peerCertId).toBe('appliance/p1dongle/5c2fafaabbcc');
    }

    // All three requests shared the single keep-alive TLS socket.
    expect(connectionCount).toBe(1);

    // Requesting a different certId on a pinned session is refused.
    await expect(
      session.transport.httpsRequest(ctx, {
        host: '127.0.0.1',
        port,
        path: '/api/measurement',
        method: 'GET',
        expectedCertId: 'appliance/p1dongle/001122334455',
      }),
    ).rejects.toBeInstanceOf(HomeWizardTlsError);

    session.close();
    await Promise.all(closedSockets);
    const openConnections = await new Promise<number>((resolve, reject) => {
      server.getConnections((err, count) => (err ? reject(err) : resolve(count)));
    });
    expect(openConnections).toBe(0);
  });
});
