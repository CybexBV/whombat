import { X509Certificate } from 'node:crypto';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  HueTlsError,
  probeHueBridgeCertificate,
  SIGNIFY_HUE_ROOT_CA_01,
  SIGNIFY_HUE_ROOT_CA_V2,
  SIGNIFY_HUE_ROOT_CAS,
} from './tls.js';
import {
  TEST_BRIDGE_LEAF_CERT,
  TEST_BRIDGE_LEAF_KEY,
  TEST_BRIDGE_PRO_CHAIN_CERT,
  TEST_BRIDGE_PRO_KEY,
  TEST_OLD_HUE_SELF_SIGNED_CERT,
  TEST_OLD_HUE_SELF_SIGNED_KEY,
  TEST_ROGUE_CA_LEAF_CERT,
  TEST_ROGUE_CA_LEAF_KEY,
  TEST_ROOT_CA_CERT,
  TEST_ROUTER_SELF_SIGNED_CERT,
  TEST_ROUTER_SELF_SIGNED_KEY,
  TEST_WRONG_CN_CERT,
  TEST_WRONG_CN_KEY,
} from './tls-fixtures.js';
import { createNodeHueTransportFactory } from './transport.js';

const BRIDGE_ID = '001788fffe123456';

interface CertPair {
  cert: string;
  key: string;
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

describe('Hue TLS verification (local loopback with fixed test certificates)', () => {
  it('verifies CA-signed bridge certificate with matching bridge ID CN and streams SSE', async () => {
    let seen = 0;
    const { server, port } = await startHttpsServer(
      { cert: TEST_BRIDGE_LEAF_CERT, key: TEST_BRIDGE_LEAF_KEY },
      () => {
        seen += 1;
      },
    );
    try {
      const probe = await probeHueBridgeCertificate('127.0.0.1', port, {
        expectedBridgeId: BRIDGE_ID,
        trustedCaPems: [TEST_ROOT_CA_CERT],
      });
      expect(probe).toEqual({ certBridgeId: BRIDGE_ID });
      expect(seen).toBe(0);

      const factory = createNodeHueTransportFactory({ trustedCaPems: [TEST_ROOT_CA_CERT] });
      const transport = factory.createTransport({
        host: '127.0.0.1',
        port,
        bridgeId: BRIDGE_ID,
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

  it('verifies a Bridge Pro chain through an intermediate CA with an uppercase bridge ID CN', async () => {
    let seen = 0;
    const { server, port } = await startHttpsServer(
      { cert: TEST_BRIDGE_PRO_CHAIN_CERT, key: TEST_BRIDGE_PRO_KEY },
      () => {
        seen += 1;
      },
    );
    try {
      const probe = await probeHueBridgeCertificate('127.0.0.1', port, {
        expectedBridgeId: BRIDGE_ID,
        trustedCaPems: [TEST_ROOT_CA_CERT],
      });
      expect(probe).toEqual({ certBridgeId: BRIDGE_ID });

      const factory = createNodeHueTransportFactory({ trustedCaPems: [TEST_ROOT_CA_CERT] });
      const transport = factory.createTransport({
        host: '127.0.0.1',
        port,
        bridgeId: BRIDGE_ID,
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

  it('rejects a CA-signed bridge certificate whose CN does not match the bridge ID before sending the app key', async () => {
    let seen = 0;
    const { server, port } = await startHttpsServer(
      { cert: TEST_WRONG_CN_CERT, key: TEST_WRONG_CN_KEY },
      () => {
        seen += 1;
      },
    );
    try {
      await expect(
        probeHueBridgeCertificate('127.0.0.1', port, {
          expectedBridgeId: BRIDGE_ID,
          trustedCaPems: [TEST_ROOT_CA_CERT],
        }),
      ).rejects.toMatchObject({ code: 'wrong_bridge_id' });

      const factory = createNodeHueTransportFactory({ trustedCaPems: [TEST_ROOT_CA_CERT] });
      const transport = factory.createTransport({
        host: '127.0.0.1',
        port,
        bridgeId: BRIDGE_ID,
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

  it('refuses an old self-signed Hue certificate (16-hex CN, issuer === subject) with old_bridge_cert (no TOFU pinning)', async () => {
    let seen = 0;
    const { server, port } = await startHttpsServer(
      { cert: TEST_OLD_HUE_SELF_SIGNED_CERT, key: TEST_OLD_HUE_SELF_SIGNED_KEY },
      () => {
        seen += 1;
      },
    );
    try {
      const err = await probeHueBridgeCertificate('127.0.0.1', port, {
        expectedBridgeId: BRIDGE_ID,
        trustedCaPems: [TEST_ROOT_CA_CERT],
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HueTlsError);
      expect((err as HueTlsError).code).toBe('old_bridge_cert');

      const factory = createNodeHueTransportFactory({ trustedCaPems: [TEST_ROOT_CA_CERT] });
      const transport = factory.createTransport({
        host: '127.0.0.1',
        port,
        bridgeId: BRIDGE_ID,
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

  it('refuses unrelated LAN hosts (router self-signed or rogue CA) with not_a_bridge before sending credentials', async () => {
    const cases: CertPair[] = [
      { cert: TEST_ROUTER_SELF_SIGNED_CERT, key: TEST_ROUTER_SELF_SIGNED_KEY },
      { cert: TEST_ROGUE_CA_LEAF_CERT, key: TEST_ROGUE_CA_LEAF_KEY },
    ];
    for (const pair of cases) {
      let seen = 0;
      const { server, port } = await startHttpsServer(pair, () => {
        seen += 1;
      });
      try {
        const err = await probeHueBridgeCertificate('127.0.0.1', port, {
          trustedCaPems: [TEST_ROOT_CA_CERT],
        }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(HueTlsError);
        expect((err as HueTlsError).code).toBe('not_a_bridge');

        const factory = createNodeHueTransportFactory({ trustedCaPems: [TEST_ROOT_CA_CERT] });
        const transport = factory.createTransport({
          host: '127.0.0.1',
          port,
          bridgeId: BRIDGE_ID,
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
    }
  });
});
