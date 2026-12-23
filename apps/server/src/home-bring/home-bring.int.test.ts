/**
 * Integration and secret-canary tests for bringing Whombat connections along to Whombat Home:
 * - real Postgres (custody-sealed `catalog_connections`, real `principals`, real `appliance_passkeys`, real signed
 *   burrow `events` hash chain verified with `verifyBurrowChain` and read through `auditPage`)
 * - real sealed Noise sessions over `ManagedRuntime` (`homeBox.call`), real `SoftwareAuthenticator` WebAuthn passkeys,
 *   owner-only enforcement (members, admins and assistants refused), Home API minor 62 gating, browser-page passkey
 *   downgrade prevention, and zero `command_receipts` written
 * - real loopback stub servers: ESPHome Device Builder WebSocket, self-signed TLS UniFi Protect / UniFi Network /
 *   Frigate servers with pinned leaf certificates (`SELF_SIGNED_CERT_A`), and Victron GX / EVCS Modbus TCP servers
 * - full secret-leak canary scanning every table in Postgres, every captured log line, every realtime bus frame,
 *   every API response, error, and audit record for keys, passwords, tickets, and sealed ciphertexts.
 */
import {
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  randomBytes,
  X509Certificate,
} from 'node:crypto';
import {
  createServer as createHttpServer,
  type Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { type AddressInfo, createServer as createTcpServer, type Server as TcpServer } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { catalogEntry, vaultSecretForms } from '@whombat/core';
import { deriveKeyPair } from '@whombat/core/feedback/drop';
import {
  BringBegun,
  BringCandidates,
  BringHandedOver,
  type ConnectionLock,
  connectionLockText,
  HOME_API,
  type SealedLogin,
} from '@whombat/home-api/v2';
import {
  base64urlEncode,
  passkeyBringChallengeBase64url,
  passkeyRegisterChallengeBase64url,
  passkeyRemoteHelpChallengeBase64url,
  peerIdFromEd25519PublicKey,
} from '@whombat/protocol';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { verifyBurrowChain } from '../audit/verify';
import type { CatalogConnectionRow } from '../connections/types';
import { accounts, appliancePasskeys, commandReceipts, events } from '../db/schema/index';
import { type FakeModbus, startFakeModbus } from '../devices/testing/fake-modbus';
import type { SessionScope } from '../managed/claim';
import { SECURITY_NOTICES, type SecurityNotice } from '../managed/security-push';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import { auditPage } from '../read/audit';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { MAIL_CERT, MAIL_KEY, SELF_SIGNED_CERT_A, SELF_SIGNED_KEY_A } from '../test/self-signed';
import { SoftwareAuthenticator, touchFirst } from '../test/webauthn';
import { useVaultNetForTests } from '../vault/net';
import { modbusCheck } from '../victron/check';
import { openSealedLogin } from './crypto';
import { answerHomeBring, type HomeBringOptions } from './ops';
import { defaultSignedFetch, defaultUnsignedFetch, esphomeDeviceRef } from './targets';

const HOSTED_ORIGIN = 'https://app.whombat.com';
const HOSTED_RP_ID = 'app.whombat.com';
const PIN_A = new X509Certificate(SELF_SIGNED_CERT_A).fingerprint256.toUpperCase();
const PIN_MAIL = new X509Certificate(MAIL_CERT).fingerprint256.toUpperCase();

// Unique secret canaries across every connection kind — none may ever appear outside custody or the sealed response.
const UNIFI_API_KEY = 'cnry-unifi-protect-key-7Qp4Lm9Xv2Wz8Rk3';
const UNIFI_NET_API_KEY = 'cnry-unifi-network-key-9Tr5Jn2Yc6Vb4Qm8';
const UNIFI_UNPINNED_KEY = 'cnry-unifi-unpinned-key-3Km8Wp5Nx2Qv7Rt4';
const FRIGATE_ADMIN_PW = 'cnry-frigate-admin-pw-4Hx8Dk1Sp6Mf3Ln9';
const ESPHOME_PW = 'cnry-esphome-builder-pw-6Zy3Cw8Kt5Bj2Vn7';
const ESPHOME_NOISE_KEY = Buffer.from('cnry-esphome-noise-key-32-bytes!', 'utf8').toString('base64');

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

const m = useManagedRuntime({
  seed: true,
  env: { WHOMBAT_APP_URL: HOSTED_ORIGIN, WHOMBAT_LOCAL_NETWORK: 'on' },
});

type Answer = { t: string; output?: { ok: boolean; output?: unknown; error?: unknown }; code?: string };

function makeHomeBox(seedByte: number) {
  const seed = new Uint8Array(32).fill(seedByte);
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seed)]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const pub = new Uint8Array(spki.subarray(spki.length - 32));
  return { privateKey, peerId: peerIdFromEd25519PublicKey(pub) };
}

function makeLock(
  box: ReturnType<typeof makeHomeBox>,
  over: Partial<Omit<ConnectionLock, 'signature'>> & {
    lock: string;
    family: ConnectionLock['family'];
    address: string;
    certificate: string | null;
  },
) {
  const kp = deriveKeyPair(new Uint8Array(32).fill(0x55));
  const body: Omit<ConnectionLock, 'signature'> = {
    box: box.peerId,
    key: base64urlEncode(kp.publicKey),
    until: new Date(m.t.services.clock().getTime() + 5 * 60_000).toISOString(),
    ...over,
  };
  const signature = base64urlEncode(
    new Uint8Array(cryptoSign(null, Buffer.from(connectionLockText(body), 'utf8'), box.privateKey)),
  );
  return { lock: { ...body, signature } as ConnectionLock, lockPrivateKey: kp.privateKey };
}

/* Stub servers on 127.0.0.1 --------------------------------------------------------------------------------------- */

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function writeJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string | string[]> = {},
) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

async function startFakeEsphome() {
  const server: HttpServer = createHttpServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws) => {
    let authed = false;
    ws.send(JSON.stringify({ esphome_version: '2026.12.0', requires_auth: true }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as {
        command: string;
        message_id: string;
        args?: Record<string, unknown>;
      };
      const ok = (result: unknown) => ws.send(JSON.stringify({ message_id: msg.message_id, result }));
      const err = (code: string) => ws.send(JSON.stringify({ message_id: msg.message_id, error_code: code }));
      if (msg.command === 'auth/login') {
        if (msg.args?.username === 'esphome_admin' && msg.args?.password === ESPHOME_PW) {
          authed = true;
          ok({ token: 'esphome-ephemeral-session-token' });
        } else {
          err('not_authenticated');
        }
        return;
      }
      if (!authed) {
        err('not_authenticated');
        return;
      }
      if (msg.command === 'devices/list') {
        ok({
          configured: [
            {
              configuration: 'kitchen.yaml',
              friendly_name: 'Kitchen Sensor',
              runtime_state: { ip_addresses: ['10.100.20.41'] },
            },
            {
              configuration: 'plug.yaml',
              friendly_name: 'Hall Plug',
              address: 'plug.home.test',
            },
            {
              configuration: 'legacy-open.yaml',
              friendly_name: 'Open Node',
              address: '10.100.20.42',
              has_encryption: false,
            },
          ],
        });
        return;
      }
      if (msg.command === 'devices/get_encryption_key') {
        if (msg.args?.configuration === 'kitchen.yaml' || msg.args?.configuration === 'plug.yaml') {
          ok({ key: ESPHOME_NOISE_KEY });
        } else {
          err('no_encryption');
        }
        return;
      }
      err('unknown_command');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    async close() {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function startFakeUnifiTls(expectedKey: string, shortname: string) {
  const server: HttpsServer = createHttpsServer(
    { cert: SELF_SIGNED_CERT_A, key: SELF_SIGNED_KEY_A },
    (req, res) => {
      if (req.method === 'GET' && req.url === '/api/system') {
        writeJson(res, 200, { hardware: { shortname } });
        return;
      }
      if (req.method === 'GET' && req.url === '/proxy/protect/integration/v1/meta/info') {
        if (req.headers['x-api-key'] !== expectedKey) {
          writeJson(res, 401, { error: 'unauthorized' });
          return;
        }
        writeJson(res, 200, { applicationVersion: '5.2.1' });
        return;
      }
      writeJson(res, 404, { error: 'not found' });
    },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Starts a pair of HTTPS servers bound to the same port on `127.0.0.1` (trusted `SELF_SIGNED_CERT_A` for
 * `pve.home.test`) and `127.0.0.2` (untrusted `MAIL_CERT` for `mail.home.test`) so multi-A unpinned TLS checks
 * prove the key never leaves to an untrusted peer and a forged cert fingerprint is refused.
 */
async function startFakeUnpinnedUnifiPair(expectedKey: string) {
  let evilRequests = 0;
  /** Who asked for Protect without a key: the host they named, and the name in their TLS hello. */
  const askedWithoutKey: Array<{ host: string | undefined; name: string | false | null }> = [];
  const real: HttpsServer = createHttpsServer(
    { cert: SELF_SIGNED_CERT_A, key: SELF_SIGNED_KEY_A },
    (req, res) => {
      if (req.method === 'GET' && req.url === '/api/system') {
        writeJson(res, 200, { hardware: { shortname: 'UNVR' } });
        return;
      }
      if (req.method === 'GET' && req.url === '/proxy/protect/integration/v1/meta/info') {
        if (req.headers['x-api-key'] !== expectedKey) {
          const { servername } = req.socket as TLSSocket;
          askedWithoutKey.push({ host: req.headers.host, name: servername ?? null });
          writeJson(res, 401, { error: 'unauthorized' });
          return;
        }
        writeJson(res, 200, { applicationVersion: '6.0.0' });
        return;
      }
      writeJson(res, 404, { error: 'not found' });
    },
  );
  await new Promise<void>((resolve) => real.listen(0, '127.0.0.1', resolve));
  const port = (real.address() as AddressInfo).port;

  const evil: HttpsServer = createHttpsServer({ cert: MAIL_CERT, key: MAIL_KEY }, (_req, res) => {
    evilRequests += 1;
    writeJson(res, 200, { applicationVersion: '6.0.0' });
  });
  await new Promise<void>((resolve) => evil.listen(port, '127.0.0.2', resolve));

  return {
    port,
    askedWithoutKey,
    get evilRequests() {
      return evilRequests;
    },
    async close() {
      real.closeAllConnections();
      evil.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => real.close(() => resolve())),
        new Promise<void>((resolve) => evil.close(() => resolve())),
      ]);
    },
  };
}

async function startFakeFrigateTls() {
  const users = new Map<string, { password: string; role: string }>([
    ['admin', { password: FRIGATE_ADMIN_PW, role: 'admin' }],
  ]);
  const created: Array<{ username: string; password: string; role: string }> = [];
  const sessions = new Map<string, string>();

  const server: HttpsServer = createHttpsServer(
    { cert: SELF_SIGNED_CERT_A, key: SELF_SIGNED_KEY_A },
    async (req, res) => {
      const body = await readBody(req);
      const cookie = String(req.headers.cookie ?? '');
      const tokenMatch = /frigate_token=([^;\s]+)/.exec(cookie);
      const currentUser = tokenMatch?.[1] ? sessions.get(tokenMatch[1]) : undefined;

      if (req.method === 'POST' && req.url === '/api/login') {
        const parsed = JSON.parse(body || '{}') as { user?: string; password?: string };
        const rec = parsed.user ? users.get(parsed.user) : undefined;
        if (!rec || rec.password !== parsed.password) {
          writeJson(res, 401, { message: 'invalid credentials' });
          return;
        }
        const tok = `ftok_${randomBytes(12).toString('hex')}`;
        sessions.set(tok, parsed.user as string);
        writeJson(
          res,
          200,
          { success: true },
          { 'set-cookie': [`frigate_token=${tok}; Path=/; HttpOnly; Secure`] },
        );
        return;
      }
      if (req.method === 'GET' && req.url === '/api/logout') {
        if (tokenMatch?.[1]) sessions.delete(tokenMatch[1]);
        writeJson(res, 200, { success: true });
        return;
      }
      if (!currentUser) {
        writeJson(res, 401, { message: 'auth required' });
        return;
      }
      const userRec = users.get(currentUser);
      if (req.method === 'GET' && req.url === '/api/profile') {
        writeJson(res, 200, { username: currentUser, role: userRec?.role ?? 'viewer' });
        return;
      }
      if (req.method === 'GET' && req.url === '/api/users') {
        if (userRec?.role !== 'admin') {
          writeJson(res, 403, { message: 'forbidden' });
          return;
        }
        writeJson(
          res,
          200,
          [...users.entries()].map(([username, info]) => ({ username, role: info.role })),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/api/users') {
        if (userRec?.role !== 'admin') {
          writeJson(res, 403, { message: 'forbidden' });
          return;
        }
        const parsed = JSON.parse(body || '{}') as { username: string; password: string; role: string };
        if (users.has(parsed.username)) {
          writeJson(res, 409, { message: 'username already exists' });
          return;
        }
        users.set(parsed.username, { password: parsed.password, role: parsed.role });
        created.push(parsed);
        writeJson(res, 201, { success: true });
        return;
      }
      writeJson(res, 404, { message: 'not found' });
    },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    created,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function startFakeOpenFrigateHttp() {
  const server = createHttpServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/version') {
      writeJson(res, 200, '0.15.0');
      return;
    }
    writeJson(res, 404, { message: 'not found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function startFakeVictronGx() {
  const holding = new Array<number>(1024).fill(0);
  const serial = 'c0619ab1d2e3';
  for (let i = 0; i < serial.length; i += 2) {
    holding[800 + i / 2] = (serial.charCodeAt(i) << 8) | serial.charCodeAt(i + 1);
  }
  const server = await startFakeModbus({
    holding,
    input: new Array<number>(1024).fill(0),
    coil: new Array<boolean>(1024).fill(false),
    discrete: new Array<boolean>(1024).fill(false),
  });
  server.knobs.unitIds = [100];
  return server;
}

async function startFakeVictronEvcs() {
  const words = new Map<number, number>([
    [5000, 0xc023],
    [5007, 0x0001],
    [5008, 0x2202],
  ]);
  const server: TcpServer = createTcpServer((socket) => {
    socket.on('error', () => {});
    socket.on('data', (raw) => {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (chunk.length < 12) return;
      const tid = chunk.readUInt16BE(0);
      const unitId = chunk[6] ?? 0;
      const fc = chunk[7] ?? 0;
      const address = chunk.readUInt16BE(8);
      const quantity = chunk.readUInt16BE(10);
      if (unitId !== 1 || fc !== 3) return;
      const payload = Buffer.alloc(2 + quantity * 2);
      payload[0] = 3;
      payload[1] = quantity * 2;
      for (let i = 0; i < quantity; i++) {
        payload.writeUInt16BE(words.get(address + i) ?? 0, 2 + i * 2);
      }
      const frame = Buffer.alloc(7 + payload.length);
      frame.writeUInt16BE(tid, 0);
      frame.writeUInt16BE(0, 2);
      frame.writeUInt16BE(payload.length + 1, 4);
      frame[6] = unitId;
      payload.copy(frame, 7);
      socket.write(frame);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/* Suite ----------------------------------------------------------------------------------------------------------- */

describe('bringing Whombat connections along to Whombat Home (integration + secret canary)', () => {
  const homeBox = makeHomeBox(7);
  const otherBox = makeHomeBox(8);
  const ownerPasskey = new SoftwareAuthenticator();

  let esphomeStub: Awaited<ReturnType<typeof startFakeEsphome>>;
  let unifiProtectStub: Awaited<ReturnType<typeof startFakeUnifiTls>>;
  let unifiNetStub: Awaited<ReturnType<typeof startFakeUnifiTls>>;
  let unpinnedUnifiStub: Awaited<ReturnType<typeof startFakeUnpinnedUnifiPair>>;
  let frigateTlsStub: Awaited<ReturnType<typeof startFakeFrigateTls>>;
  let frigateOpenStub: Awaited<ReturnType<typeof startFakeOpenFrigateHttp>>;
  let victronGxStub: FakeModbus;
  let victronEvcsStub: Awaited<ReturnType<typeof startFakeVictronEvcs>>;

  let ownerEnrolled: Awaited<ReturnType<typeof m.enroll>>;
  let owner: TestSessionClient;
  let ownerSecondDevice: TestSessionClient;
  let member: TestSessionClient;
  let adminMember: TestSessionClient;

  let esphomeId = '';
  let frigateOpenId = '';
  let unifiCustomPortId = '';
  let victronCustomPortId = '';
  let unifiProtectId = '';
  let unifiNetworkId = '';
  let unifiUnpinnedId = '';
  let frigateTlsId = '';
  let frigateUnpinnedId = '';
  let victronGxId = '';
  let victronEvcsId = '';
  let unrelatedId = '';

  const capturedLogs: string[] = [];
  const refusalLogs: Array<Record<string, unknown>> = [];
  const securityPushes: Array<{ accountIds: readonly string[]; what: string; notice: SecurityNotice }> = [];
  const capturedFrames: string[] = [];
  const capturedAllResponses: string[] = [];
  const capturedErrorsAndAudit: string[] = [];
  const issuedTickets: string[] = [];
  const sealedValues: SealedLogin[] = [];

  const registerPasskey = async (
    client: TestSessionClient,
    authenticator: SoftwareAuthenticator,
    name: string,
  ) => {
    // Once there is one, the owner touches it before another is added (PK-15).
    await touchFirst(client, { keys: [ownerPasskey], origin: HOSTED_ORIGIN });
    const regBegin = (await client.request('passkey.register.begin', {})) as unknown as {
      output: { applianceNonce: string; rpId: string; user: { id: string } };
    };
    expect(regBegin.output.rpId).toBe(HOSTED_RP_ID);
    const controlNonce = randomBytes(32).toString('hex');
    const regResp = authenticator.create({
      rpId: HOSTED_RP_ID,
      origin: HOSTED_ORIGIN,
      challenge: passkeyRegisterChallengeBase64url({
        controlNonce,
        applianceNonce: regBegin.output.applianceNonce,
        appliance: m.appliance.peerId,
      }),
      userId: regBegin.output.user.id,
    });
    const registered = (await client.request('passkey.register', {
      controlNonce,
      response: regResp,
      name,
    })) as unknown as { t: string };
    expect(registered.t).toBe('result');
  };

  const ask = async (
    client: TestSessionClient,
    call: string,
    input: unknown,
    opts: { minor?: number; lang?: 'en' | 'nl' } = {},
  ) => {
    const res = (await client.request('homeBox.call', {
      api: { major: HOME_API.major, minor: opts.minor ?? HOME_API.minor },
      lang: opts.lang ?? 'en',
      call,
      input,
    })) as unknown as Answer;
    const serialized = `${call}: ${JSON.stringify(res)}`;
    capturedAllResponses.push(serialized);
    // Everything except `bring.begin` (which returns the ticket) and `bring.handOver` ok (which returns sealed logins)
    // must also never hold a ticket or sealed ciphertext.
    if (!res.output?.ok || (call !== 'bring.begin' && call !== 'bring.handOver')) {
      capturedErrorsAndAudit.push(serialized);
    }
    return res;
  };

  /**
   * Rewrites only the fixed Home port (`443`, `8971`, `502`) to our ephemeral loopback stub ports while keeping every
   * real outbound check, custody decryption, pinned TLS leaf certificate verification, session cookie login, and
   * Modbus TCP read intact.
   */
  function loopbackPortDeps(): HomeBringOptions {
    const portMap: Record<string, number> = {
      'unifi.home.test': unifiProtectStub.port,
      'unifi-net.home.test': unifiNetStub.port,
      'frigate.home.test': frigateTlsStub.port,
      'gx.home.test': victronGxStub.port,
      'evcs.home.test': victronEvcsStub.port,
    };
    const rewriteUrl = (rawUrl: string): string => {
      const u = new URL(rawUrl);
      if (u.hostname === 'pve.home.test') {
        u.port = String(u.port === '8971' ? frigateTlsStub.port : unpinnedUnifiStub.port);
        return u.toString();
      }
      const stubPort = portMap[u.hostname];
      if (stubPort) u.port = String(stubPort);
      return u.toString();
    };
    const rewriteRow = (row: CatalogConnectionRow): CatalogConnectionRow => ({
      ...row,
      baseUrl: rewriteUrl(row.baseUrl),
    });
    return {
      signedFetch: (services, row, req, deadlineMs) =>
        defaultSignedFetch(services, rewriteRow(row), { ...req, url: rewriteUrl(req.url) }, deadlineMs),
      unsignedFetch: (services, row, req, deadlineMs) =>
        defaultUnsignedFetch(services, rewriteRow(row), { ...req, url: rewriteUrl(req.url) }, deadlineMs),
      checkModbus: (services, catalogId, baseUrl, at) =>
        modbusCheck(services, catalogId, rewriteUrl(baseUrl), at),
    };
  }

  beforeAll(async () => {
    [
      esphomeStub,
      unifiProtectStub,
      unifiNetStub,
      unpinnedUnifiStub,
      frigateTlsStub,
      frigateOpenStub,
      victronGxStub,
      victronEvcsStub,
    ] = await Promise.all([
      startFakeEsphome(),
      startFakeUnifiTls(UNIFI_API_KEY, 'UNVRPRO'),
      startFakeUnifiTls(UNIFI_NET_API_KEY, 'UDMPRO'),
      startFakeUnpinnedUnifiPair(UNIFI_UNPINNED_KEY),
      startFakeFrigateTls(),
      startFakeOpenFrigateHttp(),
      startFakeVictronGx(),
      startFakeVictronEvcs(),
    ]);

    // Capture every log line emitted through `services.log` for the secret canary and refusal-op checks.
    const origLog = m.t.services.log;
    m.t.services.log = {
      info: (obj, msg) => {
        capturedLogs.push(`info: ${JSON.stringify([obj, msg])}`);
        if (msg === 'passkey ceremony refused' && obj && typeof obj === 'object') {
          refusalLogs.push(obj as Record<string, unknown>);
        }
        origLog.info(obj, msg);
      },
      warn: (obj, msg) => {
        capturedLogs.push(`warn: ${JSON.stringify([obj, msg])}`);
        origLog.warn(obj, msg);
      },
      error: (obj, msg) => {
        capturedLogs.push(`error: ${JSON.stringify([obj, msg])}`);
        origLog.error(obj, msg);
      },
      debug: (obj, msg) => {
        capturedLogs.push(`debug: ${JSON.stringify([obj, msg])}`);
        origLog.debug(obj, msg);
      },
    };
    m.t.services.bus.onFrame((frame) => capturedFrames.push(JSON.stringify(frame)));

    const push = m.runtime.trust.push;
    if (push) {
      const origSecurity = push.security.bind(push);
      push.security = async (accountIds, what, notice) => {
        securityPushes.push({ accountIds: [...accountIds], what, notice });
        return origSecurity(accountIds, what, notice);
      };
    }

    const HOSTS: Record<string, string[]> = {
      'esphome.home.test': ['10.100.20.30'],
      'plug.home.test': ['10.100.20.43'],
      'frigate-open.home.test': ['10.100.20.25'],
      'unifi-custom.home.test': ['10.100.20.15'],
      'gx-custom.home.test': ['10.100.20.55'],
      'unifi.home.test': ['10.100.20.10'],
      'unifi-net.home.test': ['10.100.20.11'],
      'pve.home.test': ['10.100.20.12', '10.100.20.66'],
      'frigate.home.test': ['10.100.20.20'],
      'gx.home.test': ['10.100.20.50'],
      'evcs.home.test': ['10.100.20.51'],
    };

    m.runtime.trust.ways = () => TEST_WAYS;
    useVaultNetForTests(m.t.services, {
      resolve: async (host) => {
        const ips = HOSTS[host];
        if (!ips) throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
        return ips.map((address) => ({ address, family: 4 }));
      },
      dialAddress: (address) =>
        address === '10.100.20.66' ? '127.0.0.2' : address.startsWith('10.100.20.') ? '127.0.0.1' : address,
      ca: SELF_SIGNED_CERT_A,
      deviceTimeoutMs: 2_000,
    });

    ownerEnrolled = await m.enroll(IDS.mara);
    owner = await m.client(ownerEnrolled);
    ownerSecondDevice = await m.client(await m.enroll(IDS.mara));

    // Enroll one plain member and one admin member to prove neither can call `bring.*`.
    const memberInvite = (await owner.request('members.invite', {
      name: 'Teo',
      access: 'talk',
    })) as unknown as {
      output: { secret: string };
    };
    member = await m.client(testIdentity());
    await member.request('enroll.invite.accept', {
      secret: memberInvite.output.secret,
      name: 'Teo',
      endpoint: { label: 'Teo browser', platform: 'web' },
    });

    const adminInvite = (await owner.request('members.invite', {
      name: 'Nadia',
      access: 'talk',
      role: 'admin',
    })) as unknown as {
      output: { secret: string };
    };
    adminMember = await m.client(testIdentity());
    await adminMember.request('enroll.invite.accept', {
      secret: adminInvite.output.secret,
      name: 'Nadia',
      endpoint: { label: 'Nadia browser', platform: 'web' },
    });

    // Before the owner registers any passkey, bring.begin MUST refuse with passkey_required, issue no ticket,
    // seal nothing, and write no audit event (checked again inside the test before registering).

    // Insert real catalog connections into Postgres with real custody encryption.
    const frigateAuth = catalogEntry('frigate')?.signIn.find((s) => s.kind === 'token')?.auth ?? null;
    const unifiAuth = { type: 'header' as const, name: 'X-API-KEY', template: '{secret}' };

    esphomeId = await insertConnection(m.t.services, {
      catalogId: 'esphome',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'ESPHome Builder',
      fields: { url: `http://esphome.home.test:${esphomeStub.port}`, username: 'esphome_admin' },
      signIn: 'token',
      auth: { type: 'basic', usernameField: 'username' },
      secret: ESPHOME_PW,
    });
    frigateOpenId = await insertConnection(m.t.services, {
      catalogId: 'frigate',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Frigate Open 5000',
      handle: 'frigate-open',
      fields: { url: `http://frigate-open.home.test:${frigateOpenStub.port}` },
      signIn: 'none',
      auth: null,
      secret: null,
    });
    unifiCustomPortId = await insertConnection(m.t.services, {
      catalogId: 'unifi_protect',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'UniFi Custom Port',
      handle: 'protect-custom',
      fields: { url: 'https://unifi-custom.home.test:8443', fingerprint: PIN_A },
      signIn: 'token',
      auth: unifiAuth,
      secret: 'custom-port-unused-key',
    });
    victronCustomPortId = await insertConnection(m.t.services, {
      catalogId: 'victron',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Victron Custom Port',
      handle: 'victron-custom',
      fields: { url: 'http://gx-custom.home.test:1502' },
      signIn: 'none',
      auth: null,
      secret: null,
    });
    unrelatedId = await insertConnection(m.t.services, {
      catalogId: 'grafana',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Private Grafana',
      fields: { url: 'http://10.100.20.99:3000' },
      signIn: 'token',
      secret: 'grafana-unrelated-token',
    });

    // Fixed-port connections probed and handed over against real TLS / Modbus stubs.
    unifiProtectId = await insertConnection(m.t.services, {
      catalogId: 'unifi_protect',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Front Door Protect',
      fields: { url: 'https://unifi.home.test', fingerprint: PIN_A },
      signIn: 'token',
      auth: unifiAuth,
      secret: UNIFI_API_KEY,
    });
    unifiNetworkId = await insertConnection(m.t.services, {
      catalogId: 'unifi_network',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Garage Console',
      fields: { url: 'https://unifi-net.home.test', fingerprint: PIN_A },
      signIn: 'token',
      auth: unifiAuth,
      secret: UNIFI_NET_API_KEY,
    });
    unifiUnpinnedId = await insertConnection(m.t.services, {
      catalogId: 'unifi_protect',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Barn Protect',
      handle: 'protect-unpinned',
      fields: { url: 'https://pve.home.test' },
      signIn: 'token',
      auth: unifiAuth,
      secret: UNIFI_UNPINNED_KEY,
    });
    // Sign in once against our real TLS Frigate stub using the admin password so the stored session cookie is real
    // (because `sessionSignIn` re-reads port 8971 from Postgres, while unprivileged tests use ephemeral ports).
    const frigateLoginRes = await defaultUnsignedFetch(
      m.t.services,
      {
        fields: { fingerprint: PIN_A },
      } as unknown as CatalogConnectionRow,
      {
        method: 'POST',
        url: `https://frigate.home.test:${frigateTlsStub.port}/api/login`,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user: 'admin', password: FRIGATE_ADMIN_PW }),
      },
      5_000,
    );
    expect(frigateLoginRes.status).toBe(200);
    const setCookie = frigateLoginRes.headers['set-cookie'];
    const cookieHeader = Array.isArray(setCookie) ? setCookie.join('; ') : String(setCookie ?? '');
    const frigateSessionToken = /frigate_token=([^;\s]+)/.exec(cookieHeader)?.[1];
    if (!frigateSessionToken) throw new Error('expected frigate_token from real TLS stub');

    frigateTlsId = await insertConnection(m.t.services, {
      catalogId: 'frigate',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Backyard Frigate',
      fields: { url: 'https://frigate.home.test:8971', username: 'admin', fingerprint: PIN_A },
      signIn: 'token',
      auth: frigateAuth,
      secret: FRIGATE_ADMIN_PW,
      accessToken: frigateSessionToken,
      accessExpiresAt: new Date(m.t.services.clock().getTime() + 60 * 60_000),
    });
    frigateUnpinnedId = await insertConnection(m.t.services, {
      catalogId: 'frigate',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Sideyard Frigate',
      handle: 'frigate-unpinned',
      fields: { url: 'https://pve.home.test:8971', username: 'admin' },
      signIn: 'token',
      auth: frigateAuth,
      secret: FRIGATE_ADMIN_PW,
      accessToken: frigateSessionToken,
      accessExpiresAt: new Date(m.t.services.clock().getTime() + 60 * 60_000),
    });
    victronGxId = await insertConnection(m.t.services, {
      catalogId: 'victron',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Cerbo GX',
      fields: { url: 'http://gx.home.test:502' },
      signIn: 'none',
      auth: null,
      secret: null,
    });
    victronEvcsId = await insertConnection(m.t.services, {
      catalogId: 'victron_evcs',
      burrowId: TEST_BURROW_ID,
      connectedById: IDS.mara,
      label: 'Driveway Charger',
      fields: { url: 'http://evcs.home.test:502' },
      signIn: 'none',
      auth: null,
      secret: null,
    });
  });

  afterAll(async () => {
    await Promise.all([
      esphomeStub?.close(),
      unifiProtectStub?.close(),
      unifiNetStub?.close(),
      unpinnedUnifiStub?.close(),
      frigateTlsStub?.close(),
      frigateOpenStub?.close(),
      victronGxStub?.close(),
      victronEvcsStub?.close(),
    ]);
  });

  it('refuses bring.begin with passkey_required when no passkey works (none, plain-http, made-up origin, other RP), then runs day-1 owner passkey-confirmed hand-over over real homeBox.call', async () => {
    // Make Mara a newly created account (< 24h old) so registering her first passkey works immediately (new owner isn't stuck).
    await m.t.services.db
      .update(accounts)
      .set({ createdAt: new Date(m.t.services.clock().getTime() - 5 * 60_000) })
      .where(eq(accounts.id, ownerEnrolled.accountId));
    const receiptsBeforeNoPasskey = (await m.t.services.db.select().from(commandReceipts)).length;
    const handOverAuditCount = async () =>
      (await m.t.services.db.select().from(events).where(eq(events.type, 'connection.handed_over'))).length;

    // 0a. Owner has NO passkey yet -> passkey_required, no ticket, nothing sealed, nothing in audit log.
    expect(
      (
        await ask(owner, 'bring.begin', {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [esphomeId],
        })
      ).output,
    ).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'bring', problem: 'passkey_required' },
    });
    expect(await handOverAuditCount()).toBe(0);
    expect((await m.t.services.db.select().from(commandReceipts)).length).toBe(receiptsBeforeNoPasskey);

    // Register a real owner passkey under `app.whombat.com` and confirm the fixed security push fires.
    // Because Mara's account is less than 24 hours old, this day-1 passkey counts immediately so a new owner isn't stuck.
    const pushesBeforeReg = securityPushes.length;
    await registerPasskey(owner, ownerPasskey, 'Owner Touch ID');
    expect(securityPushes.slice(pushesBeforeReg)).toEqual([
      {
        accountIds: [ownerEnrolled.accountId],
        what: `passkey-registered:${ownerPasskey.id}`,
        notice: SECURITY_NOTICES.passkeyRegistered,
      },
    ]);

    // Measure receipts after `passkey.register` so we assert `bring.*` itself writes zero command receipts.
    const receiptsBefore = (await m.t.services.db.select().from(commandReceipts)).length;

    // 0b. Plain-HTTP browser page (insecure context) -> passkey_required, no ticket, nothing in audit log.
    const plainHttpBrowser = await m.client(ownerEnrolled, {
      transport: {
        via: 'direct',
        network: 'lan',
        tls: false,
        door: 'open',
        page: { origin: 'http://whombat.local', secureContext: false },
      },
    });
    expect(
      (
        await ask(plainHttpBrowser, 'bring.begin', {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [esphomeId],
        })
      ).output,
    ).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'bring', problem: 'passkey_required' },
    });

    // 0c. Made-up HTTPS Origin over a direct connection -> passkey_required, no ticket, nothing in audit log.
    const foreignBrowser = await m.client(ownerEnrolled, {
      transport: {
        via: 'direct',
        network: 'lan',
        tls: true,
        door: 'open',
        page: { origin: 'https://other.example', secureContext: true },
      },
    });
    expect(
      (
        await ask(foreignBrowser, 'bring.begin', {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [esphomeId],
        })
      ).output,
    ).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'bring', problem: 'passkey_required' },
    });

    // 0d. Passkey exists only under `app.whombat.com`, not `whombat.app` -> passkey_required, no ticket, nothing in audit log.
    expect(
      (
        await ask(owner, 'bring.begin', {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [esphomeId],
          rpId: 'whombat.app',
        })
      ).output,
    ).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'bring', problem: 'passkey_required' },
    });

    // None of those four refusals created a ticket or wrote anything to the audit log.
    const refusedLock = makeLock(homeBox, {
      lock: 'lk_n2p3q4r5s6t7u2v3',
      family: 'esphome',
      address: '10.100.20.41',
      certificate: null,
    });
    for (const c of [owner, plainHttpBrowser, foreignBrowser]) {
      expect(
        (
          await ask(c, 'bring.handOver', {
            ticket: `bt_${'A'.repeat(43)}`,
            items: [
              {
                connection: esphomeId,
                device: esphomeDeviceRef(esphomeId, 'kitchen.yaml'),
                lock: refusedLock.lock,
              },
            ],
          })
        ).output,
      ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'expired' } });
    }
    expect(await handOverAuditCount()).toBe(0);

    // 1. Live `bring.candidates` over real `homeBox.call` (zero dep overrides):
    // ESPHome connects over real WS with auth/login; unauthenticated Frigate answers `no_login`; non-Home ports answer
    // `unreachable`; Grafana is completely absent.
    const listed = await ask(owner, 'bring.candidates', {});
    expect(listed.output?.ok).toBe(true);
    const { candidates } = BringCandidates.parse(listed.output?.output);
    expect(candidates.map((c) => c.connection)).not.toContain(unrelatedId);

    const esp = candidates.find((c) => c.connection === esphomeId);
    expect(esp).toEqual({
      connection: esphomeId,
      family: 'esphome',
      name: 'ESPHome Builder',
      about: null,
      address: null,
      certificate: null,
      login: 'own',
      state: 'ready',
      devices: [
        {
          device: esphomeDeviceRef(esphomeId, 'kitchen.yaml'),
          name: 'Kitchen Sensor',
          address: '10.100.20.41',
        },
        {
          device: esphomeDeviceRef(esphomeId, 'plug.yaml'),
          name: 'Hall Plug',
          address: '10.100.20.43',
        },
      ],
    });
    expect(candidates.find((c) => c.connection === frigateOpenId)).toMatchObject({
      family: 'frigate',
      address: '10.100.20.25',
      certificate: null,
      login: 'made',
      state: 'no_login',
    });
    expect(candidates.find((c) => c.connection === unifiCustomPortId)).toMatchObject({
      family: 'unifi_protect',
      certificate: null,
      state: 'unreachable',
    });
    expect(candidates.find((c) => c.connection === victronCustomPortId)).toMatchObject({
      family: 'victron',
      state: 'unreachable',
    });

    // 2. Real `bring.begin` returns passkey options for the registered owner passkey.
    const begunRes = await ask(owner, 'bring.begin', {
      box: homeBox.peerId,
      home: 'Linden Lane',
      connections: [esphomeId],
    });
    expect(begunRes.output?.ok).toBe(true);
    const begun = BringBegun.parse(begunRes.output?.output);
    issuedTickets.push(begun.ticket);
    expect(begun.passkey).not.toBeNull();
    expect(begun.passkey?.rpId).toBe(HOSTED_RP_ID);
    expect(begun.passkey?.allowCredentials.map((c) => c.id)).toContain(ownerPasskey.id);

    const expectedChallenge = passkeyBringChallengeBase64url({
      ticket: begun.ticket,
      endpoint: ownerEnrolled.peerId,
      box: homeBox.peerId,
      connections: [esphomeId],
    });
    expect(begun.passkey?.challenge).toBe(expectedChallenge);

    const kitchenLock = makeLock(homeBox, {
      lock: 'lk_k2m3n4p5q6r7s2t3',
      family: 'esphome',
      address: '10.100.20.41',
      certificate: null,
    });
    const plugLock = makeLock(homeBox, {
      lock: 'lk_m3n4p5q6r7s2t3u4',
      family: 'esphome',
      address: '10.100.20.43',
      certificate: null,
    });

    // Missing touch is refused with `passkey_required`; ticket stays alive for the real touch.
    const missingTouch = await ask(owner, 'bring.handOver', {
      ticket: begun.ticket,
      items: [
        {
          connection: esphomeId,
          device: esphomeDeviceRef(esphomeId, 'kitchen.yaml'),
          lock: kitchenLock.lock,
        },
      ],
    });
    expect(missingTouch.output).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'bring', problem: 'passkey_required' },
    });

    // Another enrolled session of the SAME owner cannot use this session's ticket.
    const otherSessionRes = await ask(ownerSecondDevice, 'bring.handOver', {
      ticket: begun.ticket,
      items: [
        {
          connection: esphomeId,
          device: esphomeDeviceRef(esphomeId, 'kitchen.yaml'),
          lock: kitchenLock.lock,
        },
      ],
    });
    expect(otherSessionRes.output).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'bring', problem: 'expired' },
    });

    // Real WebAuthn assertion over `passkeyBringChallenge` succeeds, seals Kitchen Sensor's Noise key, and pushes once.
    const sharedPushesBeforeFirst = securityPushes.filter(
      (p) => p.notice === SECURITY_NOTICES.connectionsShared,
    ).length;
    const realTouch = ownerPasskey.get({
      rpId: HOSTED_RP_ID,
      origin: HOSTED_ORIGIN,
      challenge: expectedChallenge,
    });
    const firstHandOver = await ask(owner, 'bring.handOver', {
      ticket: begun.ticket,
      touch: realTouch,
      items: [
        {
          connection: esphomeId,
          device: esphomeDeviceRef(esphomeId, 'kitchen.yaml'),
          lock: kitchenLock.lock,
        },
      ],
    });
    expect(firstHandOver.output?.ok).toBe(true);
    const out1 = BringHandedOver.parse(firstHandOver.output?.output);
    expect(out1.items[0]?.status).toBe('sealed');
    if (out1.items[0]?.status !== 'sealed') throw new Error('expected sealed');
    sealedValues.push(out1.items[0].login);
    expect(await openSealedLogin(kitchenLock.lock, out1.items[0].login, kitchenLock.lockPrivateKey)).toEqual({
      kind: 'noise_key',
      key: ESPHOME_NOISE_KEY,
    });
    expect(securityPushes.filter((p) => p.notice === SECURITY_NOTICES.connectionsShared).length).toBe(
      sharedPushesBeforeFirst + 1,
    );

    // Replaying a touch on an already-confirmed ticket answers `passkey_failed` WITHOUT burning the ticket,
    // so a follow-up call without `touch` still seals the next device cleanly.
    const replayedTouch = await ask(owner, 'bring.handOver', {
      ticket: begun.ticket,
      touch: realTouch,
      items: [
        { connection: esphomeId, device: esphomeDeviceRef(esphomeId, 'plug.yaml'), lock: plugLock.lock },
      ],
    });
    expect(replayedTouch.output).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'bring', problem: 'passkey_failed' },
    });

    const secondHandOver = await ask(owner, 'bring.handOver', {
      ticket: begun.ticket,
      items: [
        { connection: esphomeId, device: esphomeDeviceRef(esphomeId, 'plug.yaml'), lock: plugLock.lock },
      ],
    });
    expect(secondHandOver.output?.ok).toBe(true);
    const out2 = BringHandedOver.parse(secondHandOver.output?.output);
    expect(out2.items[0]?.status).toBe('sealed');
    if (out2.items[0]?.status !== 'sealed') throw new Error('expected sealed');
    sealedValues.push(out2.items[0].login);
    expect(await openSealedLogin(plugLock.lock, out2.items[0].login, plugLock.lockPrivateKey)).toEqual({
      kind: 'noise_key',
      key: ESPHOME_NOISE_KEY,
    });

    // Wrong touch (signed for another challenge) burns an unconfirmed ticket immediately.
    const begun2 = BringBegun.parse(
      (
        await ask(owner, 'bring.begin', {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [esphomeId],
        })
      ).output?.output,
    );
    issuedTickets.push(begun2.ticket);
    const wrongTouch = ownerPasskey.get({
      rpId: HOSTED_RP_ID,
      origin: HOSTED_ORIGIN,
      challenge: passkeyBringChallengeBase64url({
        ticket: begun2.ticket,
        endpoint: ownerEnrolled.peerId,
        box: otherBox.peerId,
        connections: [esphomeId],
      }),
    });
    expect(
      (
        await ask(owner, 'bring.handOver', {
          ticket: begun2.ticket,
          touch: wrongTouch,
          items: [
            {
              connection: esphomeId,
              device: esphomeDeviceRef(esphomeId, 'kitchen.yaml'),
              lock: kitchenLock.lock,
            },
          ],
        })
      ).output,
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'passkey_failed' } });
    // Even a valid touch now gets `expired` because the failed touch burned the ticket.
    const validTouch2 = ownerPasskey.get({
      rpId: HOSTED_RP_ID,
      origin: HOSTED_ORIGIN,
      challenge: passkeyBringChallengeBase64url({
        ticket: begun2.ticket,
        endpoint: ownerEnrolled.peerId,
        box: homeBox.peerId,
        connections: [esphomeId],
      }),
    });
    expect(
      (
        await ask(owner, 'bring.handOver', {
          ticket: begun2.ticket,
          touch: validTouch2,
          items: [
            {
              connection: esphomeId,
              device: esphomeDeviceRef(esphomeId, 'kitchen.yaml'),
              lock: kitchenLock.lock,
            },
          ],
        })
      ).output,
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'expired' } });

    // Members and admins are refused with `not_allowed`; Home API minor 61 gets `unknown_call`; other calls get `not_implemented`.
    for (const nonOwner of [member, adminMember]) {
      for (const call of ['bring.candidates', 'bring.begin', 'bring.handOver'] as const) {
        const input =
          call === 'bring.candidates'
            ? {}
            : call === 'bring.begin'
              ? { box: homeBox.peerId, home: 'Linden Lane', connections: [esphomeId] }
              : {
                  ticket: begun.ticket,
                  items: [
                    {
                      connection: esphomeId,
                      device: esphomeDeviceRef(esphomeId, 'kitchen.yaml'),
                      lock: kitchenLock.lock,
                    },
                  ],
                };
        expect((await ask(nonOwner, call, input)).output).toEqual({
          ok: false,
          api: HOME_API,
          error: { code: 'not_allowed', need: 'owner' },
        });
      }
    }
    expect((await ask(owner, 'bring.candidates', {}, { minor: 61 })).output).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'unknown_call', call: 'bring.candidates' },
    });
    expect(await ask(owner, 'boxes', {})).toMatchObject({ t: 'error', code: 'not_implemented' });

    // No command receipts were created.
    expect((await m.t.services.db.select().from(commandReceipts)).length).toBe(receiptsBefore);
  });

  it('K1 & K2: enforces 24-hour passkey maturity on established accounts, answers passkey_new, pushes fixed notices, and logs refusals as bring.handOver', async () => {
    const now = m.t.services.clock();
    // Use a fresh enrolled device of Mara's so this suite has its own `homeBox.call` rate-limit bucket.
    const k1Enrolled = await m.enroll(IDS.mara);
    const k1Owner = await m.client(k1Enrolled);

    // Age Mara's account (10 days old) and her original passkey (2 days old) in Postgres.
    await m.t.services.db
      .update(accounts)
      .set({ createdAt: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1_000) })
      .where(eq(accounts.id, ownerEnrolled.accountId));
    await m.t.services.db
      .update(appliancePasskeys)
      .set({ createdAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1_000) })
      .where(eq(appliancePasskeys.id, ownerPasskey.id));

    const auditCount = async () =>
      (await m.t.services.db.select().from(events).where(eq(events.type, 'connection.handed_over'))).length;
    const sharedPushCount = () =>
      securityPushes.filter((p) => p.notice === SECURITY_NOTICES.connectionsShared).length;

    const auditBefore = await auditCount();
    const sharedBefore = sharedPushCount();

    // K1: a passkey added a moment ago fires `passkeyRegistered`, is excluded from `allowCredentials`,
    // and cannot confirm `bring.handOver` even when it signs the exact challenge.
    const newPasskey = new SoftwareAuthenticator();
    const pushesBeforeNew = securityPushes.length;
    await registerPasskey(k1Owner, newPasskey, 'Added Just Now');
    expect(securityPushes.slice(pushesBeforeNew)).toEqual([
      {
        accountIds: [ownerEnrolled.accountId],
        what: `passkey-registered:${newPasskey.id}`,
        notice: SECURITY_NOTICES.passkeyRegistered,
      },
    ]);

    const begunMature = BringBegun.parse(
      (
        await ask(k1Owner, 'bring.begin', {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [esphomeId],
        })
      ).output?.output,
    );
    issuedTickets.push(begunMature.ticket);
    expect(begunMature.passkey.allowCredentials.map((c) => c.id)).toEqual([ownerPasskey.id]);
    expect(begunMature.passkey.allowCredentials.some((c) => c.id === newPasskey.id)).toBe(false);

    const kLock = makeLock(homeBox, {
      lock: 'lk_k2m3n4p5q6r7s2t4',
      family: 'esphome',
      address: '10.100.20.41',
      certificate: null,
    });
    const kItem = {
      connection: esphomeId,
      device: esphomeDeviceRef(esphomeId, 'kitchen.yaml'),
      lock: kLock.lock,
    };

    expect(
      (
        await ask(k1Owner, 'bring.handOver', {
          ticket: begunMature.ticket,
          touch: newPasskey.get({
            rpId: HOSTED_RP_ID,
            origin: HOSTED_ORIGIN,
            challenge: begunMature.passkey.challenge,
          }),
          items: [kItem],
        })
      ).output,
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'passkey_failed' } });

    // K2: real touches for remote help, another box, uv=false, or a passkey removed after begin all fail AND log
    // `op: 'bring.handOver'` (never `remoteHelp.start`).
    const refusalsBefore = refusalLogs.length;

    const bHelp = BringBegun.parse(
      (
        await ask(k1Owner, 'bring.begin', {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [esphomeId],
        })
      ).output?.output,
    );
    issuedTickets.push(bHelp.ticket);
    const helpTouch = ownerPasskey.get({
      rpId: HOSTED_RP_ID,
      origin: HOSTED_ORIGIN,
      challenge: passkeyRemoteHelpChallengeBase64url({
        nonce: randomBytes(32).toString('hex'),
        endpoint: k1Enrolled.peerId,
        level: 'look',
        duration: 'hour',
      }),
    });
    expect(
      (await ask(k1Owner, 'bring.handOver', { ticket: bHelp.ticket, touch: helpTouch, items: [kItem] }))
        .output,
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'passkey_failed' } });

    const bOtherBox = BringBegun.parse(
      (
        await ask(k1Owner, 'bring.begin', {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [esphomeId],
        })
      ).output?.output,
    );
    issuedTickets.push(bOtherBox.ticket);
    const otherBoxTouch = ownerPasskey.get({
      rpId: HOSTED_RP_ID,
      origin: HOSTED_ORIGIN,
      challenge: passkeyBringChallengeBase64url({
        ticket: bOtherBox.ticket,
        endpoint: k1Enrolled.peerId,
        box: otherBox.peerId,
        connections: [esphomeId],
      }),
    });
    expect(
      (
        await ask(k1Owner, 'bring.handOver', {
          ticket: bOtherBox.ticket,
          touch: otherBoxTouch,
          items: [kItem],
        })
      ).output,
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'passkey_failed' } });

    const bNoUv = BringBegun.parse(
      (
        await ask(k1Owner, 'bring.begin', {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [esphomeId],
        })
      ).output?.output,
    );
    issuedTickets.push(bNoUv.ticket);
    const noUvTouch = ownerPasskey.get({
      rpId: HOSTED_RP_ID,
      origin: HOSTED_ORIGIN,
      challenge: bNoUv.passkey.challenge,
      uv: false,
    });
    expect(
      (await ask(k1Owner, 'bring.handOver', { ticket: bNoUv.ticket, touch: noUvTouch, items: [kItem] }))
        .output,
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'passkey_failed' } });

    const newRefusals = refusalLogs.slice(refusalsBefore);
    expect(newRefusals.length).toBeGreaterThanOrEqual(3);
    expect(newRefusals.every((r) => r.op === 'bring.handOver')).toBe(true);
    expect(refusalLogs.some((r) => r.op === 'remoteHelp.start')).toBe(false);

    // K2d: passkey removed after `bring.begin` -> `passkey_failed` at touch time.
    const removableKey = new SoftwareAuthenticator();
    await registerPasskey(k1Owner, removableKey, 'Removable Mature');
    await m.t.services.db
      .update(appliancePasskeys)
      .set({ createdAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1_000) })
      .where(eq(appliancePasskeys.id, removableKey.id));
    const bRemoved = BringBegun.parse(
      (
        await ask(k1Owner, 'bring.begin', {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [esphomeId],
        })
      ).output?.output,
    );
    issuedTickets.push(bRemoved.ticket);
    const removedTouch = removableKey.get({
      rpId: HOSTED_RP_ID,
      origin: HOSTED_ORIGIN,
      challenge: bRemoved.passkey.challenge,
    });
    await m.t.services.db
      .update(appliancePasskeys)
      .set({ removedAt: now })
      .where(eq(appliancePasskeys.id, removableKey.id));
    expect(
      (await ask(k1Owner, 'bring.handOver', { ticket: bRemoved.ticket, touch: removedTouch, items: [kItem] }))
        .output,
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'passkey_failed' } });

    // K1b: when ONLY the < 24h passkey remains live on an established account, `bring.begin` answers `passkey_new`
    // and issues no ticket.
    await m.t.services.db
      .update(appliancePasskeys)
      .set({ removedAt: now })
      .where(eq(appliancePasskeys.id, ownerPasskey.id));
    expect(
      (
        await ask(k1Owner, 'bring.begin', {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [esphomeId],
        })
      ).output,
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'passkey_new' } });

    // Restore mature `ownerPasskey` and remove `newPasskey`.
    await m.t.services.db
      .update(appliancePasskeys)
      .set({ removedAt: null })
      .where(eq(appliancePasskeys.id, ownerPasskey.id));
    await m.t.services.db
      .update(appliancePasskeys)
      .set({ removedAt: now })
      .where(eq(appliancePasskeys.id, newPasskey.id));

    // A confirmed `bring.handOver` call that seals ZERO items (all problems) sends ZERO `connectionsShared` pushes.
    const bZero = BringBegun.parse(
      (
        await ask(k1Owner, 'bring.begin', {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [esphomeId],
        })
      ).output?.output,
    );
    issuedTickets.push(bZero.ticket);
    const wrongAddrLock = makeLock(homeBox, {
      lock: 'lk_k2m3n4p5q6r7s2t5',
      family: 'esphome',
      address: '10.100.20.99',
      certificate: null,
    });
    const zeroRes = await ask(k1Owner, 'bring.handOver', {
      ticket: bZero.ticket,
      touch: ownerPasskey.get({
        rpId: HOSTED_RP_ID,
        origin: HOSTED_ORIGIN,
        challenge: bZero.passkey.challenge,
      }),
      items: [
        {
          connection: esphomeId,
          device: esphomeDeviceRef(esphomeId, 'kitchen.yaml'),
          lock: wrongAddrLock.lock,
        },
      ],
    });
    expect(zeroRes.output?.ok).toBe(true);
    expect(BringHandedOver.parse(zeroRes.output?.output).items).toEqual([
      { status: 'problem', problem: 'moved' },
    ]);

    expect(await auditCount()).toBe(auditBefore);
    expect(sharedPushCount()).toBe(sharedBefore);
  });

  it('seals UniFi Protect, UniFi Network and Frigate over pinned and unpinned TLS (P1, P12), probes Victron Modbus, records EN/NL signed audit, and leaks zero secrets', async () => {
    const deps = loopbackPortDeps();
    const principal = owner.connection.principal;
    const scope: SessionScope = { claimBegin: null };
    if (!principal) throw new Error('owner session principal missing');

    // 1. Live `bring.candidates` across all six kinds against real TLS, WebSocket and Modbus stubs.
    const listed = await answerHomeBring(
      m.t.services,
      m.runtime.trust,
      principal,
      scope,
      { api: HOME_API, lang: 'en', call: 'bring.candidates', input: {} },
      deps,
    );
    expect(listed.ok).toBe(true);
    if (!listed.ok) throw new Error('candidates failed');
    const { candidates } = BringCandidates.parse(listed.output);
    expect(candidates.find((c) => c.connection === unifiProtectId)).toEqual({
      connection: unifiProtectId,
      family: 'unifi_protect',
      name: 'Front Door Protect',
      about: 'UNVR Pro',
      address: '10.100.20.10',
      certificate: PIN_A,
      login: 'shared',
      state: 'ready',
      devices: [],
    });
    expect(candidates.find((c) => c.connection === unifiNetworkId)).toEqual({
      connection: unifiNetworkId,
      family: 'unifi_protect',
      name: 'Garage Console',
      about: 'Dream Machine Pro',
      address: '10.100.20.11',
      certificate: PIN_A,
      login: 'shared',
      state: 'ready',
      devices: [],
    });
    expect(candidates.find((c) => c.connection === frigateTlsId)).toEqual({
      connection: frigateTlsId,
      family: 'frigate',
      name: 'Backyard Frigate',
      about: null,
      address: '10.100.20.20',
      certificate: PIN_A,
      login: 'made',
      state: 'ready',
      devices: [],
    });
    expect(candidates.find((c) => c.connection === victronGxId)).toEqual({
      connection: victronGxId,
      family: 'victron',
      name: 'Cerbo GX',
      about: null,
      address: '10.100.20.50',
      certificate: null,
      login: 'none',
      state: 'ready',
      devices: [],
    });
    expect(candidates.find((c) => c.connection === victronEvcsId)).toEqual({
      connection: victronEvcsId,
      family: 'charger',
      name: 'Driveway Charger',
      about: 'EVCS 32A V2',
      address: '10.100.20.51',
      certificate: null,
      login: 'none',
      state: 'ready',
      devices: [],
    });

    // 2. Full handover for UniFi Protect (pinned + unpinned multi-A), UniFi Network, and Frigate (pinned + unpinned).
    const begunRes = await answerHomeBring(
      m.t.services,
      m.runtime.trust,
      principal,
      scope,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.begin',
        input: {
          box: homeBox.peerId,
          home: 'Linden Lane',
          connections: [unifiProtectId, unifiNetworkId, frigateTlsId, unifiUnpinnedId, frigateUnpinnedId],
        },
      },
      deps,
    );
    expect(begunRes.ok).toBe(true);
    if (!begunRes.ok) throw new Error('begin failed');
    const begun = BringBegun.parse(begunRes.output);
    issuedTickets.push(begun.ticket);

    const protectLock = makeLock(homeBox, {
      lock: 'lk_p2q3r4s5t6u7v2w3',
      family: 'unifi_protect',
      address: '10.100.20.10',
      certificate: PIN_A,
    });
    const netLock = makeLock(homeBox, {
      lock: 'lk_q3r4s5t6u7v2w3x4',
      family: 'unifi_protect',
      address: '10.100.20.11',
      certificate: PIN_A,
    });
    const frigateLock = makeLock(homeBox, {
      lock: 'lk_r4s5t6u7v2w3x4y5',
      family: 'frigate',
      address: '10.100.20.20',
      certificate: PIN_A,
    });
    // P1 & P12 over real TLS sockets (no stored pin on `pve.home.test` resolving to `.12` real + `.66` evil):
    const forgedCert = `${'EE:'.repeat(31)}EE`;
    const evilUnpinnedLock = makeLock(homeBox, {
      lock: 'lk_s5t6u7v2w3x4y5z2',
      family: 'unifi_protect',
      address: '10.100.20.66',
      certificate: PIN_MAIL,
    });
    const forgedUnpinnedLock = makeLock(homeBox, {
      lock: 'lk_t6u7v2w3x4y5z2a3',
      family: 'unifi_protect',
      address: '10.100.20.12',
      certificate: forgedCert,
    });
    const forgedUnpinnedFrigateLock = makeLock(homeBox, {
      lock: 'lk_u7v2w3x4y5z2a3b4',
      family: 'frigate',
      address: '10.100.20.12',
      certificate: forgedCert,
    });
    const realUnpinnedLock = makeLock(homeBox, {
      lock: 'lk_v2w3x4y5z2a3b4c5',
      family: 'unifi_protect',
      address: '10.100.20.12',
      certificate: PIN_A,
    });

    const sharedBeforeBatch = securityPushes.filter(
      (p) => p.notice === SECURITY_NOTICES.connectionsShared,
    ).length;

    const touch = ownerPasskey.get({
      rpId: HOSTED_RP_ID,
      origin: HOSTED_ORIGIN,
      challenge: passkeyBringChallengeBase64url({
        ticket: begun.ticket,
        endpoint: ownerEnrolled.peerId,
        box: homeBox.peerId,
        connections: [unifiProtectId, unifiNetworkId, frigateTlsId, unifiUnpinnedId, frigateUnpinnedId],
      }),
    });
    const handed = await answerHomeBring(
      m.t.services,
      m.runtime.trust,
      principal,
      scope,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.handOver',
        input: {
          ticket: begun.ticket,
          touch,
          items: [
            { connection: unifiUnpinnedId, lock: evilUnpinnedLock.lock },
            { connection: unifiUnpinnedId, lock: forgedUnpinnedLock.lock },
            { connection: frigateUnpinnedId, lock: forgedUnpinnedFrigateLock.lock },
            { connection: unifiProtectId, lock: protectLock.lock },
            { connection: unifiNetworkId, lock: netLock.lock },
            { connection: frigateTlsId, lock: frigateLock.lock },
            { connection: unifiUnpinnedId, lock: realUnpinnedLock.lock },
          ],
        },
      },
      deps,
    );
    expect(handed.ok).toBe(true);
    if (!handed.ok) throw new Error('handOver failed');
    const out = BringHandedOver.parse(handed.output);
    expect(out.items.map((i) => i.status)).toEqual([
      'problem',
      'problem',
      'problem',
      'sealed',
      'sealed',
      'sealed',
      'sealed',
    ]);
    // P1: untrusted peer at `10.100.20.66` failed TLS BEFORE the API key was sent; forged cert on `.12` returned `moved`.
    expect(out.items[0]).toEqual({ status: 'problem', problem: 'unreachable' });
    expect(unpinnedUnifiStub.evilRequests).toBe(0);
    // Before the key left, the console was asked the way the Home box will: by its bare address, without a name.
    expect(unpinnedUnifiStub.askedWithoutKey).toEqual([{ host: '10.100.20.12', name: false }]);
    expect(out.items[1]).toEqual({ status: 'problem', problem: 'moved' });
    expect(out.items[2]).toEqual({ status: 'problem', problem: 'moved' });
    // One `connectionsShared` push for the entire multi-item sealing call (not 4 pushes).
    expect(securityPushes.filter((p) => p.notice === SECURITY_NOTICES.connectionsShared).length).toBe(
      sharedBeforeBatch + 1,
    );

    const [, , , sProtect, sNet, sFrigate, sUnpinned] = out.items;
    if (
      sProtect?.status !== 'sealed' ||
      sNet?.status !== 'sealed' ||
      sFrigate?.status !== 'sealed' ||
      sUnpinned?.status !== 'sealed'
    ) {
      throw new Error('expected all four sealed');
    }
    sealedValues.push(sProtect.login, sNet.login, sFrigate.login, sUnpinned.login);

    expect(await openSealedLogin(protectLock.lock, sProtect.login, protectLock.lockPrivateKey)).toEqual({
      kind: 'api_key',
      key: UNIFI_API_KEY,
    });
    expect(await openSealedLogin(netLock.lock, sNet.login, netLock.lockPrivateKey)).toEqual({
      kind: 'api_key',
      key: UNIFI_NET_API_KEY,
    });
    expect(
      await openSealedLogin(realUnpinnedLock.lock, sUnpinned.login, realUnpinnedLock.lockPrivateKey),
    ).toEqual({
      kind: 'api_key',
      key: UNIFI_UNPINNED_KEY,
    });
    const openedFrigate = await openSealedLogin(frigateLock.lock, sFrigate.login, frigateLock.lockPrivateKey);
    expect(openedFrigate.kind).toBe('account');
    if (openedFrigate.kind !== 'account') throw new Error('expected frigate account');
    expect(openedFrigate.username).toMatch(/^whombat_linden_lane_[a-z2-7]{10}$/);
    expect(openedFrigate.password).not.toBe(FRIGATE_ADMIN_PW);
    expect(openedFrigate.password.length).toBeGreaterThanOrEqual(32);
    expect(frigateTlsStub.created).toEqual([
      { username: openedFrigate.username, password: openedFrigate.password, role: 'viewer' },
    ]);

    // Another yes for the same Home box finds that user again over real TLS, and makes no second one.
    const reuseScope: SessionScope = { claimBegin: null };
    const begunReuseRes = await answerHomeBring(
      m.t.services,
      m.runtime.trust,
      principal,
      reuseScope,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.begin',
        input: { box: homeBox.peerId, home: 'Linden Lane', connections: [frigateTlsId] },
      },
      deps,
    );
    expect(begunReuseRes.ok).toBe(true);
    if (!begunReuseRes.ok) throw new Error('reuse begin failed');
    const begunReuse = BringBegun.parse(begunReuseRes.output);
    issuedTickets.push(begunReuse.ticket);
    const reuseHandOver = await answerHomeBring(
      m.t.services,
      m.runtime.trust,
      principal,
      reuseScope,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.handOver',
        input: {
          ticket: begunReuse.ticket,
          touch: ownerPasskey.get({
            rpId: HOSTED_RP_ID,
            origin: HOSTED_ORIGIN,
            challenge: begunReuse.passkey.challenge,
          }),
          items: [{ connection: frigateTlsId, lock: frigateLock.lock }],
        },
      },
      deps,
    );
    expect(reuseHandOver.ok).toBe(true);
    if (reuseHandOver.ok) {
      const reusedItem = BringHandedOver.parse(reuseHandOver.output).items[0];
      expect(reusedItem?.status).toBe('sealed');
      if (reusedItem?.status === 'sealed') {
        sealedValues.push(reusedItem.login);
        expect(await openSealedLogin(frigateLock.lock, reusedItem.login, frigateLock.lockPrivateKey)).toEqual(
          openedFrigate,
        );
      }
    }
    expect(frigateTlsStub.created).toHaveLength(1);

    // Prove the newly created Frigate user actually logs in over TLS as a read-only viewer (403 on POST /api/users).
    const viewerLogin = await defaultUnsignedFetch(
      m.t.services,
      { fields: { fingerprint: PIN_A } } as unknown as CatalogConnectionRow,
      {
        method: 'POST',
        url: `https://frigate.home.test:${frigateTlsStub.port}/api/login`,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user: openedFrigate.username, password: openedFrigate.password }),
      },
      5_000,
    );
    expect(viewerLogin.status).toBe(200);
    const viewerCookie = Array.isArray(viewerLogin.headers['set-cookie'])
      ? viewerLogin.headers['set-cookie'].join('; ')
      : String(viewerLogin.headers['set-cookie'] ?? '');
    const viewerToken = /frigate_token=([^;\s]+)/.exec(viewerCookie)?.[1] ?? '';
    const viewerProfile = await defaultUnsignedFetch(
      m.t.services,
      { fields: { fingerprint: PIN_A } } as unknown as CatalogConnectionRow,
      {
        method: 'GET',
        url: `https://frigate.home.test:${frigateTlsStub.port}/api/profile`,
        headers: { Cookie: `frigate_token=${viewerToken}` },
      },
      5_000,
    );
    expect(JSON.parse(viewerProfile.body.toString('utf8'))).toEqual({
      username: openedFrigate.username,
      role: 'viewer',
    });
    const viewerCreateAttempt = await defaultUnsignedFetch(
      m.t.services,
      { fields: { fingerprint: PIN_A } } as unknown as CatalogConnectionRow,
      {
        method: 'POST',
        url: `https://frigate.home.test:${frigateTlsStub.port}/api/users`,
        headers: { 'Content-Type': 'application/json', Cookie: `frigate_token=${viewerToken}` },
        body: JSON.stringify({ username: 'escalate', password: 'pw', role: 'admin' }),
      },
      5_000,
    );
    expect(viewerCreateAttempt.status).toBe(403);

    // 3. Switch owner locale to Dutch and hand over once more to verify Dutch audit wording too.
    await m.t.services.db
      .update(accounts)
      .set({ preferences: { theme: 'system', timeZone: null, locale: 'nl-NL' } })
      .where(eq(accounts.id, ownerEnrolled.accountId));
    const nlHandOver = await answerHomeBring(
      m.t.services,
      m.runtime.trust,
      principal,
      scope,
      {
        api: HOME_API,
        lang: 'nl',
        call: 'bring.handOver',
        input: {
          ticket: begun.ticket,
          items: [{ connection: unifiProtectId, lock: protectLock.lock }],
        },
      },
      deps,
    );
    expect(nlHandOver.ok).toBe(true);
    if (nlHandOver.ok) {
      const nlOut = BringHandedOver.parse(nlHandOver.output);
      if (nlOut.items[0]?.status === 'sealed') sealedValues.push(nlOut.items[0].login);
    }

    // 4. Verify the signed burrow audit chain and owner-visible audit entries in both English and Dutch.
    const chain = await verifyBurrowChain(m.t.services.db, TEST_BURROW_ID);
    expect(chain).toMatchObject({ ok: true });

    const page = await auditPage(m.t.services.db, TEST_BURROW_ID, {
      actor: 'everyone',
      kind: 'keys',
      limit: 50,
    });
    const handOverEvents = page.events.filter((e) => e.type === 'connection.handed_over');
    expect(handOverEvents.length).toBe(8);
    expect(handOverEvents.every((e) => e.verified)).toBe(true);
    const texts = handOverEvents.map((e) => e.text);
    expect(texts).toContain('Shared Kitchen Sensor on ESPHome Builder with Linden Lane');
    expect(texts).toContain('Shared Hall Plug on ESPHome Builder with Linden Lane');
    expect(texts).toContain('Shared Front Door Protect with Linden Lane');
    expect(texts).toContain('Shared Garage Console with Linden Lane');
    expect(texts).toContain('Shared Barn Protect with Linden Lane');
    expect(texts).toContain('Made a Home login on Backyard Frigate for Linden Lane');
    expect(texts).toContain('Front Door Protect gedeeld met Linden Lane');
    capturedAllResponses.push(
      `handOver: ${JSON.stringify(handed)}`,
      `reuseHandOver: ${JSON.stringify(reuseHandOver)}`,
      `nlHandOver: ${JSON.stringify(nlHandOver)}`,
    );
    capturedErrorsAndAudit.push(`auditPage: ${JSON.stringify(page)}`);

    // 5. Secret-leak canary: dump EVERY row of EVERY base table in Postgres, every captured log line,
    //    every realtime bus frame, every API response, error, and audit record.
    const tables = await m.t.services.db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
    );
    const dbDump: string[] = [];
    for (const { table_name } of tables) {
      const rows = await m.t.services.db.execute(
        sql.raw(`select to_jsonb(t)::text as row from "${table_name}" t`),
      );
      for (const r of rows as unknown as { row: string }[]) dbDump.push(`${table_name}: ${r.row}`);
    }
    expect(dbDump.length).toBeGreaterThan(20);
    expect(capturedLogs.length).toBeGreaterThan(0);

    const noiseRaw = Buffer.from(ESPHOME_NOISE_KEY, 'base64');
    const plainSecrets = [
      ...vaultSecretForms(UNIFI_API_KEY),
      ...vaultSecretForms(UNIFI_NET_API_KEY),
      ...vaultSecretForms(UNIFI_UNPINNED_KEY),
      ...vaultSecretForms(FRIGATE_ADMIN_PW, 'admin'),
      ...vaultSecretForms(openedFrigate.password, openedFrigate.username),
      ...vaultSecretForms(ESPHOME_PW, 'esphome_admin'),
      ...vaultSecretForms(ESPHOME_NOISE_KEY),
      noiseRaw.toString('hex'),
      noiseRaw.toString('base64url'),
    ].filter((s) => s.length >= 12);
    const ephemeralArtifacts = [...issuedTickets, ...sealedValues.flatMap((s) => [s.enc, s.sealed])].filter(
      (s) => s.length >= 12,
    );

    expect(plainSecrets.length).toBeGreaterThan(15);
    expect(issuedTickets.length).toBeGreaterThanOrEqual(3);
    expect(sealedValues.length).toBeGreaterThanOrEqual(6);

    const checkNoLeak = (where: string, textsToScan: string[], needles: string[]) => {
      for (const text of textsToScan) {
        for (const secret of needles) {
          if (text.includes(secret)) {
            throw new Error(
              `secret canary (${secret.slice(0, 16)}…) leaked into ${where}: ${text.slice(0, 400)}`,
            );
          }
        }
      }
    };

    // Plaintext keys and passwords may NEVER appear anywhere, including in `bring.begin` / `bring.handOver` responses.
    checkNoLeak('postgres', dbDump, plainSecrets);
    checkNoLeak('logs', capturedLogs, plainSecrets);
    checkNoLeak('realtime frames', capturedFrames, plainSecrets);
    checkNoLeak('all responses', capturedAllResponses, plainSecrets);
    checkNoLeak('errors and audit', capturedErrorsAndAudit, plainSecrets);

    // Tickets and sealed login ciphertexts may NEVER be stored, logged, broadcast, or echoed in errors/audit.
    checkNoLeak('postgres', dbDump, ephemeralArtifacts);
    checkNoLeak('logs', capturedLogs, ephemeralArtifacts);
    checkNoLeak('realtime frames', capturedFrames, ephemeralArtifacts);
    checkNoLeak('errors and audit', capturedErrorsAndAudit, ephemeralArtifacts);
  });
});
