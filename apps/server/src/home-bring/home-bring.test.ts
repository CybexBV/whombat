/**
 * Unit tests for bringing Whombat connections along to Whombat Home:
 * - lock verification and HPKE sealing against `BRING_VECTOR` and every tampered/expired/wrong-box/moved case
 * - live `bring.candidates` probing for all six catalog kinds, fixed ports, certificate pinning, IPv4 resolution,
 *   `unifi_network` fallback, invisibility of other kinds, and 8-second isolation against hanging/throwing probes
 * - `bring.begin` / `bring.handOver` ticket binding, expiry, single passkey confirmation, Frigate viewer creation
 *   with lost-answer recovery, ESPHome device key handover, owner-only guards, older-app gating, and EN/NL audit words.
 */
import { createPrivateKey, createPublicKey, sign as cryptoSign } from 'node:crypto';
import { deriveKeyPair } from '@whombat/core/feedback/drop';
import {
  BRING_TICKET_SECONDS,
  BringBegun,
  BringCandidates,
  BringHandedOver,
  type ConnectionFamily,
  type ConnectionLock,
  connectionLockText,
  HOME_API,
  type HomeRemoteHelpRequestOptions,
} from '@whombat/home-api/v2';
import {
  base64urlDecode,
  base64urlEncode,
  passkeyBringChallengeBase64url,
  peerIdFromEd25519PublicKey,
} from '@whombat/protocol';
import { describe, expect, it } from 'vitest';
import { BRING_VECTOR } from '../../../../packages/home-api/src/v2/bring-along-examples';
import { type CatalogConnectionRow, ConnectionAuthError } from '../connections/types';
import { principals } from '../db/schema/index';
import type { SessionScope } from '../managed/claim';
import type { SessionPrincipal } from '../managed/trust';
import type { TrustService } from '../managed/trust-service';
import type { Services } from '../services';
import type { ModbusCheck } from '../victron/check';
import { type HandOverAuditEntry, handOverAuditText } from './audit';
import { lockMatchesCurrentTarget, openSealedLogin, sealLoginForLock, verifyConnectionLock } from './crypto';
import { frigateUsernameBase } from './logins';
import { answerHomeBring, type HomeBringOptions } from './ops';
import {
  type EsphomeBuilderClient,
  EsphomeOpenError,
  esphomeDeviceRef,
  formatUnifiShortname,
} from './targets';
import { type BringPasskeyPort, defaultBringPasskeyPort } from './tickets';

const NOW = new Date('2026-12-22T14:30:00.000Z');
const CERT_A =
  '89:39:7E:F2:8E:53:5B:28:19:B0:38:3C:DF:03:3A:B5:C7:EE:4F:9C:33:59:79:77:E3:EC:E8:8F:E0:9F:70:E7';
const CERT_B =
  'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
const NOISE_KEY = Buffer.alloc(32, 0x42).toString('base64');

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function makeBoxIdentity(seedByte: number) {
  const seed = new Uint8Array(32).fill(seedByte);
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seed)]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const pub = new Uint8Array(spki.subarray(spki.length - 32));
  const peerId = peerIdFromEd25519PublicKey(pub);
  return { seed, privateKey, pub, peerId };
}

function makeSignedLock(
  box: ReturnType<typeof makeBoxIdentity>,
  over: Partial<Omit<ConnectionLock, 'signature'>> = {},
) {
  const kp = deriveKeyPair(new Uint8Array(32).fill(0x21));
  const body: Omit<ConnectionLock, 'signature'> = {
    lock: 'lk_k3m5q7t2w4y6a2c4',
    box: box.peerId,
    family: 'unifi_protect',
    address: '192.168.20.10',
    certificate: CERT_A,
    key: base64urlEncode(kp.publicKey),
    until: new Date(NOW.getTime() + 5 * 60_000).toISOString(),
    ...over,
  };
  const signature = base64urlEncode(
    new Uint8Array(cryptoSign(null, Buffer.from(connectionLockText(body), 'utf8'), box.privateKey)),
  );
  return { lock: { ...body, signature } as ConnectionLock, lockPrivateKey: kp.privateKey };
}

function makeRow(
  over: Partial<CatalogConnectionRow> & { id: string; catalogId: string },
): CatalogConnectionRow {
  return {
    burrowId: 'bur_owner',
    connectedById: 'prn_owner',
    label: over.catalogId,
    handle: over.catalogId,
    transport: 'rest',
    signIn: 'token',
    baseUrl: 'https://192.168.20.10/proxy/protect/integration',
    fields: { url: 'https://192.168.20.10' },
    auth: null,
    secretEnc: 'sealed-placeholder',
    clientSecretEnc: null,
    rememberedEnc: null,
    refreshTokenEnc: null,
    accessTokenEnc: null,
    accessExpiresAt: null,
    clientId: null,
    issuer: null,
    resource: null,
    scopes: [],
    scopesWanted: [],
    credentialVersion: 1,
    externalName: null,
    status: 'active',
    reauthReason: null,
    checks: [],
    checkedAt: null,
    toolCount: 0,
    access: 'manage',
    toolsSyncedAt: null,
    repairNotifiedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    lastUsedAt: null,
    lastWorkedAt: null,
    glance: null,
    glanceAt: null,
    protection: null,
    hubCheckId: null,
    hubCheckChangedAt: null,
    runsOn: null,
    logo: null,
    page: null,
    ...over,
  } as CatalogConnectionRow;
}

function extractStringsForColumn(cond: unknown, columnName: string): string[] | null {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const rec = node as Record<string, unknown>;
    const enc = rec.encoder as { name?: unknown } | undefined;
    if (enc?.name === columnName) {
      if (typeof rec.value === 'string') out.push(rec.value);
      else if (Array.isArray(rec.value)) {
        for (const v of rec.value) if (typeof v === 'string') out.push(v);
      }
      return;
    }
    if (Array.isArray(rec.queryChunks)) walk(rec.queryChunks);
  };
  walk(cond);
  return out.length ? out : null;
}

function makeFakeServices(
  rows: CatalogConnectionRow[],
  options: { ownerBurrows?: string[]; clock?: () => Date } = {},
) {
  const ownerBurrows = options.ownerBurrows ?? ['bur_owner'];
  let now = options.clock ?? (() => NOW);
  const logs: Array<{ level: string; args: unknown[] }> = [];
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: (cond: unknown) => {
          if (table === principals) {
            return Promise.resolve(ownerBurrows.map((burrowId) => ({ burrowId })));
          }
          const burrows = extractStringsForColumn(cond, 'burrow_id');
          const catalogIds = extractStringsForColumn(cond, 'catalog_id');
          const ids = extractStringsForColumn(cond, 'id');
          let filtered = rows;
          if (burrows) filtered = filtered.filter((r) => burrows.includes(r.burrowId));
          if (catalogIds) filtered = filtered.filter((r) => catalogIds.includes(r.catalogId));
          if (ids) filtered = filtered.filter((r) => ids.includes(r.id));
          const result = Promise.resolve(filtered);
          return Object.assign(result, {
            orderBy: () => Promise.resolve(filtered),
          });
        },
      }),
    }),
  };
  const services = {
    db,
    clock: () => now(),
    log: {
      info: (...args: unknown[]) => logs.push({ level: 'info', args }),
      warn: (...args: unknown[]) => logs.push({ level: 'warn', args }),
      error: (...args: unknown[]) => logs.push({ level: 'error', args }),
      debug: (...args: unknown[]) => logs.push({ level: 'debug', args }),
    },
  } as unknown as Services;
  return {
    services,
    logs,
    setClock: (fn: () => Date) => {
      now = fn;
    },
  };
}

const dummyTrust = {} as TrustService;

const OWNER_PEER = makeBoxIdentity(10).peerId;
const MEMBER_PEER = makeBoxIdentity(11).peerId;
const ASSIST_PEER = makeBoxIdentity(12).peerId;

function makeOwner(
  over: Partial<{ accountId: string; endpointId: string; peerId: string }> = {},
): SessionPrincipal {
  return {
    peerId: over.peerId ?? OWNER_PEER,
    publicKey: new Uint8Array(32),
    endpoint: {
      id: over.endpointId ?? 'end_owner',
      accountId: over.accountId ?? 'acc_owner',
      revokedAt: null,
    },
    account: { id: over.accountId ?? 'acc_owner', name: 'Mara' },
    protocolMinor: 145,
  } as unknown as SessionPrincipal;
}

function makeMember(admin = false): SessionPrincipal {
  return {
    peerId: MEMBER_PEER,
    publicKey: new Uint8Array(32),
    endpoint: { id: 'end_member', accountId: 'acc_member', revokedAt: null },
    account: { id: 'acc_member', name: 'Teo' },
    member: { principalId: 'prn_member', burrowId: 'bur_owner', access: admin ? 'admin' : 'talk', admin },
    protocolMinor: 145,
  } as unknown as SessionPrincipal;
}

function makeAssistant(): SessionPrincipal {
  return {
    peerId: ASSIST_PEER,
    publicKey: new Uint8Array(32),
    endpoint: null,
    account: { id: 'acc_owner', name: 'Mara' },
    assistant: { burrowId: 'bur_owner', principalId: 'prn_dusty' },
    protocolMinor: 145,
  } as unknown as SessionPrincipal;
}

function makeScope(): SessionScope {
  return { claimBegin: null };
}

function fakePasskeys(
  mode: 'require' | 'required',
  opts: { acceptChallenge?: boolean } = {},
): {
  port: BringPasskeyPort;
  seenChallenges: string[];
} {
  const state: { port: BringPasskeyPort; seenChallenges: string[] } = {
    seenChallenges: [],
    port: {
      async optionsFor({ challenge, requestedRpId }) {
        if (mode === 'required') return { kind: 'required' };
        const rpId = requestedRpId ?? 'app.whombat.com';
        const options: HomeRemoteHelpRequestOptions = {
          challenge,
          rpId,
          allowCredentials: [{ id: 'cred_owner_1', type: 'public-key' }],
          userVerification: 'required',
          timeout: 120_000,
        };
        return {
          kind: 'options',
          options,
          rpId,
          verifyKind: 'hosted',
          allowedIds: new Set(['cred_owner_1']),
        };
      },
      async confirm({ response, challenge }) {
        const expected = challenge();
        state.seenChallenges.push(expected);
        if (opts.acceptChallenge === false) return false;
        return response.id === 'cred_owner_1' && response.response.signature === expected;
      },
    },
  };
  return state;
}

function fakeTouch(challenge: string, credentialId = 'cred_owner_1') {
  return {
    id: credentialId,
    rawId: credentialId,
    type: 'public-key' as const,
    response: {
      clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0',
      authenticatorData: 'SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2MFAAAAAA',
      signature: challenge,
    },
    clientExtensionResults: {},
  };
}

describe('lock verification and HPKE sealing (BRING_VECTOR)', () => {
  it('verifies BRING_VECTOR lock and opens BRING_VECTOR sealed login to exact login bytes', async () => {
    const { lock, sealed, login, lockPrivateKey } = BRING_VECTOR;
    const beforeEnd = new Date(Date.parse(lock.until) - 60_000);
    expect(verifyConnectionLock(lock, { box: lock.box, family: lock.family, now: beforeEnd })).toMatchObject({
      ok: true,
    });

    const opened = await openSealedLogin(lock, sealed, base64urlDecode(lockPrivateKey));
    expect(opened).toEqual(login);

    // Sealing freshly to BRING_VECTOR.lock opens with BRING_VECTOR.lockPrivateKey.
    const fresh = await sealLoginForLock(lock, login);
    expect(fresh.lock).toBe(lock.lock);
    expect(await openSealedLogin(lock, fresh, base64urlDecode(lockPrivateKey))).toEqual(login);
  });

  it('rejects tampered AAD, wrong private key, bad signature, wrong box, expiry, wrong family, and low-order key', async () => {
    const boxA = makeBoxIdentity(0x11);
    const boxB = makeBoxIdentity(0x22);
    const { lock, lockPrivateKey } = makeSignedLock(boxA);

    // Tampered signature
    const badSig = {
      ...lock,
      signature: `${lock.signature.slice(0, -1)}${lock.signature.endsWith('A') ? 'B' : 'A'}`,
    };
    expect(verifyConnectionLock(badSig, { box: boxA.peerId, family: 'unifi_protect', now: NOW })).toEqual({
      ok: false,
      problem: 'lock',
    });

    // Signed by boxB, presented for boxA's ticket
    const lockB = makeSignedLock(boxB).lock;
    expect(verifyConnectionLock(lockB, { box: boxA.peerId, family: 'unifi_protect', now: NOW })).toEqual({
      ok: false,
      problem: 'lock',
    });

    // Expired (at exact `until` and after)
    expect(
      verifyConnectionLock(lock, { box: boxA.peerId, family: 'unifi_protect', now: new Date(lock.until) }),
    ).toEqual({ ok: false, problem: 'lock' });
    expect(
      verifyConnectionLock(lock, {
        box: boxA.peerId,
        family: 'unifi_protect',
        now: new Date(Date.parse(lock.until) + 1_000),
      }),
    ).toEqual({ ok: false, problem: 'lock' });

    // Wrong family
    expect(verifyConnectionLock(lock, { box: boxA.peerId, family: 'frigate', now: NOW })).toEqual({
      ok: false,
      problem: 'lock',
    });

    // All-zero X25519 key
    const zeroKeyLock = makeSignedLock(boxA, { key: base64urlEncode(new Uint8Array(32)) }).lock;
    expect(
      verifyConnectionLock(zeroKeyLock, { box: boxA.peerId, family: 'unifi_protect', now: NOW }),
    ).toEqual({
      ok: false,
      problem: 'lock',
    });

    // Low-order X25519 point (order-4 point [1, 0, ...]) refused during HPKE seal
    const lowOrder = new Uint8Array(32);
    lowOrder[0] = 1;
    const lowOrderLock = makeSignedLock(boxA, { key: base64urlEncode(lowOrder) }).lock;
    await expect(
      sealLoginForLock(lowOrderLock, { kind: 'api_key', key: 'secret-key-value' }),
    ).rejects.toThrow();

    // Sealed login fails to open if AAD (any lock field) or receiver private key differs
    const sealed = await sealLoginForLock(lock, { kind: 'api_key', key: 'secret-key-value' });
    const otherPriv = new Uint8Array(32).fill(0x99);
    await expect(openSealedLogin(lock, sealed, otherPriv)).rejects.toThrow();
    await expect(
      openSealedLogin({ ...lock, address: '192.168.20.99' }, sealed, lockPrivateKey),
    ).rejects.toThrow();
    await expect(openSealedLogin({ ...lock, certificate: CERT_B }, sealed, lockPrivateKey)).rejects.toThrow();
  });

  it('enforces live address and certificate matching for TLS and non-TLS families', () => {
    const box = makeBoxIdentity(0x31);
    const { lock } = makeSignedLock(box, { address: '192.168.20.10', certificate: CERT_A });

    expect(
      lockMatchesCurrentTarget(lock, { addresses: ['192.168.20.10'], certificate: CERT_A, expectsTls: true }),
    ).toBe(true);
    expect(
      lockMatchesCurrentTarget(lock, { addresses: ['192.168.20.99'], certificate: CERT_A, expectsTls: true }),
    ).toBe(false);
    expect(
      lockMatchesCurrentTarget(lock, { addresses: ['192.168.20.10'], certificate: CERT_B, expectsTls: true }),
    ).toBe(false);
    // Public-CA connection (no pin on Whombat): requires non-null cert in lock; rejects plain downgrade
    expect(
      lockMatchesCurrentTarget(lock, { addresses: ['192.168.20.10'], certificate: null, expectsTls: true }),
    ).toBe(true);
    expect(
      lockMatchesCurrentTarget(
        { address: '192.168.20.10', certificate: null },
        { addresses: ['192.168.20.10'], certificate: null, expectsTls: true },
      ),
    ).toBe(false);
    // ESPHome (non-TLS): requires null certificate in lock
    expect(
      lockMatchesCurrentTarget(
        { address: '192.168.20.31', certificate: null },
        { addresses: ['192.168.20.31'], certificate: null, expectsTls: false },
      ),
    ).toBe(true);
    expect(
      lockMatchesCurrentTarget(
        { address: '192.168.20.31', certificate: CERT_A },
        { addresses: ['192.168.20.31'], certificate: null, expectsTls: false },
      ),
    ).toBe(false);
  });
});

describe('formatters and helpers', () => {
  it('formats UniFi hardware shortnames into the same names as Whombat Home', () => {
    expect(formatUnifiShortname('UNVR')).toBe('UNVR');
    expect(formatUnifiShortname('UNVRPRO')).toBe('UNVR Pro');
    expect(formatUnifiShortname('UNVR-PRO')).toBe('UNVR Pro');
    expect(formatUnifiShortname('UNVRINSTANT')).toBe('UNVR Instant');
    expect(formatUnifiShortname('ENVR')).toBe('Enterprise NVR');
    expect(formatUnifiShortname('UDM')).toBe('Dream Machine');
    expect(formatUnifiShortname('UDMPRO')).toBe('Dream Machine Pro');
    expect(formatUnifiShortname('UDMPROSE')).toBe('Dream Machine SE');
    expect(formatUnifiShortname('UDMSE')).toBe('Dream Machine SE');
    expect(formatUnifiShortname('UDMPROMAX')).toBe('Dream Machine Pro Max');
    expect(formatUnifiShortname('UCKG2')).toBe('Cloud Key Gen2');
    expect(formatUnifiShortname('UCKG2PLUS')).toBe('Cloud Key Gen2 Plus');
    expect(formatUnifiShortname('UCGMAX')).toBe('Cloud Gateway Max');
    expect(formatUnifiShortname('UCGULTRA')).toBe('Cloud Gateway Ultra');
    expect(formatUnifiShortname('UCGFIBER')).toBe('Cloud Gateway Fiber');
    expect(formatUnifiShortname('UDR')).toBe('Dream Router');
    expect(formatUnifiShortname('UDR7')).toBe('Dream Router 7');
    expect(formatUnifiShortname('UDW')).toBe('Dream Wall');
    expect(formatUnifiShortname('UX')).toBe('UniFi Express');
    expect(formatUnifiShortname('UX7')).toBe('UniFi Express 7');
    expect(formatUnifiShortname('CUSTOMPRO')).toBe('CUSTOMPRO');
    expect(formatUnifiShortname('')).toBeNull();
  });

  it('produces Frigate-safe usernames and English/Dutch audit text without secrets', () => {
    expect(frigateUsernameBase('Linden Lane')).toBe('whombat_home_linden_lane');
    expect(frigateUsernameBase('Café Huis #1!')).toBe('whombat_home_cafe_huis_1');
    expect(frigateUsernameBase('   ')).toBe('whombat_home');
    expect(
      handOverAuditText({ connectionName: 'UniFi Protect', loginKind: 'shared', home: 'Linden Lane' }, 'en'),
    ).toBe('Shared UniFi Protect with Linden Lane');
    expect(
      handOverAuditText({ connectionName: 'UniFi Protect', loginKind: 'shared', home: 'Linden Lane' }, 'nl'),
    ).toBe('UniFi Protect gedeeld met Linden Lane');
    expect(
      handOverAuditText({ connectionName: 'Frigate', loginKind: 'made', home: 'Linden Lane' }, 'en'),
    ).toBe('Made a Home login on Frigate for Linden Lane');
    expect(
      handOverAuditText({ connectionName: 'Frigate', loginKind: 'made', home: 'Linden Lane' }, 'nl'),
    ).toBe('Een Home-inlog gemaakt op Frigate voor Linden Lane');
    expect(
      handOverAuditText(
        { connectionName: 'ESPHome', loginKind: 'own', home: 'Linden Lane', deviceName: 'Desk plug' },
        'en',
      ),
    ).toBe('Shared Desk plug on ESPHome with Linden Lane');
    expect(
      handOverAuditText(
        { connectionName: 'ESPHome', loginKind: 'own', home: 'Linden Lane', deviceName: 'Desk plug' },
        'nl',
      ),
    ).toBe('Sleutel van Desk plug op ESPHome gedeeld met Linden Lane');
  });
});

describe('bring.candidates', () => {
  it('probes all six catalog kinds accurately, hides unrelated kinds, and resolves hostnames to IPv4', async () => {
    const rows: CatalogConnectionRow[] = [
      makeRow({
        id: 'con_protect',
        catalogId: 'unifi_protect',
        label: 'UniFi Protect',
        baseUrl: 'https://nvr.home.test/proxy/protect/integration',
        fields: { url: 'https://nvr.home.test', fingerprint: CERT_A.toLowerCase().replaceAll(':', '') },
      }),
      // Same console as `con_protect`: must NOT appear twice
      makeRow({
        id: 'con_net_same',
        catalogId: 'unifi_network',
        label: 'UniFi Network (same)',
        baseUrl: 'https://192.168.20.10/proxy/network/integration',
        fields: { url: 'https://192.168.20.10', fingerprint: CERT_A },
      }),
      // Different console where Protect accepts the key: MUST appear as `unifi_protect`
      makeRow({
        id: 'con_net_protect',
        catalogId: 'unifi_network',
        label: 'Garden Console',
        baseUrl: 'https://192.168.20.11/proxy/network/integration',
        fields: { url: 'https://192.168.20.11', fingerprint: CERT_B },
      }),
      // Network-only console where Protect returns 404: MUST NOT appear
      makeRow({
        id: 'con_net_only',
        catalogId: 'unifi_network',
        label: 'Office Network Only',
        baseUrl: 'https://192.168.20.12/proxy/network/integration',
        fields: { url: 'https://192.168.20.12' },
      }),
      // UniFi Protect on non-443 port (UniFi OS Server :11443): NOT ready -> unreachable
      makeRow({
        id: 'con_protect_11443',
        catalogId: 'unifi_protect',
        label: 'UniFi OS Server',
        baseUrl: 'https://192.168.20.13:11443/proxy/protect/integration',
        fields: { url: 'https://192.168.20.13:11443' },
      }),
      // Frigate admin on 8971 -> ready
      makeRow({
        id: 'con_frigate_admin',
        catalogId: 'frigate',
        label: 'Frigate',
        baseUrl: 'https://192.168.20.20:8971',
        fields: { url: 'https://192.168.20.20:8971', username: 'admin' },
      }),
      // Frigate viewer on 8971 -> no_login
      makeRow({
        id: 'con_frigate_viewer',
        catalogId: 'frigate',
        label: 'Frigate Viewer',
        baseUrl: 'https://192.168.20.21:8971',
        fields: { url: 'https://192.168.20.21:8971', username: 'viewer' },
      }),
      // Frigate open on 5000 (signIn: none) -> no_login
      makeRow({
        id: 'con_frigate_5000',
        catalogId: 'frigate',
        label: 'Frigate Local',
        signIn: 'none',
        secretEnc: null,
        baseUrl: 'http://192.168.20.22:5000',
        fields: { url: 'http://192.168.20.22:5000' },
      }),
      // ESPHome Device Builder -> ready with resolved device + null-address device (unencrypted omitted)
      makeRow({
        id: 'con_esphome',
        catalogId: 'esphome',
        label: 'ESPHome',
        baseUrl: 'http://192.168.20.30:6052',
        fields: { url: 'http://192.168.20.30:6052' },
      }),
      // Victron GX on 502 -> ready
      makeRow({
        id: 'con_victron',
        catalogId: 'victron',
        label: 'Victron Energy',
        signIn: 'none',
        secretEnc: null,
        baseUrl: 'http://192.168.20.50:502',
        fields: { url: 'http://192.168.20.50:502' },
      }),
      // Victron GX on non-502 port -> unreachable
      makeRow({
        id: 'con_victron_alt',
        catalogId: 'victron',
        label: 'Victron Alt Port',
        signIn: 'none',
        secretEnc: null,
        baseUrl: 'http://192.168.20.51:5020',
        fields: { url: 'http://192.168.20.51:5020' },
      }),
      // Victron EVCS on 502 -> ready with model about
      makeRow({
        id: 'con_evcs',
        catalogId: 'victron_evcs',
        label: 'Driveway Charger',
        signIn: 'none',
        secretEnc: null,
        baseUrl: 'http://192.168.20.60:502',
        fields: { url: 'http://192.168.20.60:502' },
      }),
      // Public hostname -> left out
      makeRow({
        id: 'con_public_protect',
        catalogId: 'unifi_protect',
        label: 'Cloud Protect',
        baseUrl: 'https://cloud.example.com/proxy/protect/integration',
        fields: { url: 'https://cloud.example.com' },
      }),
      // Unrelated connection -> must never appear or be probed
      makeRow({
        id: 'con_proxmox',
        catalogId: 'proxmox',
        label: 'Secret Proxmox',
        baseUrl: 'https://192.168.20.99:8006',
        fields: { url: 'https://192.168.20.99:8006' },
      }),
      // Other burrow -> must never appear
      makeRow({
        id: 'con_other_burrow',
        burrowId: 'bur_someone_else',
        catalogId: 'victron',
        label: 'Other Burrow GX',
        signIn: 'none',
        secretEnc: null,
        baseUrl: 'http://192.168.20.77:502',
        fields: { url: 'http://192.168.20.77:502' },
      }),
    ];

    const { services } = makeFakeServices(rows);
    const deps: HomeBringOptions = {
      resolveHost: async (host) => {
        if (host === 'nvr.home.test') return [{ address: '192.168.20.10', family: 4 }];
        if (host === 'cloud.example.com') return [{ address: '203.0.113.10', family: 4 }];
        if (host === 'plug.local') return [{ address: '192.168.20.31', family: 4 }];
        return [];
      },
      unsignedFetch: async (_s, row, req) => {
        if (row.id === 'con_proxmox') throw new Error('must never probe unrelated catalog kinds');
        if (req.url.endsWith('/api/system')) {
          const shortname = row.id === 'con_protect' ? 'UNVRPRO' : 'UDMPRO';
          return { status: 200, body: Buffer.from(JSON.stringify({ hardware: { shortname } })), headers: {} };
        }
        if (req.url.endsWith('/api/version')) {
          return { status: 200, body: Buffer.from(JSON.stringify({ version: '0.16.0' })), headers: {} };
        }
        return { status: 404, body: Buffer.alloc(0), headers: {} };
      },
      signedFetch: async (_s, row, req) => {
        if (row.id === 'con_net_same')
          throw new Error('must not probe unifi_network covered by unifi_protect');
        if (req.url.endsWith('/proxy/protect/integration/v1/meta/info')) {
          if (row.id === 'con_protect' || row.id === 'con_net_protect') {
            return {
              status: 200,
              body: Buffer.from(JSON.stringify({ applicationVersion: '5.1' })),
              headers: {},
            };
          }
          return { status: 404, body: Buffer.alloc(0), headers: {} };
        }
        if (req.url.endsWith('/api/profile')) {
          if (row.id === 'con_frigate_admin') {
            return {
              status: 200,
              body: Buffer.from(JSON.stringify({ username: 'admin', role: 'admin' })),
              headers: {},
            };
          }
          return {
            status: 200,
            body: Buffer.from(JSON.stringify({ username: 'guest', role: 'viewer' })),
            headers: {},
          };
        }
        return { status: 404, body: Buffer.alloc(0), headers: {} };
      },
      openEsphome: async () =>
        ({
          async call(method) {
            expect(method).toBe('devices/list');
            return {
              ok: true,
              result: {
                configured: [
                  { configuration: 'desk-plug.yaml', friendly_name: 'Desk plug', address: 'plug.local' },
                  { configuration: 'attic.yaml', friendly_name: 'Attic sensor' },
                  {
                    configuration: 'plain.yaml',
                    friendly_name: 'Unencrypted node',
                    address: '192.168.20.32',
                    has_encryption: false,
                  },
                ],
              },
            };
          },
          close() {},
        }) as EsphomeBuilderClient,
      checkModbus: async (_s, catalogId): Promise<ModbusCheck> =>
        catalogId === 'victron_evcs'
          ? {
              ok: true,
              line: 'EV Charging Station 1.25',
              json: { model: 'EV Charging Station', firmware: '1.25' },
            }
          : { ok: true, line: null, json: { serial: 'c0619ab12345' } },
    };

    const res = await answerHomeBring(
      services,
      dummyTrust,
      makeOwner(),
      makeScope(),
      { api: HOME_API, lang: 'en', call: 'bring.candidates', input: {} },
      deps,
    );

    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('expected ok');
    const out = BringCandidates.parse(res.output);

    expect(out.candidates).toEqual([
      {
        connection: 'con_protect',
        family: 'unifi_protect',
        name: 'UniFi Protect',
        about: 'UNVR Pro',
        address: '192.168.20.10',
        certificate: CERT_A,
        login: 'shared',
        state: 'ready',
        devices: [],
      },
      {
        connection: 'con_net_protect',
        family: 'unifi_protect',
        name: 'Garden Console',
        about: 'Dream Machine Pro',
        address: '192.168.20.11',
        certificate: CERT_B,
        login: 'shared',
        state: 'ready',
        devices: [],
      },
      {
        connection: 'con_protect_11443',
        family: 'unifi_protect',
        name: 'UniFi OS Server',
        about: null,
        address: '192.168.20.13',
        certificate: null,
        login: 'shared',
        state: 'unreachable',
        devices: [],
      },
      {
        connection: 'con_frigate_admin',
        family: 'frigate',
        name: 'Frigate',
        about: null,
        address: '192.168.20.20',
        certificate: null,
        login: 'made',
        state: 'ready',
        devices: [],
      },
      {
        connection: 'con_frigate_viewer',
        family: 'frigate',
        name: 'Frigate Viewer',
        about: null,
        address: '192.168.20.21',
        certificate: null,
        login: 'made',
        state: 'no_login',
        devices: [],
      },
      {
        connection: 'con_frigate_5000',
        family: 'frigate',
        name: 'Frigate Local',
        about: null,
        address: '192.168.20.22',
        certificate: null,
        login: 'made',
        state: 'no_login',
        devices: [],
      },
      {
        connection: 'con_esphome',
        family: 'esphome',
        name: 'ESPHome',
        about: null,
        address: null,
        certificate: null,
        login: 'own',
        state: 'ready',
        devices: [
          {
            device: esphomeDeviceRef('con_esphome', 'desk-plug.yaml'),
            name: 'Desk plug',
            address: '192.168.20.31',
          },
          {
            device: esphomeDeviceRef('con_esphome', 'attic.yaml'),
            name: 'Attic sensor',
            address: null,
          },
        ],
      },
      {
        connection: 'con_victron',
        family: 'victron',
        name: 'Victron Energy',
        about: null,
        address: '192.168.20.50',
        certificate: null,
        login: 'none',
        state: 'ready',
        devices: [],
      },
      {
        connection: 'con_victron_alt',
        family: 'victron',
        name: 'Victron Alt Port',
        about: null,
        address: '192.168.20.51',
        certificate: null,
        login: 'none',
        state: 'unreachable',
        devices: [],
      },
      {
        connection: 'con_evcs',
        family: 'charger',
        name: 'Driveway Charger',
        about: 'EV Charging Station',
        address: '192.168.20.60',
        certificate: null,
        login: 'none',
        state: 'ready',
        devices: [],
      },
    ]);
    // Unrelated kinds, other burrows, public hosts, and covered/non-Protect unifi_network are completely absent.
    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain('Proxmox');
    expect(serialized).not.toContain('con_other_burrow');
    expect(serialized).not.toContain('con_public_protect');
    expect(serialized).not.toContain('con_net_same');
    expect(serialized).not.toContain('con_net_only');
    expect(serialized).not.toContain('Unencrypted');
  });

  it('bounds all probes by one shared deadline so a hanging or throwing service never costs the others', async () => {
    const rows = [
      makeRow({
        id: 'con_fast',
        catalogId: 'victron',
        label: 'Fast GX',
        signIn: 'none',
        secretEnc: null,
        baseUrl: 'http://192.168.20.50:502',
        fields: { url: 'http://192.168.20.50:502' },
      }),
      makeRow({
        id: 'con_hang',
        catalogId: 'unifi_protect',
        label: 'Hanging Protect',
        baseUrl: 'https://192.168.20.10/proxy/protect/integration',
        fields: { url: 'https://192.168.20.10' },
      }),
      makeRow({
        id: 'con_throw',
        catalogId: 'esphome',
        label: 'Broken ESPHome',
        baseUrl: 'http://192.168.20.30:6052',
        fields: { url: 'http://192.168.20.30:6052' },
      }),
      makeRow({
        id: 'con_old_esp',
        catalogId: 'esphome',
        label: 'Old ESPHome',
        baseUrl: 'http://192.168.20.31:6052',
        fields: { url: 'http://192.168.20.31:6052' },
      }),
    ];
    const { services } = makeFakeServices(rows);
    const started = Date.now();
    const res = await answerHomeBring(
      services,
      dummyTrust,
      makeOwner(),
      makeScope(),
      { api: HOME_API, lang: 'en', call: 'bring.candidates', input: {} },
      {
        candidateDeadlineMs: 80,
        checkModbus: async () => ({ ok: true, line: null, json: { serial: 'abc' } }),
        signedFetch: () => new Promise(() => {}),
        unsignedFetch: () => new Promise(() => {}),
        openEsphome: async (_s, row) => {
          if (row.id === 'con_old_esp') throw new EsphomeOpenError('too_old');
          throw new Error('boom');
        },
      },
    );
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(1_000);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('expected ok');
    const out = BringCandidates.parse(res.output);
    expect(out.candidates.map((c) => [c.connection, c.state])).toEqual([
      ['con_fast', 'ready'],
      ['con_hang', 'unreachable'],
      ['con_throw', 'unreachable'],
      ['con_old_esp', 'too_old'],
    ]);
  });
});

describe('bring.begin and bring.handOver: tickets, passkeys, logins, locks and access control', () => {
  const boxA = makeBoxIdentity(0x41);
  const boxB = makeBoxIdentity(0x42);

  it('enforces owner-only access and Home API minor 62', async () => {
    const { services } = makeFakeServices([]);
    const owner = makeOwner();

    // Members, admins and the assistant are refused on all three calls.
    for (const caller of [makeMember(false), makeMember(true), makeAssistant()]) {
      for (const [call, input] of [
        ['bring.candidates', {}],
        ['bring.begin', { box: boxA.peerId, home: 'Linden Lane', connections: ['con_a'] }],
        [
          'bring.handOver',
          {
            ticket: `bt_${'a'.repeat(43)}`,
            items: [{ connection: 'con_a', lock: makeSignedLock(boxA).lock }],
          },
        ],
      ] as const) {
        const res = await answerHomeBring(services, dummyTrust, caller, makeScope(), {
          api: HOME_API,
          lang: 'en',
          call,
          input,
        });
        expect(res).toEqual({ ok: false, api: HOME_API, error: { code: 'not_allowed', need: 'owner' } });
      }
    }

    // Older Home API minor (< 62) gets unknown_call; wrong major gets unsupported_version.
    const older = await answerHomeBring(services, dummyTrust, owner, makeScope(), {
      api: { major: 2, minor: 61 },
      lang: 'en',
      call: 'bring.candidates',
      input: {},
    });
    expect(older).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'unknown_call', call: 'bring.candidates' },
    });

    const major1 = await answerHomeBring(services, dummyTrust, owner, makeScope(), {
      api: { major: 1, minor: 0 },
      lang: 'en',
      call: 'bring.candidates',
      input: {},
    });
    expect(major1).toMatchObject({ ok: false, error: { code: 'unsupported_version' } });
  });

  it('checks passkey touch once, binds ticket to session/account/box/connections/TTL, and seals UniFi, Frigate and ESPHome', async () => {
    const unifiKey = 'unifi-live-api-key-9f8e7d6c5b4a';
    const frigateAdminPw = 'frigate-admin-pw-secret-999';
    const createdFrigateUsers: Array<{ username: string; password: string; role: string }> = [];
    const auditEntries: HandOverAuditEntry[] = [];

    const rows = [
      makeRow({
        id: 'con_protect',
        catalogId: 'unifi_protect',
        label: 'UniFi Protect',
        baseUrl: 'https://192.168.20.10/proxy/protect/integration',
        fields: { url: 'https://192.168.20.10', fingerprint: CERT_A },
      }),
      makeRow({
        id: 'con_frigate',
        catalogId: 'frigate',
        label: 'Frigate',
        baseUrl: 'https://192.168.20.20:8971',
        fields: { url: 'https://192.168.20.20:8971', username: 'admin', fingerprint: CERT_B },
      }),
      makeRow({
        id: 'con_esphome',
        catalogId: 'esphome',
        label: 'ESPHome',
        baseUrl: 'http://192.168.20.30:6052',
        fields: { url: 'http://192.168.20.30:6052' },
      }),
    ];

    let nowMs = NOW.getTime();
    const { services, logs } = makeFakeServices(rows, { clock: () => new Date(nowMs) });
    const passkeys = fakePasskeys('require');
    const owner = makeOwner();
    const session = makeScope();
    const otherSession = makeScope();

    const deps: HomeBringOptions = {
      passkeys: passkeys.port,
      openSecret: (_s, row) => (row.id === 'con_protect' ? unifiKey : frigateAdminPw),
      recordAudit: async (_s, entry) => {
        auditEntries.push(entry);
      },
      signedFetch: async (_s, row, req) => {
        if (row.id === 'con_protect') {
          return {
            status: 200,
            body: Buffer.from(JSON.stringify({ applicationVersion: '5.1' })),
            headers: {},
          };
        }
        if (req.method === 'GET' && req.url.endsWith('/api/profile')) {
          return {
            status: 200,
            body: Buffer.from(JSON.stringify({ username: 'admin', role: 'admin' })),
            headers: {},
          };
        }
        if (req.method === 'GET' && req.url.endsWith('/api/users')) {
          // Pretend base name is already taken so it must pick `_2` and never modify the existing user!
          return {
            status: 200,
            body: Buffer.from(JSON.stringify([{ username: 'whombat_home_linden_lane', role: 'viewer' }])),
            headers: {},
          };
        }
        if (req.method === 'POST' && req.url.endsWith('/api/users')) {
          const parsed = JSON.parse(req.body ?? '{}') as { username: string; password: string; role: string };
          createdFrigateUsers.push(parsed);
          return { status: 201, body: Buffer.from(JSON.stringify({ success: true })), headers: {} };
        }
        return { status: 404, body: Buffer.alloc(0), headers: {} };
      },
      openEsphome: async () =>
        ({
          async call(method, args) {
            if (method === 'devices/list') {
              return {
                ok: true,
                result: {
                  configured: [
                    { configuration: 'desk.yaml', friendly_name: 'Desk plug', address: '192.168.20.31' },
                    { configuration: 'plain.yaml', friendly_name: 'Plain plug', address: '192.168.20.32' },
                  ],
                },
              };
            }
            if (method === 'devices/get_encryption_key') {
              const cfg = (args as { configuration?: string })?.configuration;
              if (cfg === 'desk.yaml') return { ok: true, result: { key: NOISE_KEY } };
              return { ok: true, result: { key: null } };
            }
            return { ok: false, code: 'unknown_command' };
          },
          close() {},
        }) as EsphomeBuilderClient,
    };

    // 1. Begin
    const begunRes = await answerHomeBring(
      services,
      dummyTrust,
      owner,
      session,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.begin',
        input: {
          box: boxA.peerId,
          home: 'Linden Lane',
          connections: ['con_protect', 'con_frigate', 'con_esphome'],
          rpId: 'app.whombat.com',
        },
      },
      deps,
    );
    expect(begunRes.ok).toBe(true);
    if (!begunRes.ok) throw new Error('begin failed');
    const begun = BringBegun.parse(begunRes.output);
    expect(begun.passkey).not.toBeNull();
    const expectedChallenge = passkeyBringChallengeBase64url({
      ticket: begun.ticket,
      endpoint: owner.peerId,
      box: boxA.peerId,
      connections: ['con_protect', 'con_frigate', 'con_esphome'],
    });
    expect(begun.passkey?.challenge).toBe(expectedChallenge);

    const protectLock = makeSignedLock(boxA, {
      family: 'unifi_protect',
      address: '192.168.20.10',
      certificate: CERT_A,
    });

    // Missing touch -> passkey_required (does not burn ticket)
    expect(
      await answerHomeBring(
        services,
        dummyTrust,
        owner,
        session,
        {
          api: HOME_API,
          lang: 'en',
          call: 'bring.handOver',
          input: { ticket: begun.ticket, items: [{ connection: 'con_protect', lock: protectLock.lock }] },
        },
        deps,
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'passkey_required' } });

    // Ticket presented on another session -> expired
    expect(
      await answerHomeBring(
        services,
        dummyTrust,
        owner,
        otherSession,
        {
          api: HOME_API,
          lang: 'en',
          call: 'bring.handOver',
          input: {
            ticket: begun.ticket,
            touch: fakeTouch(expectedChallenge),
            items: [{ connection: 'con_protect', lock: protectLock.lock }],
          },
        },
        deps,
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'expired' } });

    // Ticket presented for a connection not approved in bring.begin -> expired
    expect(
      await answerHomeBring(
        services,
        dummyTrust,
        owner,
        session,
        {
          api: HOME_API,
          lang: 'en',
          call: 'bring.handOver',
          input: {
            ticket: begun.ticket,
            touch: fakeTouch(expectedChallenge),
            items: [{ connection: 'con_unapproved', lock: protectLock.lock }],
          },
        },
        deps,
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'expired' } });

    // First handOver WITH valid touch -> seals UniFi Protect
    const first = await answerHomeBring(
      services,
      dummyTrust,
      owner,
      session,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.handOver',
        input: {
          ticket: begun.ticket,
          touch: fakeTouch(expectedChallenge),
          items: [{ connection: 'con_protect', lock: protectLock.lock }],
        },
      },
      deps,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('first handover failed');
    const firstOut = BringHandedOver.parse(first.output);
    expect(firstOut.items[0]?.status).toBe('sealed');
    if (firstOut.items[0]?.status !== 'sealed') throw new Error('expected sealed');
    expect(
      await openSealedLogin(protectLock.lock, firstOut.items[0].login, protectLock.lockPrivateKey),
    ).toEqual({
      kind: 'api_key',
      key: unifiKey,
    });

    // Replaying touch on already-confirmed ticket -> passkey_failed without burning the ticket
    expect(
      await answerHomeBring(
        services,
        dummyTrust,
        owner,
        session,
        {
          api: HOME_API,
          lang: 'en',
          call: 'bring.handOver',
          input: {
            ticket: begun.ticket,
            touch: fakeTouch(expectedChallenge),
            items: [{ connection: 'con_protect', lock: protectLock.lock }],
          },
        },
        deps,
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'passkey_failed' } });

    // Second handOver WITHOUT touch -> creates Frigate viewer `_2`, hands over ESPHome Desk plug, refuses Plain plug
    const frigateLock = makeSignedLock(boxA, {
      lock: 'lk_a2c4e6g2k4m6q2s4',
      family: 'frigate',
      address: '192.168.20.20',
      certificate: CERT_B,
    });
    const espLock = makeSignedLock(boxA, {
      lock: 'lk_b3d5f7h3j5l7n3p5',
      family: 'esphome',
      address: '192.168.20.31',
      certificate: null,
    });
    const plainEspLock = makeSignedLock(boxA, {
      lock: 'lk_c4e6g2k4m6q2s4u6',
      family: 'esphome',
      address: '192.168.20.32',
      certificate: null,
    });
    const movedLock = makeSignedLock(boxA, {
      lock: 'lk_d5f7h3j5l7n3p5r7',
      family: 'unifi_protect',
      address: '192.168.20.66',
      certificate: CERT_A,
    });
    const wrongBoxLock = makeSignedLock(boxB, {
      lock: 'lk_e6g2k4m6q2s4u6w2',
      family: 'unifi_protect',
      address: '192.168.20.10',
      certificate: CERT_A,
    });

    const second = await answerHomeBring(
      services,
      dummyTrust,
      owner,
      session,
      {
        api: HOME_API,
        lang: 'nl',
        call: 'bring.handOver',
        input: {
          ticket: begun.ticket,
          items: [
            { connection: 'con_frigate', lock: frigateLock.lock },
            {
              connection: 'con_esphome',
              device: esphomeDeviceRef('con_esphome', 'desk.yaml'),
              lock: espLock.lock,
            },
            {
              connection: 'con_esphome',
              device: esphomeDeviceRef('con_esphome', 'plain.yaml'),
              lock: plainEspLock.lock,
            },
            { connection: 'con_protect', lock: movedLock.lock },
            { connection: 'con_protect', lock: wrongBoxLock.lock },
          ],
        },
      },
      deps,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error('second handover failed');
    const secondOut = BringHandedOver.parse(second.output);

    expect(secondOut.items.map((i) => i.status)).toEqual([
      'sealed',
      'sealed',
      'problem',
      'problem',
      'problem',
    ]);
    if (secondOut.items[0]?.status !== 'sealed' || secondOut.items[1]?.status !== 'sealed') {
      throw new Error('expected sealed frigate + esphome');
    }
    const frigateLogin = await openSealedLogin(
      frigateLock.lock,
      secondOut.items[0].login,
      frigateLock.lockPrivateKey,
    );
    expect(frigateLogin).toEqual({
      kind: 'account',
      username: 'whombat_home_linden_lane_2',
      password: createdFrigateUsers[0]?.password,
    });
    expect(createdFrigateUsers).toHaveLength(1);
    expect(createdFrigateUsers[0]?.role).toBe('viewer');
    expect(createdFrigateUsers[0]?.password).not.toBe(frigateAdminPw);
    expect(createdFrigateUsers[0]?.password.length).toBeGreaterThanOrEqual(32);

    const espLogin = await openSealedLogin(espLock.lock, secondOut.items[1].login, espLock.lockPrivateKey);
    expect(espLogin).toEqual({ kind: 'noise_key', key: NOISE_KEY });

    expect(secondOut.items[2]).toEqual({ status: 'problem', problem: 'no_login' });
    expect(secondOut.items[3]).toEqual({ status: 'problem', problem: 'moved' });
    expect(secondOut.items[4]).toEqual({ status: 'problem', problem: 'lock' });

    // Retrying Frigate on the same ticket (lost answer between Whombat and app) reuses the created account!
    const frigateLock2 = makeSignedLock(boxA, {
      lock: 'lk_f7h3j5l7n3p5r7t3',
      family: 'frigate',
      address: '192.168.20.20',
      certificate: CERT_B,
    });
    const retryFrigate = await answerHomeBring(
      services,
      dummyTrust,
      owner,
      session,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.handOver',
        input: { ticket: begun.ticket, items: [{ connection: 'con_frigate', lock: frigateLock2.lock }] },
      },
      deps,
    );
    expect(retryFrigate.ok).toBe(true);
    expect(createdFrigateUsers).toHaveLength(1);
    if (retryFrigate.ok) {
      const retryOut = BringHandedOver.parse(retryFrigate.output);
      if (retryOut.items[0]?.status !== 'sealed') throw new Error('expected sealed on retry');
      expect(
        await openSealedLogin(frigateLock2.lock, retryOut.items[0].login, frigateLock2.lockPrivateKey),
      ).toEqual(frigateLogin);
    }

    // Ticket expires at exact BRING_TICKET_SECONDS
    nowMs += BRING_TICKET_SECONDS * 1_000;
    expect(
      await answerHomeBring(
        services,
        dummyTrust,
        owner,
        session,
        {
          api: HOME_API,
          lang: 'en',
          call: 'bring.handOver',
          input: { ticket: begun.ticket, items: [{ connection: 'con_protect', lock: protectLock.lock }] },
        },
        deps,
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'expired' } });

    // Audit recorded every sealed handover, and logs never mention ticket, keys, passwords or sealed bytes.
    expect(auditEntries.map((a) => [a.row.id, a.loginKind, a.home, a.deviceName])).toEqual([
      ['con_protect', 'shared', 'Linden Lane', undefined],
      ['con_frigate', 'made', 'Linden Lane', undefined],
      ['con_esphome', 'own', 'Linden Lane', 'Desk plug'],
      ['con_frigate', 'made', 'Linden Lane', undefined],
    ]);
    const allLogs = JSON.stringify(logs);
    const allAudit = JSON.stringify(auditEntries);
    for (const secret of [
      unifiKey,
      frigateAdminPw,
      createdFrigateUsers[0]?.password ?? '',
      NOISE_KEY,
      begun.ticket,
      firstOut.items[0].login.enc,
      firstOut.items[0].login.sealed,
    ]) {
      expect(allLogs).not.toContain(secret);
      expect(allAudit).not.toContain(secret);
    }
  });

  it('burns an unconfirmed ticket on wrong touch and recovers safely when Frigate POST /api/users answer is lost', async () => {
    const rows = [
      makeRow({
        id: 'con_frigate',
        catalogId: 'frigate',
        label: 'Frigate',
        baseUrl: 'https://192.168.20.20:8971',
        fields: { url: 'https://192.168.20.20:8971', username: 'admin', fingerprint: CERT_B },
      }),
    ];
    const { services } = makeFakeServices(rows);
    const owner = makeOwner();
    const session = makeScope();
    const passkeys = fakePasskeys('require');
    const frigateLock = makeSignedLock(boxA, {
      family: 'frigate',
      address: '192.168.20.20',
      certificate: CERT_B,
    });

    // Wrong touch burns the ticket
    const b1 = await answerHomeBring(
      services,
      dummyTrust,
      owner,
      session,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.begin',
        input: { box: boxA.peerId, home: 'Home', connections: ['con_frigate'] },
      },
      { passkeys: passkeys.port },
    );
    if (!b1.ok) throw new Error('begin 1 failed');
    const t1 = BringBegun.parse(b1.output);
    expect(
      await answerHomeBring(
        services,
        dummyTrust,
        owner,
        session,
        {
          api: HOME_API,
          lang: 'en',
          call: 'bring.handOver',
          input: {
            ticket: t1.ticket,
            touch: fakeTouch('wrong-challenge'),
            items: [{ connection: 'con_frigate', lock: frigateLock.lock }],
          },
        },
        { passkeys: passkeys.port },
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'passkey_failed' } });
    // Even with the right touch afterwards, the burned ticket is gone!
    expect(
      await answerHomeBring(
        services,
        dummyTrust,
        owner,
        session,
        {
          api: HOME_API,
          lang: 'en',
          call: 'bring.handOver',
          input: {
            ticket: t1.ticket,
            touch: fakeTouch(t1.passkey?.challenge ?? ''),
            items: [{ connection: 'con_frigate', lock: frigateLock.lock }],
          },
        },
        { passkeys: passkeys.port },
      ),
    ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'expired' } });

    // Lost answer on POST /api/users confirmed via POST /api/login + GET /api/logout after a valid passkey touch.
    const b2 = await answerHomeBring(
      services,
      dummyTrust,
      owner,
      session,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.begin',
        input: { box: boxA.peerId, home: 'Home', connections: ['con_frigate'] },
      },
      { passkeys: passkeys.port },
    );
    if (!b2.ok) throw new Error('begin 2 failed');
    const t2 = BringBegun.parse(b2.output);

    let createdOnServer: { username: string; password: string } | null = null;
    let loggedOut = false;
    const lost = await answerHomeBring(
      services,
      dummyTrust,
      owner,
      session,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.handOver',
        input: {
          ticket: t2.ticket,
          touch: fakeTouch(t2.passkey.challenge),
          items: [{ connection: 'con_frigate', lock: frigateLock.lock }],
        },
      },
      {
        passkeys: passkeys.port,
        openSecret: () => 'admin-secret',
        recordAudit: async () => {},
        signedFetch: async (_s, _r, req) => {
          if (req.url.endsWith('/api/profile')) {
            return {
              status: 200,
              body: Buffer.from(JSON.stringify({ username: 'admin', role: 'admin' })),
              headers: {},
            };
          }
          if (req.url.endsWith('/api/users') && req.method === 'GET') {
            return { status: 200, body: Buffer.from('[]'), headers: {} };
          }
          if (req.url.endsWith('/api/users') && req.method === 'POST') {
            createdOnServer = JSON.parse(req.body ?? '{}') as { username: string; password: string };
            throw new Error('simulated network timeout after Frigate committed user');
          }
          return { status: 404, body: Buffer.alloc(0), headers: {} };
        },
        unsignedFetch: async (_s, _r, req) => {
          if (req.url.endsWith('/api/login') && req.method === 'POST') {
            const body = JSON.parse(req.body ?? '{}') as { user: string; password: string };
            if (
              createdOnServer &&
              body.user === createdOnServer.username &&
              body.password === createdOnServer.password
            ) {
              return {
                status: 200,
                body: Buffer.from('{}'),
                headers: { 'set-cookie': ['frigate_token=tok123; Path=/'] },
              };
            }
            return { status: 401, body: Buffer.from('{}'), headers: {} };
          }
          if (req.url.endsWith('/api/logout') && req.headers?.Cookie === 'frigate_token=tok123') {
            loggedOut = true;
            return { status: 200, body: Buffer.from('{}'), headers: {} };
          }
          return { status: 404, body: Buffer.alloc(0), headers: {} };
        },
      },
    );
    expect(lost.ok).toBe(true);
    expect(loggedOut).toBe(true);
    if (!lost.ok) throw new Error('expected recovered frigate login');
    const out = BringHandedOver.parse(lost.output);
    expect(out.items[0]?.status).toBe('sealed');
    if (out.items[0]?.status !== 'sealed' || !createdOnServer) throw new Error('expected sealed');
    expect(await openSealedLogin(frigateLock.lock, out.items[0].login, frigateLock.lockPrivateKey)).toEqual({
      kind: 'account',
      username: (createdOnServer as { username: string }).username,
      password: (createdOnServer as { password: string }).password,
    });
  });

  it('refuses bring.begin with passkey_required and makes no ticket when no passkey works here (none, plain-http, made-up origin, other RP)', async () => {
    const auditEntries: HandOverAuditEntry[] = [];
    let storedPasskeys: Array<{ id: string; rpId: string | null; transports: string[] }> = [];
    const fakeDb = {
      select: () => ({
        from: () => ({
          where: (cond: unknown) => {
            const rps = extractStringsForColumn(cond, 'rp_id');
            const filtered = storedPasskeys.filter((p) => {
              if (!rps || rps.length === 0) return true;
              return (
                (p.rpId !== null && rps.includes(p.rpId)) ||
                (p.rpId === null && rps.includes('app.whombat.com'))
              );
            });
            return {
              orderBy: () => ({
                limit: () => Promise.resolve(filtered),
              }),
            };
          },
        }),
      }),
    };
    const services = {
      db: fakeDb,
      clock: () => NOW,
      log: { info() {}, warn() {}, error() {}, debug() {} },
    } as unknown as Services;
    const trust = {
      relyingParty: () => ({ rpId: 'app.whombat.com', origins: ['https://app.whombat.com'] }),
      personalPasskeys: {
        isHostedOrigin: (o: string) => o === 'https://app.whombat.com',
        rpIdHere: () => 'whombat.app',
      },
      ownAddress: { hosts: () => ['my-whombat.whombat.app'] },
    } as unknown as TrustService;
    const owner = makeOwner();
    const port = defaultBringPasskeyPort(services, trust);
    const deps: HomeBringOptions = {
      passkeys: port,
      recordAudit: async (_s, e) => {
        auditEntries.push(e);
      },
    };
    const askBegin = (session: SessionScope, rpId?: 'app.whombat.com' | 'whombat.app') =>
      answerHomeBring(
        services,
        trust,
        owner,
        session,
        {
          api: HOME_API,
          lang: 'en',
          call: 'bring.begin',
          input: {
            box: boxA.peerId,
            home: 'Linden Lane',
            connections: ['con_protect'],
            ...(rpId ? { rpId } : {}),
          },
        },
        deps,
      );

    // 1. Account has no passkey at all -> passkey_required
    const sNoPasskey = makeScope();
    expect(await askBegin(sNoPasskey)).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'bring', problem: 'passkey_required' },
    });

    // Give the account a passkey under app.whombat.com and test transport/RP refusals.
    storedPasskeys = [{ id: 'cred_hosted', rpId: 'app.whombat.com', transports: ['internal'] }];

    // 2. Plain-HTTP page (insecure context) -> passkey_required
    const sPlainHttp: SessionScope = {
      claimBegin: null,
      transport: {
        via: 'direct',
        network: 'lan',
        tls: false,
        door: 'open',
        page: { origin: 'http://whombat.local', secureContext: false },
      },
    };
    expect(await askBegin(sPlainHttp)).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'bring', problem: 'passkey_required' },
    });

    // 3. Made-up HTTPS Origin over a direct connection -> passkey_required
    const sMadeUpOrigin: SessionScope = {
      claimBegin: null,
      transport: {
        via: 'direct',
        network: 'lan',
        tls: true,
        door: 'open',
        page: { origin: 'https://spoofed.example', secureContext: true },
      },
    };
    expect(await askBegin(sMadeUpOrigin)).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'bring', problem: 'passkey_required' },
    });

    // 4. Passkey exists only under another RP (`app.whombat.com`), but session asks for `whombat.app` -> passkey_required
    const sOtherRp = makeScope();
    expect(await askBegin(sOtherRp, 'whombat.app')).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'bring', problem: 'passkey_required' },
    });

    // Also on the box's own HTTPS page (which uses `whombat.app`) when only `app.whombat.com` exists -> passkey_required
    const sBoxPageOtherRp: SessionScope = {
      claimBegin: null,
      transport: {
        via: 'direct',
        network: 'lan',
        tls: true,
        page: { origin: 'https://my-whombat.whombat.app', secureContext: true },
      },
    };
    expect(await askBegin(sBoxPageOtherRp)).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'bring', problem: 'passkey_required' },
    });

    // None of those sessions received a ticket, so any handOver attempt gets `expired`, nothing is sealed, and audit is empty.
    const lock = makeSignedLock(boxA, {
      family: 'unifi_protect',
      address: '192.168.20.10',
      certificate: CERT_A,
    });
    for (const s of [sNoPasskey, sPlainHttp, sMadeUpOrigin, sOtherRp, sBoxPageOtherRp]) {
      expect(
        await answerHomeBring(
          services,
          trust,
          owner,
          s,
          {
            api: HOME_API,
            lang: 'en',
            call: 'bring.handOver',
            input: {
              ticket: `bt_${'A'.repeat(43)}`,
              items: [{ connection: 'con_protect', lock: lock.lock }],
            },
          },
          deps,
        ),
      ).toEqual({ ok: false, api: HOME_API, error: { code: 'bring', problem: 'expired' } });
    }
    expect(auditEntries).toEqual([]);
  });

  it('handles ESPHome too_old, devices/get_api_key fallback, and UniFi sign_in/too_old in handOver', async () => {
    const rows = [
      makeRow({
        id: 'con_esp_old',
        catalogId: 'esphome',
        label: 'Old Builder',
        baseUrl: 'http://192.168.20.30:6052',
        fields: { url: 'http://192.168.20.30:6052' },
      }),
      makeRow({
        id: 'con_esp_fallback',
        catalogId: 'esphome',
        label: 'Fallback Builder',
        baseUrl: 'http://192.168.20.31:6052',
        fields: { url: 'http://192.168.20.31:6052' },
      }),
      makeRow({
        id: 'con_unifi_auth',
        catalogId: 'unifi_protect',
        label: 'Expired Protect',
        baseUrl: 'https://192.168.20.10/proxy/protect/integration',
        fields: { url: 'https://192.168.20.10', fingerprint: CERT_A },
      }),
      makeRow({
        id: 'con_victron',
        catalogId: 'victron',
        label: 'GX',
        signIn: 'none',
        secretEnc: null,
        baseUrl: 'http://192.168.20.50:502',
        fields: { url: 'http://192.168.20.50:502' },
      }),
    ];
    const { services } = makeFakeServices(rows);
    const owner = makeOwner();
    const session = makeScope();
    const pk = fakePasskeys('require');

    const begunRes = await answerHomeBring(
      services,
      dummyTrust,
      owner,
      session,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.begin',
        input: {
          box: boxA.peerId,
          home: 'Linden Lane',
          connections: ['con_esp_old', 'con_esp_fallback', 'con_unifi_auth', 'con_victron'],
        },
      },
      { passkeys: pk.port },
    );
    if (!begunRes.ok) throw new Error('begin failed');
    const begun = BringBegun.parse(begunRes.output);

    const oldLock = makeSignedLock(boxA, {
      lock: 'lk_a2b3c4d5e6f7g2h3',
      family: 'esphome',
      address: '192.168.20.41',
      certificate: null,
    });
    const fbLock = makeSignedLock(boxA, {
      lock: 'lk_b3c4d5e6f7g2h3j4',
      family: 'esphome',
      address: '192.168.20.42',
      certificate: null,
    });
    const authLock = makeSignedLock(boxA, {
      lock: 'lk_c4d5e6f7g2h3j4k5',
      family: 'unifi_protect',
      address: '192.168.20.10',
      certificate: CERT_A,
    });
    const victronWrongLock = makeSignedLock(boxA, {
      lock: 'lk_d5e6f7g2h3j4k5l6',
      family: 'unifi_protect' as ConnectionFamily,
      address: '192.168.20.50',
      certificate: null,
    });

    const handed = await answerHomeBring(
      services,
      dummyTrust,
      owner,
      session,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.handOver',
        input: {
          ticket: begun.ticket,
          touch: fakeTouch(begun.passkey.challenge),
          items: [
            {
              connection: 'con_esp_old',
              device: esphomeDeviceRef('con_esp_old', 'plug.yaml'),
              lock: oldLock.lock,
            },
            {
              connection: 'con_esp_fallback',
              device: esphomeDeviceRef('con_esp_fallback', 'lamp.yaml'),
              lock: fbLock.lock,
            },
            { connection: 'con_unifi_auth', lock: authLock.lock },
            { connection: 'con_victron', lock: victronWrongLock.lock },
          ],
        },
      },
      {
        passkeys: pk.port,
        openSecret: () => 'expired-key',
        recordAudit: async () => {},
        signedFetch: async () => {
          throw new ConnectionAuthError('expired');
        },
        openEsphome: async (_s, row) =>
          ({
            async call(method) {
              if (method === 'devices/list') {
                return {
                  ok: true,
                  result: {
                    configured: [
                      {
                        configuration: row.id === 'con_esp_old' ? 'plug.yaml' : 'lamp.yaml',
                        friendly_name: 'Node',
                        address: row.id === 'con_esp_old' ? '192.168.20.41' : '192.168.20.42',
                      },
                    ],
                  },
                };
              }
              if (row.id === 'con_esp_old') return { ok: false, code: 'unknown_command' };
              if (method === 'devices/get_encryption_key') return { ok: false, code: 'unknown_command' };
              if (method === 'devices/get_api_key') return { ok: true, result: NOISE_KEY };
              return { ok: false, code: 'unknown_command' };
            },
            close() {},
          }) as EsphomeBuilderClient,
      },
    );
    expect(handed.ok).toBe(true);
    if (!handed.ok) throw new Error('expected ok');
    const out = BringHandedOver.parse(handed.output);
    expect(out.items[0]).toEqual({ status: 'problem', problem: 'too_old' });
    expect(out.items[1]?.status).toBe('sealed');
    if (out.items[1]?.status === 'sealed') {
      expect(await openSealedLogin(fbLock.lock, out.items[1].login, fbLock.lockPrivateKey)).toEqual({
        kind: 'noise_key',
        key: NOISE_KEY,
      });
    }
    expect(out.items[2]).toEqual({ status: 'problem', problem: 'sign_in' });
    expect(out.items[3]).toEqual({ status: 'problem', problem: 'lock' });
  });

  it('seals unifi_network keys, steps past Frigate 409 races, refuses uncreated lost Frigate answers, and rejects ESPHome edge cases', async () => {
    const netKey = 'unifi-network-console-key-abcdef123456';
    const createdUsers: string[] = [];
    const rows = [
      makeRow({
        id: 'con_unifi_net',
        catalogId: 'unifi_network',
        label: 'UniFi Network',
        baseUrl: 'https://192.168.20.11/proxy/network/integration',
        fields: { url: 'https://192.168.20.11', fingerprint: CERT_A },
      }),
      makeRow({
        id: 'con_frig_race',
        catalogId: 'frigate',
        label: 'Frigate Race',
        baseUrl: 'https://192.168.20.21:8971',
        fields: { url: 'https://192.168.20.21:8971', username: 'admin', fingerprint: CERT_B },
      }),
      makeRow({
        id: 'con_frig_lost_fail',
        catalogId: 'frigate',
        label: 'Frigate Lost Uncreated',
        baseUrl: 'https://192.168.20.22:8971',
        fields: { url: 'https://192.168.20.22:8971', username: 'admin', fingerprint: CERT_B },
      }),
      makeRow({
        id: 'con_esp_edge',
        catalogId: 'esphome',
        label: 'ESPHome Edge',
        baseUrl: 'http://192.168.20.31:6052',
        fields: { url: 'http://192.168.20.31:6052' },
      }),
    ];
    const { services } = makeFakeServices(rows);
    const owner = makeOwner();
    const session = makeScope();
    const pk = fakePasskeys('require');

    const begunRes = await answerHomeBring(
      services,
      dummyTrust,
      owner,
      session,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.begin',
        input: {
          box: boxA.peerId,
          home: 'Linden Lane',
          connections: ['con_unifi_net', 'con_frig_race', 'con_frig_lost_fail', 'con_esp_edge'],
        },
      },
      { passkeys: pk.port },
    );
    if (!begunRes.ok) throw new Error('begin failed');
    const begun = BringBegun.parse(begunRes.output);

    const netLock = makeSignedLock(boxA, {
      lock: 'lk_e2f3g4h5j6k7m2n3',
      family: 'unifi_protect',
      address: '192.168.20.11',
      certificate: CERT_A,
    });
    const raceLock = makeSignedLock(boxA, {
      lock: 'lk_f3g4h5j6k7m2n3p4',
      family: 'frigate',
      address: '192.168.20.21',
      certificate: CERT_B,
    });
    const lostFailLock = makeSignedLock(boxA, {
      lock: 'lk_g4h5j6k7m2n3p4q5',
      family: 'frigate',
      address: '192.168.20.22',
      certificate: CERT_B,
    });
    const espPlainLock = makeSignedLock(boxA, {
      lock: 'lk_h5j6k7m2n3p4q5r6',
      family: 'esphome',
      address: '192.168.20.61',
      certificate: null,
    });
    const espMovedLock = makeSignedLock(boxA, {
      lock: 'lk_j6k7m2n3p4q5r6s7',
      family: 'esphome',
      address: '192.168.20.99',
      certificate: null,
    });
    const espWithCertLock = makeSignedLock(boxA, {
      lock: 'lk_k7m2n3p4q5r6s7t2',
      family: 'esphome',
      address: '192.168.20.62',
      certificate: CERT_A,
    });
    const espMissingLock = makeSignedLock(boxA, {
      lock: 'lk_m2n3p4q5r6s7t2u3',
      family: 'esphome',
      address: '192.168.20.63',
      certificate: null,
    });

    const handed = await answerHomeBring(
      services,
      dummyTrust,
      owner,
      session,
      {
        api: HOME_API,
        lang: 'en',
        call: 'bring.handOver',
        input: {
          ticket: begun.ticket,
          touch: fakeTouch(begun.passkey.challenge),
          items: [
            { connection: 'con_unifi_net', lock: netLock.lock },
            { connection: 'con_frig_race', lock: raceLock.lock },
            { connection: 'con_frig_lost_fail', lock: lostFailLock.lock },
            { connection: 'con_esp_edge', lock: espPlainLock.lock }, // missing item.device -> lock
            {
              connection: 'con_esp_edge',
              device: esphomeDeviceRef('con_esp_edge', 'plain.yaml'),
              lock: espPlainLock.lock,
            }, // unencrypted -> no_login
            {
              connection: 'con_esp_edge',
              device: esphomeDeviceRef('con_esp_edge', 'good.yaml'),
              lock: espMovedLock.lock,
            }, // wrong IP -> moved
            {
              connection: 'con_esp_edge',
              device: esphomeDeviceRef('con_esp_edge', 'good.yaml'),
              lock: espWithCertLock.lock,
            }, // cert on esphome -> moved
            {
              connection: 'con_esp_edge',
              device: esphomeDeviceRef('con_esp_edge', 'deleted.yaml'),
              lock: espMissingLock.lock,
            }, // missing device -> not_connected
          ],
        },
      },
      {
        passkeys: pk.port,
        openSecret: (_s, row) => (row.id === 'con_unifi_net' ? netKey : 'frigate-admin-pw'),
        recordAudit: async () => {},
        signedFetch: async (_s, row, req) => {
          if (row.id === 'con_unifi_net') {
            return { status: 200, body: Buffer.from('{}'), headers: {} };
          }
          if (req.method === 'GET' && req.url.endsWith('/api/profile')) {
            return {
              status: 200,
              body: Buffer.from(JSON.stringify({ username: 'admin', role: 'admin' })),
              headers: {},
            };
          }
          if (req.method === 'GET' && req.url.endsWith('/api/users')) {
            return {
              status: 200,
              body: Buffer.from(JSON.stringify([{ username: 'whombat_home_linden_lane', role: 'viewer' }])),
              headers: {},
            };
          }
          if (req.method === 'POST' && req.url.endsWith('/api/users')) {
            const parsed = JSON.parse(req.body ?? '{}') as { username: string };
            if (row.id === 'con_frig_lost_fail') throw new Error('socket hang up');
            if (parsed.username === 'whombat_home_linden_lane_2') {
              return { status: 409, body: Buffer.from('already exists'), headers: {} };
            }
            createdUsers.push(parsed.username);
            return { status: 201, body: Buffer.from('{}'), headers: {} };
          }
          return { status: 404, body: Buffer.alloc(0), headers: {} };
        },
        unsignedFetch: async () => ({ status: 401, body: Buffer.from('invalid'), headers: {} }),
        openEsphome: async () =>
          ({
            async call(method) {
              if (method === 'devices/list') {
                return {
                  ok: true,
                  result: {
                    configured: [
                      {
                        configuration: 'plain.yaml',
                        friendly_name: 'Plain',
                        address: '192.168.20.61',
                        has_encryption: false,
                      },
                      { configuration: 'good.yaml', friendly_name: 'Good', address: '192.168.20.62' },
                    ],
                  },
                };
              }
              return { ok: true, result: { key: NOISE_KEY } };
            },
            close() {},
          }) as EsphomeBuilderClient,
      },
    );

    expect(handed.ok).toBe(true);
    if (!handed.ok) throw new Error('expected ok');
    const out = BringHandedOver.parse(handed.output);
    expect(out.items[0]?.status).toBe('sealed');
    if (out.items[0]?.status === 'sealed') {
      expect(await openSealedLogin(netLock.lock, out.items[0].login, netLock.lockPrivateKey)).toEqual({
        kind: 'api_key',
        key: netKey,
      });
    }
    expect(out.items[1]?.status).toBe('sealed');
    if (out.items[1]?.status === 'sealed') {
      const opened = await openSealedLogin(raceLock.lock, out.items[1].login, raceLock.lockPrivateKey);
      expect(opened).toMatchObject({ kind: 'account', username: 'whombat_home_linden_lane_3' });
    }
    expect(createdUsers).toEqual(['whombat_home_linden_lane_3']);
    expect(out.items[2]).toEqual({ status: 'problem', problem: 'unreachable' });
    expect(out.items[3]).toEqual({ status: 'problem', problem: 'lock' });
    expect(out.items[4]).toEqual({ status: 'problem', problem: 'no_login' });
    expect(out.items[5]).toEqual({ status: 'problem', problem: 'moved' });
    expect(out.items[6]).toEqual({ status: 'problem', problem: 'moved' });
    expect(out.items[7]).toEqual({ status: 'problem', problem: 'not_connected' });
  });
});
