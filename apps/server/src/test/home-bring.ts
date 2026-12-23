/**
 * What the tests of bringing connections along to Whombat Home share: a Home box with its signed locks, connections, a Whombat
 * without Postgres, a passkey, and a Frigate that keeps users, passwords, roles and sign-ins.
 */
import { createPrivateKey, createPublicKey, sign as cryptoSign } from 'node:crypto';
import { deriveKeyPair } from '@whombat/core/feedback/drop';
import {
  type ConnectionLock,
  connectionLockText,
  type HomeRemoteHelpRequestOptions,
} from '@whombat/home-api/v2';
import { base64urlEncode, peerIdFromEd25519PublicKey } from '@whombat/protocol';
import type { CatalogConnectionRow } from '../connections/types';
import { principals } from '../db/schema/index';
import type { HomeBringOptions } from '../home-bring/ops';
import type { BringPasskeyPort } from '../home-bring/tickets';
import { KeyCustody } from '../keys/custody';
import type { SessionScope } from '../managed/claim';
import type { SessionPrincipal } from '../managed/trust';
import type { TrustService } from '../managed/trust-service';
import type { Services } from '../services';

export const NOW = new Date('2026-12-22T14:30:00.000Z');
export const CERT_A =
  '89:39:7E:F2:8E:53:5B:28:19:B0:38:3C:DF:03:3A:B5:C7:EE:4F:9C:33:59:79:77:E3:EC:E8:8F:E0:9F:70:E7';
export const CERT_B =
  'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
export const NOISE_KEY = Buffer.alloc(32, 0x42).toString('base64');

export const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export function makeBoxIdentity(seedByte: number) {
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

export function makeSignedLock(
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

export function makeRow(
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

export function extractStringsForColumn(cond: unknown, columnName: string): string[] | null {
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

export function makeFakeServices(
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
    custody: new KeyCustody(undefined),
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

export const dummyTrust = {} as TrustService;

export const OWNER_PEER = makeBoxIdentity(10).peerId;
export const MEMBER_PEER = makeBoxIdentity(11).peerId;
export const ASSIST_PEER = makeBoxIdentity(12).peerId;

export function makeOwner(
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

export function makeMember(admin = false): SessionPrincipal {
  return {
    peerId: MEMBER_PEER,
    publicKey: new Uint8Array(32),
    endpoint: { id: 'end_member', accountId: 'acc_member', revokedAt: null },
    account: { id: 'acc_member', name: 'Teo' },
    member: { principalId: 'prn_member', burrowId: 'bur_owner', access: admin ? 'admin' : 'talk', admin },
    protocolMinor: 145,
  } as unknown as SessionPrincipal;
}

export function makeAssistant(): SessionPrincipal {
  return {
    peerId: ASSIST_PEER,
    publicKey: new Uint8Array(32),
    endpoint: null,
    account: { id: 'acc_owner', name: 'Mara' },
    assistant: { burrowId: 'bur_owner', principalId: 'prn_dusty' },
    protocolMinor: 145,
  } as unknown as SessionPrincipal;
}

export function makeScope(): SessionScope {
  return { claimBegin: null };
}

export function fakePasskeys(
  mode: 'require' | 'required',
  opts: { acceptChallenge?: boolean } = {},
): {
  port: BringPasskeyPort;
  seenChallenges: string[];
  /** The owner removed it. */
  removed: boolean;
} {
  const state: { port: BringPasskeyPort; seenChallenges: string[]; removed: boolean } = {
    seenChallenges: [],
    removed: false,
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
      async isThere({ credentialId }) {
        return credentialId === 'cred_owner_1' && !state.removed;
      },
    },
  };
  return state;
}

export function fakeTouch(challenge: string, credentialId = 'cred_owner_1') {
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

export function jsonReply(
  status: number,
  body: unknown,
  peer?: { peerAddress?: string | undefined; peerCertSha256?: string | undefined },
) {
  return {
    status,
    body: Buffer.from(JSON.stringify(body)),
    headers: {} as Record<string, string | string[] | undefined>,
    ...(peer?.peerAddress !== undefined ? { peerAddress: peer.peerAddress } : {}),
    ...(peer?.peerCertSha256 !== undefined ? { peerCertSha256: peer.peerCertSha256 } : {}),
  };
}

type FrigateFetch = NonNullable<HomeBringOptions['signedFetch']>;

/** A Frigate as the hand-over meets it: `signed` is the Whombat's admin there, `plain` whoever signs in or nobody. */
export function fakeFrigate(
  opts: {
    delayMs?: number;
    cert?: string;
    /** What `GET /api/users` answers instead of its users. */
    usersBody?: unknown;
    /** The role a new user really gets. */
    makes?: string;
  } = {},
) {
  const users = new Map<string, { password: string; role: string }>([
    ['admin', { password: 'admin-pw', role: 'admin' }],
  ]);
  const sessions = new Map<string, string>();
  const requests: string[] = [];
  /** Changed while a test runs. */
  const now: {
    /** What signing in answers instead: a status, or nothing at all. */
    login: number | 'nothing' | null;
    /** Making a user works, and its answer gets lost. */
    loseMade: boolean;
    /** Names that are already there, whatever they are. */
    taken: number;
    /** What the bare address leads to. */
    bare: 'frigate' | 'another site';
  } = { login: null, loseMade: false, taken: 0, bare: 'frigate' };
  const cert = opts.cert ?? CERT_B;

  async function answer(req: Parameters<FrigateFetch>[2], who: string | null) {
    const path = new URL(req.url).pathname;
    const method = req.method;
    requests.push(`${method} ${path}`);
    if (opts.delayMs) await new Promise((done) => setTimeout(done, opts.delayMs));
    const peer = { peerAddress: req.requireAddress, peerCertSha256: cert };
    if (req.headers?.Host && now.bare === 'another site') return jsonReply(200, 'A blog', peer);
    if (method === 'POST' && path === '/api/login') {
      if (now.login === 'nothing') throw new Error('socket hang up');
      if (now.login !== null) return jsonReply(now.login, { message: 'Login failed' }, peer);
      const { user, password } = JSON.parse(req.body ?? '{}') as { user: string; password: string };
      if (users.get(user)?.password !== password) return jsonReply(401, { message: 'Login failed' }, peer);
      const token = `tok_${sessions.size + 1}`;
      sessions.set(token, user);
      return { ...jsonReply(200, {}, peer), headers: { 'set-cookie': [`frigate_token=${token}; Path=/`] } };
    }
    const token = /frigate_token=([^;\s]+)/.exec(req.headers?.Cookie ?? '')?.[1] ?? '';
    const user = who ?? sessions.get(token);
    const role = user ? users.get(user)?.role : undefined;
    if (!user || !role) return jsonReply(401, { message: 'auth required' }, peer);
    if (path === '/api/logout') {
      sessions.delete(token);
      return jsonReply(200, {}, peer);
    }
    if (path === '/api/profile') return jsonReply(200, { username: user, role }, peer);
    if (role !== 'admin') return jsonReply(403, { message: 'forbidden' }, peer);
    if (path === '/api/users' && method === 'GET') {
      const all = [...users].map(([username, u]) => ({ username, role: u.role }));
      return jsonReply(200, opts.usersBody ?? all, peer);
    }
    if (path === '/api/users' && method === 'POST') {
      const made = JSON.parse(req.body ?? '{}') as { username: string; password: string; role: string };
      if (now.taken > 0) {
        now.taken -= 1;
        return jsonReply(409, { message: 'username already exists' }, peer);
      }
      users.set(made.username, { password: made.password, role: opts.makes ?? made.role });
      if (now.loseMade) throw new Error('socket hang up');
      return jsonReply(201, {}, peer);
    }
    const removed = /^\/api\/users\/([^/]+)$/.exec(path)?.[1];
    if (removed && method === 'DELETE') {
      users.delete(decodeURIComponent(removed));
      return jsonReply(200, {}, peer);
    }
    return jsonReply(404, {}, peer);
  }

  const signedFetch: FrigateFetch = (_s, _row, req) => answer(req, 'admin');
  const unsignedFetch: FrigateFetch = (_s, _row, req) => answer(req, null);
  return { users, sessions, requests, now, signedFetch, unsignedFetch };
}
