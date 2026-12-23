/**
 * Certificate pinning for home-network services with a self-signed certificate (connections-catalog.md CX-60, Proxmox):
 * `pinnedCertSha256` accepts exactly the pinned leaf certificate, refuses any other before the request is written,
 * and holds only for non-public addresses over https.
 */
import { X509Certificate } from 'node:crypto';
import { createServer, request as httpsRequest, type Server } from 'node:https';
import { type AddressInfo, createServer as createTcpServer, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MAIL_CERT,
  MAIL_KEY,
  SELF_SIGNED_CERT_A,
  SELF_SIGNED_CERT_B,
  SELF_SIGNED_KEY_A,
} from '../test/self-signed';
import {
  normalisedPin,
  OutboundError,
  type OutboundPolicy,
  outboundConnectOptions,
  outboundRequest,
  presentedCertSha256,
} from './outbound';

const CERT_A = SELF_SIGNED_CERT_A;
const KEY_A = SELF_SIGNED_KEY_A;
const CERT_B = SELF_SIGNED_CERT_B;

const PIN_A = new X509Certificate(CERT_A).fingerprint256;
const PIN_B = new X509Certificate(CERT_B).fingerprint256;

let server: Server;
let port = 0;
let seen = 0;

beforeAll(async () => {
  server = createServer({ cert: CERT_A, key: KEY_A }, (req, res) => {
    seen++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: { version: '8.2' }, auth: req.headers.authorization ?? null }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** pve.home.test resolves to `address` (a home-network address by default) and is dialled at the local server. */
function policy(pin: string | undefined, address = '192.168.50.10'): OutboundPolicy {
  return {
    destination: { schemes: ['http:', 'https:'], check: () => {} },
    resolve: async () => [{ address, family: 4 }],
    dialAddress: () => '127.0.0.1',
    timeoutMs: 5_000,
    ...(pin !== undefined ? { pinnedCertSha256: pin } : {}),
  };
}

const url = () => `https://pve.home.test:${port}/api2/json/version`;
const init = { method: 'GET', headers: { authorization: 'PVEAPIToken=root@pam!whombat=secret' } };

async function refusal(promise: Promise<unknown>): Promise<OutboundError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(OutboundError);
  return err as OutboundError;
}

describe('pinned certificates (CX-60)', () => {
  it('accepts the pinned self-signed certificate, its fingerprint in either case, with or without colons', async () => {
    const res = await outboundRequest(url(), init, policy(PIN_A));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body.toString())).toMatchObject({ data: { version: '8.2' } });
    const bare = await outboundRequest(url(), init, policy(PIN_A.replace(/:/g, '').toLowerCase()));
    expect(bare.status).toBe(200);
    expect(normalisedPin(PIN_A.toLowerCase())).toBe(PIN_A.replace(/:/g, ''));
  });

  it('refuses any other certificate before the request (and its token) is written', async () => {
    const before = seen;
    const err = await refusal(outboundRequest(url(), init, policy(PIN_B)));
    expect(err.reason).toBe('certificate');
    expect(seen).toBe(before);
  });

  it('still verifies certificates normally without a pin: a self-signed one is untrusted (CX-D33)', async () => {
    const before = seen;
    const err = await refusal(outboundRequest(url(), init, policy(undefined)));
    expect(err.reason).toBe('untrusted_certificate');
    expect(seen).toBe(before);
  });

  it('holds only for home-network addresses', async () => {
    const before = seen;
    const err = await refusal(outboundRequest(url(), init, policy(PIN_A, '142.250.74.10')));
    expect(err.reason).toBe('destination');
    const literal = await refusal(outboundRequest('https://142.250.74.10/', init, policy(PIN_A)));
    expect(literal.reason).toBe('destination');
    expect(seen).toBe(before);
  });

  it('needs https and a real fingerprint', async () => {
    expect(
      (await refusal(outboundRequest(`http://pve.home.test:${port}/`, init, policy(PIN_A)))).reason,
    ).toBe('scheme');
    expect((await refusal(outboundRequest(url(), init, policy('AB:CD')))).reason).toBe('bad_url');
  });
});

describe('the presented certificate (CX-D33)', () => {
  it('reads the fingerprint a home-network server presents, without sending a request or minding a pin', async () => {
    const before = seen;
    expect(await presentedCertSha256(url(), policy(undefined))).toBe(PIN_A);
    expect(await presentedCertSha256(url(), policy(PIN_B))).toBe(PIN_A);
    expect(seen).toBe(before);
  });

  it('holds only for home-network addresses over https', async () => {
    expect((await refusal(presentedCertSha256(url(), policy(undefined, '142.250.74.10')))).reason).toBe(
      'destination',
    );
    expect((await refusal(presentedCertSha256('https://142.250.74.10/', policy(undefined)))).reason).toBe(
      'destination',
    );
    expect(
      (await refusal(presentedCertSha256(`http://pve.home.test:${port}/`, policy(undefined)))).reason,
    ).toBe('scheme');
  });
});

describe('exact address binding and live TLS certificate reporting', () => {
  it('dials only requireAddress for a multi-A host, verifies hostname/CA without a pin, and reports peerAddress and peerCertSha256', async () => {
    // Second HTTPS server bound on 127.0.0.2 at the SAME port with a different certificate (`mail.home.test`).
    let seenB = 0;
    const serverB = createServer({ cert: MAIL_CERT, key: MAIL_KEY }, (_req, res) => {
      seenB++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ server: 'B' }));
    });
    await new Promise<void>((resolve) => serverB.listen(port, '127.0.0.2', resolve));
    try {
      const multiPolicy = (extra: Partial<OutboundPolicy>): OutboundPolicy => ({
        destination: { schemes: ['https:'], check: () => {} },
        resolve: async () => [
          { address: '192.168.50.10', family: 4 },
          { address: '192.168.50.66', family: 4 },
        ],
        dialAddress: (addr) => (addr === '192.168.50.66' ? '127.0.0.2' : '127.0.0.1'),
        timeoutMs: 5_000,
        ca: CERT_A,
        ...extra,
      });

      // Targeting 192.168.50.10 verifies CERT_A against `pve.home.test` (CA + SNI) and returns exact address + cert.
      const resA = await outboundRequest(url(), init, multiPolicy({ requireAddress: '192.168.50.10' }));
      expect(resA.status).toBe(200);
      expect(resA.peerAddress).toBe('192.168.50.10');
      expect(resA.peerCertSha256).toBe(PIN_A);

      // Targeting 192.168.50.66 connects ONLY to serverB, which serves MAIL_CERT (untrusted + wrong host) and fails
      // BEFORE any request or header is sent.
      const beforeB = seenB;
      const errB = await refusal(
        outboundRequest(url(), init, multiPolicy({ requireAddress: '192.168.50.66' })),
      );
      expect(errB.reason).toBe('untrusted_certificate');
      expect(seenB).toBe(beforeB);

      // With a stored pin, peerAddress and peerCertSha256 are also returned on the exact verified socket.
      const resPinned = await outboundRequest(
        url(),
        init,
        multiPolicy({ requireAddress: '192.168.50.10', pinnedCertSha256: PIN_A, ca: undefined }),
      );
      expect(resPinned.status).toBe(200);
      expect(resPinned.peerAddress).toBe('192.168.50.10');
      expect(resPinned.peerCertSha256).toBe(PIN_A);

      // Requiring an address the host does not resolve to is refused before connecting.
      const errMissing = await refusal(
        outboundRequest(url(), init, multiPolicy({ requireAddress: '192.168.50.99' })),
      );
      expect(errMissing.reason).toBe('destination');
    } finally {
      serverB.closeAllConnections();
      await new Promise<void>((resolve) => serverB.close(() => resolve()));
    }
  });
});

describe('a server that takes the connection and then says nothing', () => {
  it('is given up on in time, however the request connects', async () => {
    const taken: Socket[] = [];
    const silent = createTcpServer((socket) => {
      taken.push(socket.on('error', () => {}));
    });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const quiet = `https://pve.home.test:${(silent.address() as AddressInfo).port}/`;
    try {
      const ways: Partial<OutboundPolicy>[] = [
        {},
        { pinnedCertSha256: PIN_A },
        { requireAddress: '192.168.50.10' },
      ];
      const ended = await Promise.all(
        ways.map(async (way) => {
          const at = Date.now();
          const { reason } = await refusal(
            outboundRequest(quiet, init, { ...policy(undefined), timeoutMs: 400, ...way }),
          );
          return { reason, soon: Date.now() - at < 3_000 };
        }),
      );
      expect(ended).toEqual(ways.map(() => ({ reason: 'timeout', soon: true })));
    } finally {
      for (const socket of taken) socket.destroy();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  }, 15_000);

  it('leaves a stream that goes quiet later to whoever reads it', async () => {
    // As the AI gateway's relay reads one: its own limit, in its own words.
    const quiet = createServer({ cert: CERT_A, key: KEY_A }, (_req, res) => {
      res.writeHead(200);
      res.write('data: 1\n\n');
    });
    await new Promise<void>((resolve) => quiet.listen(0, '127.0.0.1', resolve));
    const at = `https://pve.home.test:${(quiet.address() as AddressInfo).port}/`;
    try {
      const { url, lookup, agent } = outboundConnectOptions(at, { ...policy(PIN_A), timeoutMs: 300 });
      const ended = await new Promise<unknown>((done) => {
        const own = new Error('Nothing for 300 ms.');
        const req = httpsRequest(url, { lookup, agent }, (res) => res.on('data', () => {}).on('error', done));
        req.setTimeout(300, () => req.destroy(own));
        req.on('error', done);
        req.end();
      });
      expect(ended).toMatchObject({ message: 'Nothing for 300 ms.' });
    } finally {
      quiet.closeAllConnections();
      await new Promise<void>((resolve) => quiet.close(() => resolve()));
    }
  }, 15_000);
});
