import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  HueTlsError,
  probeHueBridgeCertificate,
  SIGNIFY_HUE_ROOT_CA_01,
  SIGNIFY_HUE_ROOT_CA_V2,
  SIGNIFY_HUE_ROOT_CAS,
} from './tls.js';
import { createNodeHueTransportFactory } from './transport.js';

const BRIDGE_ID = '001788fffe123456';
const OTHER_BRIDGE_ID = '001788fffe654321';

interface CertPair {
  cert: string;
  key: string;
}

function makeTestPki(dir: string): {
  trustedCa: CertPair;
  caSignedMatch: CertPair;
  caSignedViaIntermediate: CertPair;
  caSignedWrongCn: CertPair;
  untrustedCaSigned: CertPair;
  selfSignedA: CertPair;
  selfSignedB: CertPair;
} {
  const openssl = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });

  const makeCa = (prefix: string, cn: string): CertPair => {
    openssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', `${prefix}.key`]);
    openssl([
      'req',
      '-x509',
      '-new',
      '-key',
      `${prefix}.key`,
      '-sha256',
      '-days',
      '365',
      '-subj',
      `/C=NL/O=Test Hue/CN=${cn}`,
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-addext',
      'keyUsage=critical,keyCertSign,cRLSign',
      '-out',
      `${prefix}.crt`,
    ]);
    return {
      cert: readFileSync(join(dir, `${prefix}.crt`), 'utf8'),
      key: readFileSync(join(dir, `${prefix}.key`), 'utf8'),
    };
  };

  const makeSignedLeaf = (prefix: string, cn: string, caPrefix: string): CertPair => {
    openssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', `${prefix}.key`]);
    openssl([
      'req',
      '-new',
      '-key',
      `${prefix}.key`,
      '-subj',
      `/C=NL/O=Test Hue/CN=${cn}`,
      '-out',
      `${prefix}.csr`,
    ]);
    writeFileSync(join(dir, `${prefix}.ext`), 'basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\n');
    openssl([
      'x509',
      '-req',
      '-in',
      `${prefix}.csr`,
      '-CA',
      `${caPrefix}.crt`,
      '-CAkey',
      `${caPrefix}.key`,
      '-CAcreateserial',
      '-days',
      '365',
      '-sha256',
      '-extfile',
      `${prefix}.ext`,
      '-out',
      `${prefix}.crt`,
    ]);
    return {
      cert: readFileSync(join(dir, `${prefix}.crt`), 'utf8'),
      key: readFileSync(join(dir, `${prefix}.key`), 'utf8'),
    };
  };

  const makeSelfSigned = (prefix: string, cn: string): CertPair => {
    openssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', `${prefix}.key`]);
    openssl([
      'req',
      '-x509',
      '-new',
      '-key',
      `${prefix}.key`,
      '-sha256',
      '-days',
      '365',
      '-subj',
      `/C=NL/O=Test Hue/CN=${cn}`,
      '-out',
      `${prefix}.crt`,
    ]);
    return {
      cert: readFileSync(join(dir, `${prefix}.crt`), 'utf8'),
      key: readFileSync(join(dir, `${prefix}.key`), 'utf8'),
    };
  };

  const trustedCa = makeCa('trusted-ca', 'test-root-bridge');
  makeCa('rogue-ca', 'rogue-root');

  // Intermediate CA signed by trusted-ca (models Hue Bridge Pro / V3 chains).
  openssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', 'inter.key']);
  openssl([
    'req',
    '-new',
    '-key',
    'inter.key',
    '-subj',
    '/C=NL/O=Test Hue/CN=test-intermediate-ca',
    '-out',
    'inter.csr',
  ]);
  writeFileSync(
    join(dir, 'inter.ext'),
    'basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\n',
  );
  openssl([
    'x509',
    '-req',
    '-in',
    'inter.csr',
    '-CA',
    'trusted-ca.crt',
    '-CAkey',
    'trusted-ca.key',
    '-CAcreateserial',
    '-days',
    '365',
    '-sha256',
    '-extfile',
    'inter.ext',
    '-out',
    'inter.crt',
  ]);
  const interLeaf = makeSignedLeaf('leaf-via-inter', BRIDGE_ID, 'inter');
  const interCert = readFileSync(join(dir, 'inter.crt'), 'utf8');

  return {
    trustedCa,
    caSignedMatch: makeSignedLeaf('leaf-ok', BRIDGE_ID, 'trusted-ca'),
    caSignedViaIntermediate: { cert: `${interLeaf.cert}\n${interCert}`, key: interLeaf.key },
    caSignedWrongCn: makeSignedLeaf('leaf-wrong-cn', OTHER_BRIDGE_ID, 'trusted-ca'),
    untrustedCaSigned: makeSignedLeaf('leaf-rogue', BRIDGE_ID, 'rogue-ca'),
    selfSignedA: makeSelfSigned('self-a', BRIDGE_ID),
    selfSignedB: makeSelfSigned('self-b', BRIDGE_ID),
  };
}

async function startHttpsServer(
  pair: CertPair,
  onRequest: (req: { url: string | undefined; appKey: string | undefined }) => void,
): Promise<{ server: Server; port: number }> {
  const server = createServer({ cert: pair.cert, key: pair.key }, (req, res) => {
    const appKey =
      typeof req.headers['hue-application-key'] === 'string' ? req.headers['hue-application-key'] : undefined;
    onRequest({ url: req.url, appKey });
    if (req.url === '/eventstream/clip/v2') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': hi\n\n');
      res.write('id: 1:0\ndata: [{"type":"update","data":[]}]\n\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ errors: [], data: [{ id: 'b1', type: 'bridge', bridge_id: BRIDGE_ID }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

async function stopServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe('Embedded Signify Hue Root CA certificates', () => {
  it('parses and self-verifies both public Signify root CAs', () => {
    expect(SIGNIFY_HUE_ROOT_CAS).toHaveLength(2);
    const v2 = new X509Certificate(SIGNIFY_HUE_ROOT_CA_V2);
    expect(v2.ca).toBe(true);
    expect(v2.verify(v2.publicKey)).toBe(true);
    expect(v2.subject).toContain('CN=root-bridge');

    const v3 = new X509Certificate(SIGNIFY_HUE_ROOT_CA_01);
    expect(v3.ca).toBe(true);
    expect(v3.verify(v3.publicKey)).toBe(true);
    expect(v3.subject).toContain('CN=Hue Root CA 01');
  });
});

describe('Hue TLS verification and TOFU pinning', () => {
  let workDir = '';
  let pki: ReturnType<typeof makeTestPki>;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'hue-tls-'));
    pki = makeTestPki(workDir);
  });

  afterAll(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });

  it('verifies CA-signed bridge certificate with matching bridge ID CN and streams SSE', async () => {
    let seen = 0;
    const { server, port } = await startHttpsServer(pki.caSignedMatch, () => {
      seen += 1;
    });
    try {
      const probe = await probeHueBridgeCertificate('127.0.0.1', port, {
        expectedBridgeId: BRIDGE_ID,
        trustedCaPems: [pki.trustedCa.cert],
      });
      expect(probe.tls).toEqual({ mode: 'signify_ca' });
      expect(probe.certBridgeId).toBe(BRIDGE_ID);
      expect(seen).toBe(0);

      const factory = createNodeHueTransportFactory({ trustedCaPems: [pki.trustedCa.cert] });
      const transport = factory.createTransport({
        host: '127.0.0.1',
        port,
        bridgeId: BRIDGE_ID,
        tls: probe.tls,
      });
      try {
        const res = await transport.request({
          method: 'GET',
          path: '/clip/v2/resource/bridge',
          headers: { 'hue-application-key': 'demo-test-key' },
        });
        expect(res.status).toBe(200);
        expect(seen).toBe(1);

        const received: string[] = [];
        const stream = await transport.openEventStream({
          path: '/eventstream/clip/v2',
          headers: { 'hue-application-key': 'demo-test-key' },
          onEvent(msg) {
            received.push(msg.data);
            stream.close();
          },
        });
        await stream.done;
        expect(received).toEqual(['[{"type":"update","data":[]}]']);
      } finally {
        transport.close();
      }
    } finally {
      await stopServer(server);
    }
  });

  it('rejects a CA-signed bridge certificate whose CN does not match the bridge ID before sending the app key', async () => {
    let seen = 0;
    const { server, port } = await startHttpsServer(pki.caSignedWrongCn, () => {
      seen += 1;
    });
    try {
      await expect(
        probeHueBridgeCertificate('127.0.0.1', port, {
          expectedBridgeId: BRIDGE_ID,
          trustedCaPems: [pki.trustedCa.cert],
        }),
      ).rejects.toThrow(HueTlsError);

      const factory = createNodeHueTransportFactory({ trustedCaPems: [pki.trustedCa.cert] });
      const transport = factory.createTransport({
        host: '127.0.0.1',
        port,
        bridgeId: BRIDGE_ID,
        tls: { mode: 'signify_ca' },
      });
      try {
        await expect(
          transport.request({
            method: 'GET',
            path: '/clip/v2/resource/bridge',
            headers: { 'hue-application-key': 'demo-test-key' },
          }),
        ).rejects.toThrow(/does not match/i);
        expect(seen).toBe(0);
      } finally {
        transport.close();
      }
    } finally {
      await stopServer(server);
    }
  });

  it('rejects a non-self-signed certificate from an untrusted CA before sending any request', async () => {
    let seen = 0;
    const { server, port } = await startHttpsServer(pki.untrustedCaSigned, () => {
      seen += 1;
    });
    try {
      await expect(
        probeHueBridgeCertificate('127.0.0.1', port, {
          expectedBridgeId: BRIDGE_ID,
          trustedCaPems: [pki.trustedCa.cert],
        }),
      ).rejects.toMatchObject({ code: 'untrusted' });

      const factory = createNodeHueTransportFactory({ trustedCaPems: [pki.trustedCa.cert] });
      const transport = factory.createTransport({
        host: '127.0.0.1',
        port,
        bridgeId: BRIDGE_ID,
        tls: { mode: 'signify_ca' },
      });
      try {
        await expect(
          transport.request({
            method: 'GET',
            path: '/clip/v2/resource/bridge',
            headers: { 'hue-application-key': 'demo-test-key' },
          }),
        ).rejects.toThrow();
        expect(seen).toBe(0);
      } finally {
        transport.close();
      }
    } finally {
      await stopServer(server);
    }
  });

  it('falls back to TOFU leaf pinning for a legacy self-signed bridge and refuses a swapped certificate', async () => {
    let seenA = 0;
    const serverA = await startHttpsServer(pki.selfSignedA, () => {
      seenA += 1;
    });
    let seenB = 0;
    const serverB = await startHttpsServer(pki.selfSignedB, () => {
      seenB += 1;
    });

    try {
      const probe = await probeHueBridgeCertificate('127.0.0.1', serverA.port, {
        expectedBridgeId: BRIDGE_ID,
        trustedCaPems: [pki.trustedCa.cert],
      });
      expect(probe.tls.mode).toBe('pinned');
      expect(probe.certBridgeId).toBe(BRIDGE_ID);
      expect(seenA).toBe(0);

      const factory = createNodeHueTransportFactory({ trustedCaPems: [pki.trustedCa.cert] });
      const transportA = factory.createTransport({
        host: '127.0.0.1',
        port: serverA.port,
        bridgeId: BRIDGE_ID,
        tls: probe.tls,
      });
      try {
        const res = await transportA.request({
          method: 'GET',
          path: '/clip/v2/resource/bridge',
          headers: { 'hue-application-key': 'demo-test-key' },
        });
        expect(res.status).toBe(200);
        expect(seenA).toBe(1);
      } finally {
        transportA.close();
      }

      // Now connect using A's pinned fingerprint to server B (different self-signed cert): must refuse before request.
      const transportB = factory.createTransport({
        host: '127.0.0.1',
        port: serverB.port,
        bridgeId: BRIDGE_ID,
        tls: probe.tls,
      });
      try {
        await expect(
          transportB.request({
            method: 'GET',
            path: '/clip/v2/resource/bridge',
            headers: { 'hue-application-key': 'demo-test-key' },
          }),
        ).rejects.toThrow(/pinned fingerprint/i);
        expect(seenB).toBe(0);
      } finally {
        transportB.close();
      }
    } finally {
      await stopServer(serverA.server);
      await stopServer(serverB.server);
    }
  });

  it('verifies a bridge certificate chained through an intermediate CA (Bridge Pro / V3)', async () => {
    let seen = 0;
    const { server, port } = await startHttpsServer(pki.caSignedViaIntermediate, () => {
      seen += 1;
    });
    try {
      const probe = await probeHueBridgeCertificate('127.0.0.1', port, {
        expectedBridgeId: BRIDGE_ID,
        trustedCaPems: [pki.trustedCa.cert],
      });
      expect(probe.tls).toEqual({ mode: 'signify_ca' });
      expect(probe.certBridgeId).toBe(BRIDGE_ID);

      const factory = createNodeHueTransportFactory({ trustedCaPems: [pki.trustedCa.cert] });
      const transport = factory.createTransport({
        host: '127.0.0.1',
        port,
        bridgeId: BRIDGE_ID,
        tls: probe.tls,
      });
      try {
        const res = await transport.request({
          method: 'GET',
          path: '/clip/v2/resource/bridge',
          headers: { 'hue-application-key': 'demo-test-key' },
        });
        expect(res.status).toBe(200);
        expect(seen).toBe(1);
      } finally {
        transport.close();
      }
    } finally {
      await stopServer(server);
    }
  });
});
