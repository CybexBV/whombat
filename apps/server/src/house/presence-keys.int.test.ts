/**
 * A phone's presence-only key: registered over the person's own session, then a session of its own on a direct
 * connection that may only report Home or Away, and the key going with the device, sharing, House access, the member
 * and the house.
 *
 * Needs Postgres: the key lives in its own table (`house_presence_keys`, migration 0112), each report and each cascade
 * is checked in the commit's transaction, and the foreign keys take it with the house.
 */
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type HousePresenceResponse,
  type HousePresenceSetResponse,
  newId,
  type Preferences,
} from '@whombat/core';
import { HOUSE_PHONE_PRESENCE_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  accounts,
  applianceEndpoints,
  housePermissions,
  housePresence,
  housePresenceKeys,
  houses,
  principals,
} from '../db/schema/index';
import type { SessionTransport } from '../managed/direct/transport';
import { PRESENCE_KEY_OP, PRESENCE_KEY_REPORTS_PER_MINUTE } from '../managed/dispatcher';
import { MAX_SESSIONS_PER_PRESENCE_KEY } from '../managed/session/registry';
import { type TestSessionClient, testIdentity } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { closeHouseService } from './index';

const m = useManagedRuntime({ seed: true });

const B = { burrow: 'burrow-hq' };
const LAN: SessionTransport = { via: 'direct', network: 'lan', tls: false, page: null };
const SPOT = { lat: 52.3702, lon: 4.8952, radiusM: 150, label: 'Canal house' };

let houseId: string;
let owner: Awaited<ReturnType<typeof m.enroll>>;

async function okResult<T>(client: TestSessionClient, op: string, input: unknown): Promise<T> {
  const ans = await client.request(op, input);
  if (ans.t !== 'result') throw new Error(`${op} failed: ${JSON.stringify(ans)}`);
  return ans.output as T;
}

/** The channel a key's session lands on: `presence` while the box has it, `enroll` (an unknown key) once it went. */
async function channelOf(key: ReturnType<typeof testIdentity>): Promise<string | undefined> {
  const c = await m.client(key, { transport: LAN });
  const welcome = c.received.find((msg) => msg.t === 'welcome') as { channel?: string } | undefined;
  c.close();
  await c.closed;
  return welcome?.channel;
}

async function keysOf(principalId: string) {
  return m.t.services.db
    .select()
    .from(housePresenceKeys)
    .where(eq(housePresenceKeys.principalId, principalId));
}

/** Registers a fresh presence-only key from `device`'s session and returns it. */
async function registerKey(device: TestSessionClient) {
  const key = testIdentity();
  const out = await okResult<{ peerId: string | null }>(device, 'house.presence.reporter.set', {
    burrow: B.burrow,
    publicKey: key.publicKey,
  });
  expect(out.peerId).toBe(key.peerId);
  return key;
}

const now = () => m.t.services.clock().toISOString();
const report = (state: 'home' | 'away', seenAt = now()) => ({ params: B, body: { state, seenAt } });

async function createMember(
  name: string,
  handle: string,
): Promise<{ principalId: string; accountId: string }> {
  const accountId = newId('account');
  const principalId = newId('principal');
  const at = m.t.services.clock();
  const preferences: Preferences = {
    theme: 'system',
    timeZone: null,
    locale: 'en',
    notifications: { ...DEFAULT_NOTIFICATION_PREFERENCES },
  };
  await m.t.services.db.insert(accounts).values({
    id: accountId,
    email: `${handle}@example.com`,
    name,
    preferences,
    createdAt: at,
    emailVerifiedAt: at,
  });
  const keys = m.t.services.custody.newPrincipalKeys(principalId);
  await m.t.services.db.insert(principals).values({
    id: principalId,
    burrowId: TEST_BURROW_ID,
    kind: 'person',
    name,
    shortName: name,
    handle,
    publicKey: keys.publicKey,
    fingerprint: keys.fingerprint,
    secretKeyEnc: keys.secretKeyEnc,
    createdAt: at,
    accountId,
    initials: name.slice(0, 2).toUpperCase(),
    tone: 'sage',
    memberAccess: 'ask',
    invitedById: IDS.mara,
  });
  return { principalId, accountId };
}

beforeAll(async () => {
  houseId = newId('house');
  const at = m.t.services.clock();
  await m.t.services.db.insert(houses).values({
    id: houseId,
    burrowId: TEST_BURROW_ID,
    name: 'Maple House',
    spot: SPOT,
    createdAt: at,
    updatedAt: at,
  });
  owner = await m.enroll(IDS.mara);
  const device = await m.client(owner);
  await okResult(device, 'house.presence.set', {
    params: B,
    body: { sharing: true, backgroundAllowed: true },
  });
  device.close();
});

afterAll(() => {
  closeHouseService(m.t.services);
});

describe('a phone’s presence-only key', () => {
  it('reports Home or Away on a direct connection and nothing else', async () => {
    const device = await m.client(owner);
    const key = await registerKey(device);

    // Never a device: not in the endpoints an older release reads after a rollback, not in the person's device list.
    const asEndpoint = await m.t.services.db
      .select()
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.peerId, key.peerId));
    expect(asEndpoint).toHaveLength(0);
    const listed = await okResult<{ endpoints: { id: string }[] }>(device, 'endpoints.list', {});
    expect(listed.endpoints.map((e) => e.id)).not.toContain(key.peerId);
    expect(listed.endpoints).toHaveLength(1);

    // Through the relay, or from an app that doesn't know such a session, the key is refused.
    await expect(m.client(key)).rejects.toThrow(/presence_key/);
    await expect(m.client(key, { transport: LAN, minor: HOUSE_PHONE_PRESENCE_MINOR - 1 })).rejects.toThrow(
      /presence_key/,
    );

    const locked = await m.client(key, { transport: LAN });
    const welcome = locked.received.find((msg) => msg.t === 'welcome');
    expect(welcome).toMatchObject({ channel: 'presence', principal: null, endpointId: null, direct: null });

    // The locked phone's report lands as the person's own, and the answer is only theirs and the circle.
    const seenAt = now();
    const out = await okResult<HousePresenceSetResponse>(locked, PRESENCE_KEY_OP, report('away', seenAt));
    expect(Object.keys(out).sort()).toEqual(['me', 'spot']);
    expect(out.me).toMatchObject({ sharing: true, status: 'away' });
    expect(out.spot).toMatchObject({ lat: SPOT.lat, lon: SPOT.lon, radiusM: SPOT.radiusM });
    const read = await okResult<HousePresenceResponse>(device, 'house.presence', { params: B });
    expect(read.me).toMatchObject({ sharing: true, status: 'away' });

    // Sharing is the person's, never the key's; another burrow is no house of its.
    expect(await locked.request(PRESENCE_KEY_OP, { params: B, body: { sharing: false } })).toMatchObject({
      t: 'error',
      code: 'bad_request',
    });
    expect(
      await locked.request(PRESENCE_KEY_OP, { ...report('home'), params: { burrow: 'elsewhere' } }),
    ).toMatchObject({
      t: 'error',
      code: 'not_found',
    });

    // Every other op is unknown to it: through the dispatcher for all of them, over the wire for a few.
    const principal = locked.connection.principal;
    if (!principal) throw new Error('no principal');
    expect(principal.account).toBeNull();
    expect(principal.endpoint).toBeNull();
    expect(m.runtime.dispatcher.allowedOps(principal)).toEqual([PRESENCE_KEY_OP]);
    for (const op of m.runtime.dispatcher.allowlist.ops)
      if (op !== PRESENCE_KEY_OP) expect(m.runtime.dispatcher.resolve(principal, op).ok, op).toBe(false);
    for (const op of [
      'house.presence',
      'house.overview',
      'endpoints.list',
      'enroll.claim.begin',
      'house.presence.reporter.set',
    ])
      expect(await locked.request(op, { params: B }), op).toMatchObject({ t: 'error', code: 'unknown_op' });

    // It follows nothing and opens nothing.
    locked.send({ t: 'subscribe', sub: 's1', topics: [`conv:${IDS.general}`] });
    expect(
      await locked.waitFor(
        (msg) => msg.t === 'error' && (msg as { details?: { sub?: string } }).details?.sub === 's1',
      ),
    ).toMatchObject({ code: 'forbidden' });
    const opened = await locked.open({ kind: 'export', op: 'audit.export', input: { params: B } });
    expect(opened.answer.t).toBe('error');
    locked.close();
    device.close();
  });

  it('keeps to its rate and its sessions', async () => {
    const device = await m.client(owner);
    const key = await registerKey(device);

    // A newer session of the key closes its oldest beyond the limit.
    const sessions: TestSessionClient[] = [];
    for (let i = 0; i <= MAX_SESSIONS_PER_PRESENCE_KEY; i += 1)
      sessions.push(await m.client(key, { transport: LAN }));
    expect(await sessions[0]?.closed).toBe('overload');

    const last = sessions[sessions.length - 1] as TestSessionClient;
    for (let i = 0; i < PRESENCE_KEY_REPORTS_PER_MINUTE; i += 1)
      expect((await last.request(PRESENCE_KEY_OP, report('home'))).t).toBe('result');
    expect(await last.request(PRESENCE_KEY_OP, report('home'))).toMatchObject({
      t: 'error',
      code: 'rate_limited',
    });
    for (const s of sessions) s.close();
    device.close();
  });

  it('goes with sharing, the device, House access, the member and the house', async () => {
    let device = await m.client(owner);

    // Sharing off: the key goes in the same commit, and its open session ends at its next request.
    const key = await registerKey(device);
    const locked = await m.client(key, { transport: LAN });
    await okResult(device, 'house.presence.set', { params: B, body: { sharing: false } });
    expect(await keysOf(IDS.mara)).toHaveLength(0);
    locked.send({
      t: 'request',
      id: locked.newId(),
      op: PRESENCE_KEY_OP,
      input: report('home') as never,
      deadlineMs: 5_000,
    });
    expect(await locked.closed).toBe('endpoint_revoked');
    // Not sharing: no key is taken.
    expect(
      await device.request('house.presence.reporter.set', {
        burrow: B.burrow,
        publicKey: testIdentity().publicKey,
      }),
    ).toMatchObject({ t: 'error', code: 'bad_request', details: { code: 'not_sharing' } });
    await okResult(device, 'house.presence.set', { params: B, body: { sharing: true } });

    // A device's own key is never also a presence-only key.
    expect(
      await device.request('house.presence.reporter.set', { burrow: B.burrow, publicKey: owner.publicKey }),
    ).toMatchObject({ t: 'error', code: 'conflict' });

    // One key per device and house: registering again replaces it; null removes it.
    const first = await registerKey(device);
    const second = await registerKey(device);
    expect((await keysOf(IDS.mara)).map((k) => k.peerId)).toEqual([second.peerId]);
    expect(await channelOf(first)).toBe('enroll');
    expect(await channelOf(second)).toBe('presence');
    expect(
      await okResult(device, 'house.presence.reporter.set', { burrow: B.burrow, publicKey: null }),
    ).toEqual({
      peerId: null,
    });
    expect(await keysOf(IDS.mara)).toHaveLength(0);

    // The device that registered it is removed: the key and its live session go at once.
    const phone = await m.enroll(IDS.mara);
    const phoneSession = await m.client(phone);
    const phoneKey = await registerKey(phoneSession);
    const phoneLocked = await m.client(phoneKey, { transport: LAN });
    await okResult(device, 'endpoints.revoke', { endpointId: phone.endpointId });
    expect(await keysOf(IDS.mara)).toHaveLength(0);
    expect(await phoneLocked.closed).toBe('endpoint_revoked');
    // The revocation moved the account's authorization: its other sessions start again.
    device = await m.client(owner);

    // A member loses House: their key goes.
    const anna = await createMember('Anna', 'anna');
    await m.t.services.db.insert(housePermissions).values({
      houseId,
      principalId: anna.principalId,
      permissions: { see: true, use: false, doors: false, cameras: false, alerts: false, technical: false },
      defaultForYou: [],
      updatedAt: m.t.services.clock(),
    });
    const annaPhone = await m.client(await m.enroll(anna.principalId));
    await okResult(annaPhone, 'house.presence.set', { params: B, body: { sharing: true } });
    const annaKey = await registerKey(annaPhone);
    expect(
      await okResult<HousePresenceSetResponse>(
        await m.client(annaKey, { transport: LAN }),
        PRESENCE_KEY_OP,
        report('home'),
      ),
    ).toMatchObject({ me: { status: 'home' } });
    await okResult(device, 'house.permissions.set', {
      params: B,
      body: {
        principalId: anna.principalId,
        permissions: {
          see: false,
          use: false,
          doors: false,
          cameras: false,
          alerts: false,
          technical: false,
        },
      },
    });
    expect(await keysOf(anna.principalId)).toHaveLength(0);
    expect(await channelOf(annaKey)).toBe('enroll');

    // A member is removed: their key goes with them.
    const tijn = await createMember('Tijn', 'tijn');
    await m.t.services.db.insert(housePermissions).values({
      houseId,
      principalId: tijn.principalId,
      permissions: { see: true, use: false, doors: false, cameras: false, alerts: false, technical: false },
      defaultForYou: [],
      updatedAt: m.t.services.clock(),
    });
    const tijnPhone = await m.client(await m.enroll(tijn.principalId));
    await okResult(tijnPhone, 'house.presence.set', { params: B, body: { sharing: true } });
    await registerKey(tijnPhone);
    await okResult(device, 'members.remove', { principalId: tijn.principalId });
    expect(await keysOf(tijn.principalId)).toHaveLength(0);

    // The house goes: every key with it.
    await registerKey(device);
    expect(await keysOf(IDS.mara)).toHaveLength(1);
    await m.t.services.db.delete(housePresence).where(eq(housePresence.houseId, houseId));
    await m.t.services.db.delete(houses).where(eq(houses.id, houseId));
    expect(await m.t.services.db.select().from(housePresenceKeys)).toHaveLength(0);
    device.close();
  });
});
