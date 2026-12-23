/**
 * A touch before a person's passkeys change (docs/decisions/passkeys.md PK-15): every way to add a passkey asks for one the
 * account already has for app.whombat.com, a yes counts once, for its own change, device, session and time, and removing
 * one without a touch makes the next wait a day. Postgres holds the passkeys and the wait, and runs two removals at once.
 */
import { randomBytes } from 'node:crypto';
import {
  boxPasskeyRegisterChallengeBase64url,
  HOSTED_APP_ORIGIN,
  HOSTED_APP_RP_ID,
  newPasskeyOwner,
  PASSKEY_ANDROID_ORIGINS,
  type PasskeyChange,
  type PasskeyConfirmBeginOutput,
  PERSONAL_PASSKEY_RP_ID,
  passkeyChangeChallengeBase64url,
  passkeyLinkChallenge,
  passkeyRegisterChallengeBase64url,
  personalPasskeyLinkChallengeBase64url,
  personalPasskeyRegisterChallengeBase64url,
  sealPasskeyOwner,
  signOwnerPasskey,
} from '@whombat/protocol/session';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts, appliancePasskeys } from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { SoftwareAuthenticator, touchFirst } from '../test/webauthn';
import type { SessionTransport } from './direct/transport';
import { SECURITY_NOTICES } from './security-push';
import { TEST_WAYS, type TestIdentity, type TestSessionClient, testIdentity } from './testing';

const HOST = 'quiet-otter-lamp.whombat.app';
const ANDROID = PASSKEY_ANDROID_ORIGINS[0];
const DAY = 24 * 60 * 60 * 1000;
const page = (origin: string, secureContext = true): SessionTransport => ({
  via: 'direct',
  network: 'door',
  tls: true,
  page: { origin, secureContext },
  host: HOST,
});
const APP_PAGE = page(HOSTED_APP_ORIGIN);
const OWN_PAGE = page(`https://${HOST}`);

const m = useManagedRuntime({
  seed: true,
  // As in production: the hosted app's own name, so its older passkeys and today's share one RP ID.
  env: { WHOMBAT_APP_URL: HOSTED_APP_ORIGIN },
  prepare: (manager) => manager.setLink('off'),
  sessions: { maxUnenrolled: 64, maxUnenrolledDirect: 64, maxUnenrolledDoor: 64, unenrolledDoorPerPeer: 64 },
});
m.manager.ownAddress = {
  v: 1,
  enabled: true,
  label: 'quiet-otter-lamp',
  host: HOST,
  acme: { state: 'idle' },
};

type Answer = {
  t: string;
  code?: string;
  output?: Record<string, unknown>;
  details?: Record<string, unknown>;
};
const out = <T = Record<string, unknown>>(r: unknown) => (r as { output: T }).output;
const codeOf = (r: unknown) => (r as Answer).details?.code ?? (r as Answer).code ?? (r as Answer).t;
const hex32 = () => randomBytes(32).toString('hex');

/** A passkey with its owner key, as a device holds them. */
function key(o: { synced?: boolean } = {}) {
  const auth = new SoftwareAuthenticator({ synced: o.synced ?? true });
  const owner = newPasskeyOwner();
  const prf = new Uint8Array(randomBytes(32));
  const list = (credentialId = auth.id) =>
    signOwnerPasskey(
      {
        kind: 'whombat.owner-passkey/1',
        credentialId,
        userHandle: owner.userHandle,
        publicKey: auth.publicKey,
        revision: 1,
        appliances: [m.appliance.peerId],
        sealedSeed: sealPasskeyOwner(owner.seed, prf, credentialId),
      },
      owner.seed,
    );
  return { auth, owner, list };
}
type Key = ReturnType<typeof key>;

/** Every way a passkey comes to an account here, as the phone app does it (its origin works for all of them). */
const ADD = {
  'passkey.register': async (client: TestSessionClient, k: Key) => {
    const begin = out<{ applianceNonce: string; user: { id: string } }>(
      await client.request('passkey.register.begin', {}),
    );
    const controlNonce = hex32();
    const response = k.auth.create({
      rpId: HOSTED_APP_RP_ID,
      origin: ANDROID,
      challenge: passkeyRegisterChallengeBase64url({
        controlNonce,
        applianceNonce: begin.applianceNonce,
        appliance: m.appliance.peerId,
      }),
      userId: begin.user.id,
    });
    return client.request('passkey.register', { controlNonce, response, name: 'Key' });
  },
  'passkey.link': async (client: TestSessionClient, k: Key) => {
    const begin = out<{ applianceNonce: string; endpoint: string }>(
      await client.request('passkey.register.begin', { ownerHandle: k.owner.userHandle }),
    );
    const record = k.list();
    const response = k.auth.get({
      rpId: HOSTED_APP_RP_ID,
      origin: ANDROID,
      challenge: passkeyLinkChallenge({
        nonce: begin.applianceNonce,
        endpoint: begin.endpoint,
        appliance: m.appliance.peerId,
        record,
      }),
      userHandle: k.owner.userHandle,
    });
    return client.request('passkey.link', { record, response, name: 'Key' });
  },
  'personalPasskey.register': async (client: TestSessionClient, k: Key, rpId: string = HOSTED_APP_RP_ID) => {
    const begin = out<{ nonce: string }>(await client.request('personalPasskey.begin', { rpId }));
    const response = k.auth.create({
      rpId,
      origin: ANDROID,
      challenge: personalPasskeyRegisterChallengeBase64url({
        nonce: begin.nonce,
        appliance: m.appliance.peerId,
        endpoint: mara.peerId,
      }),
      userId: k.owner.userHandle,
    });
    const input = { nonce: begin.nonce, response, record: k.list(), name: 'Key' };
    return client.request('personalPasskey.register', input);
  },
  'personalPasskey.link': async (
    client: TestSessionClient,
    k: Key,
    o: { credentialId?: string; peerId?: string } = {},
  ) => {
    const begin = out<{ nonce: string }>(
      await client.request('personalPasskey.begin', { rpId: HOSTED_APP_RP_ID }),
    );
    const items = [{ appliance: m.appliance.peerId, nonce: begin.nonce }];
    const response = k.auth.get({
      rpId: HOSTED_APP_RP_ID,
      origin: ANDROID,
      challenge: personalPasskeyLinkChallengeBase64url({ items, endpoint: o.peerId ?? mara.peerId }),
      userHandle: k.owner.userHandle,
    });
    const id = o.credentialId ?? k.auth.id;
    const input = { nonce: begin.nonce, items, response: { ...response, id, rawId: id }, name: 'Key' };
    return client.request('personalPasskey.link', { ...input, record: k.list(id) });
  },
  'boxPasskey.register': async (client: TestSessionClient, k: Key) => {
    const begin = out<{ nonce: string; user: { id: string } }>(
      await client.request('boxPasskey.register.begin', {}),
    );
    const response = k.auth.create({
      rpId: HOST,
      origin: ANDROID,
      challenge: boxPasskeyRegisterChallengeBase64url({
        nonce: begin.nonce,
        appliance: m.appliance.peerId,
        rpId: HOST,
      }),
      userId: begin.user.id,
    });
    return client.request('boxPasskey.register', { nonce: begin.nonce, response, name: 'Key' });
  },
} as const;
type Way = keyof typeof ADD;
const WAYS = Object.keys(ADD) as Way[];

/** A touch of `k` before a change, as the phone gives it. */
const touch = (client: TestSessionClient, k: Key, change?: PasskeyChange, origin: string = ANDROID) =>
  touchFirst(client, { keys: [k.auth], origin, ...(change ? { change } : {}) });
const begin = async (client: TestSessionClient, change: PasskeyChange = { do: 'add' }) =>
  out<PasskeyConfirmBeginOutput>(await client.request('passkey.confirm.begin', { change }));
const remove = async (client: TestSessionClient, id: string) => client.request('passkey.remove', { id });

const live = async (id: string) => {
  const [row] = await m.t.services.db.select().from(appliancePasskeys).where(eq(appliancePasskeys.id, id));
  return row !== undefined && row.removedAt === null;
};

let mara: TestIdentity & { accountId: string };
let app: TestSessionClient;
/** How far the Whombat's clock is moved on. */
let later = 0;

beforeAll(() => {
  m.t.services.clock = () => new Date(Date.now() + later);
  m.runtime.trust.ways = () => TEST_WAYS;
});

/** An account past its first day with no passkeys, and a phone of its own (the limit on requests counts per device). */
beforeEach(async () => {
  later = 0;
  mara = await m.enroll(IDS.mara);
  await m.t.services.db.delete(appliancePasskeys);
  await m.t.services.db
    .update(accounts)
    .set({ createdAt: new Date(Date.now() - 30 * DAY), passkeyWaitUntil: null })
    .where(eq(accounts.id, mara.accountId));
  app = await m.client(mara);
});

afterEach(() => {
  app.close();
  vi.restoreAllMocks();
});

/** The account's first passkey, for app.whombat.com. */
async function first(k = key(), way: Way = 'personalPasskey.register') {
  expect(codeOf(await ADD[way](app, k))).toBe('result');
  return k;
}

describe('adding a passkey to an account that has one for app.whombat.com', () => {
  it.each(WAYS)('%s asks for a touch of it, for each passkey again', async (way) => {
    const mine = await first();
    const second = key();
    expect(codeOf(await ADD[way](app, second))).toBe('passkey_required');
    expect(await live(second.auth.id)).toBe(false);

    const { begun, answer } = await touch(app, mine);
    expect(begun).toMatchObject({
      ask: 'touch',
      until: null,
      options: {
        rpId: HOSTED_APP_RP_ID,
        userVerification: 'required',
        allowCredentials: [{ id: mine.auth.id }],
      },
    });
    // What the device computes itself from what it knows, and compares before anything is signed.
    expect(begun.options?.challenge).toBe(
      passkeyChangeChallengeBase64url({
        nonce: begun.nonce ?? '',
        appliance: m.appliance.peerId,
        endpoint: mara.peerId,
        change: { do: 'add' },
      }),
    );
    expect(codeOf(answer)).toBe('result');
    const third = key();
    expect(codeOf(await ADD[way](app, third))).toBe('result');
    expect(await live(third.auth.id)).toBe(true);
    // One yes, one passkey.
    expect(codeOf(await ADD[way](app, key()))).toBe('passkey_required');
  });

  it.each(['passkey.register', 'passkey.link', 'personalPasskey.link'] as const)(
    'counts one made with %s as one for app.whombat.com',
    async (way) => {
      const mine = await first(key(), way);
      expect(codeOf(await ADD['personalPasskey.register'](app, key()))).toBe('passkey_required');
      expect((await begin(app)).options?.allowCredentials.map((c) => c.id)).toEqual([mine.auth.id]);
    },
  );

  it('asks nothing while the account’s passkeys are all for other places', async () => {
    await ADD['personalPasskey.register'](app, key(), PERSONAL_PASSKEY_RP_ID);
    await ADD['boxPasskey.register'](app, key());
    expect(await begin(app)).toEqual({ ask: 'nothing', nonce: null, options: null, until: null });
    expect(codeOf(await ADD['personalPasskey.register'](app, key()))).toBe('result');
    expect((await begin(app)).ask).toBe('touch');
  });

  it.each(['passkey.link', 'personalPasskey.link'] as const)(
    '%s asks nothing for the passkey that is here already',
    async (way) => {
      const mine = await first(key(), way);
      expect(codeOf(await ADD[way](app, mine))).toBe('result');
      expect(await live(mine.auth.id)).toBe(true);
    },
  );

  it('takes a synced one under “Only passkeys that stay on one device”, which can’t lift the question', async () => {
    const mine = await first();
    await app.request('passkeys.policy', { deviceBoundOnly: true });
    try {
      expect(codeOf(await ADD['personalPasskey.register'](app, key({ synced: false })))).toBe(
        'passkey_required',
      );
      expect(codeOf((await touch(app, mine)).answer)).toBe('result');
      expect(codeOf(await ADD['personalPasskey.register'](app, key({ synced: false })))).toBe('result');
    } finally {
      await app.request('passkeys.policy', { deviceBoundOnly: false });
    }
  });
});

describe('the touch', () => {
  it('confirms nothing when it was made for another Whombat, device, change or nonce', async () => {
    const mine = await first();
    const wrong: ((nonce: string) => Parameters<typeof passkeyChangeChallengeBase64url>[0])[] = [
      (nonce) => ({ ...right(nonce), appliance: testIdentity().peerId }),
      (nonce) => ({ ...right(nonce), endpoint: testIdentity().peerId }),
      (nonce) => ({ ...right(nonce), change: { do: 'remove', id: mine.auth.id } }),
      () => right(hex32()),
    ];
    const right = (nonce: string) => ({
      nonce,
      appliance: m.appliance.peerId,
      endpoint: mara.peerId,
      change: { do: 'add' } as const,
    });
    for (const make of [...wrong, right]) {
      const { nonce } = await begin(app);
      const challenge = passkeyChangeChallengeBase64url(make(nonce ?? ''));
      const response = mine.auth.get({ rpId: HOSTED_APP_RP_ID, origin: ANDROID, challenge });
      const answer = await app.request('passkey.confirm', { nonce, response });
      expect(codeOf(answer)).toBe(make === right ? 'result' : 'passkey_invalid');
      if (make !== right)
        expect(codeOf(await ADD['personalPasskey.register'](app, key()))).toBe('passkey_required');
    }
  });

  it('is refused without user verification, from another origin, or from a passkey that isn’t theirs', async () => {
    const mine = await first();
    const gone = key();
    await touch(app, mine);
    await ADD['personalPasskey.register'](app, gone);
    await remove(app, gone.auth.id);
    // Another account's, live on this Whombat.
    const theirs = key();
    const [row] = await m.t.services.db.select().from(appliancePasskeys);
    const other = `acc_${hex32().slice(0, 12)}`;
    await m.t.services.db.insert(accounts).values({ id: other, email: `${other}@example.com` });
    await m.t.services.db.insert(appliancePasskeys).values({
      ...(row as NonNullable<typeof row>),
      id: theirs.auth.id,
      accountId: other,
      rpId: HOSTED_APP_RP_ID,
      ownerHandle: theirs.owner.userHandle,
      userHandle: theirs.owner.userHandle,
      publicKey: Buffer.from(theirs.auth.publicKey, 'base64url'),
      removedAt: null,
    });
    const cases = [
      { k: mine, uv: false },
      { k: mine, origin: 'https://evil.example' },
      { k: gone },
      { k: theirs },
      { k: key() },
    ];
    for (const { k, uv, origin } of cases) {
      const { nonce, options } = await begin(app);
      const response = k.auth.get({
        rpId: HOSTED_APP_RP_ID,
        origin: origin ?? ANDROID,
        challenge: options?.challenge ?? '',
        userHandle: k.owner.userHandle,
        ...(uv === false && { uv }),
      });
      expect(codeOf(await app.request('passkey.confirm', { nonce, response }))).toBe('passkey_invalid');
      expect(codeOf(await ADD['personalPasskey.register'](app, key()))).toBe('passkey_required');
    }
  });

  it('answers its begin once, within five minutes', async () => {
    const mine = await first();
    const sign = (challenge = '') => mine.auth.get({ rpId: HOSTED_APP_RP_ID, origin: ANDROID, challenge });
    // A begin that was replaced, and one that ran out.
    const old = await begin(app);
    await begin(app);
    const late = { nonce: old.nonce, response: sign(old.options?.challenge) };
    expect(codeOf(await app.request('passkey.confirm', late))).toBe('passkey_invalid');
    const slow = await begin(app);
    later = 5 * 60_000 + 1_000;
    const tooLate = { nonce: slow.nonce, response: sign(slow.options?.challenge) };
    expect(codeOf(await app.request('passkey.confirm', tooLate))).toBe('passkey_invalid');
    // The same answer twice.
    const once = await begin(app);
    const answer = { nonce: once.nonce, response: sign(once.options?.challenge) };
    expect(codeOf(await app.request('passkey.confirm', answer))).toBe('result');
    expect(codeOf(await app.request('passkey.confirm', answer))).toBe('passkey_invalid');
  });

  it('counts in its own session, for its own change, for five minutes, while the passkey is still there', async () => {
    const mine = await first();
    const add = async (client = app) => codeOf(await ADD['personalPasskey.register'](client, key()));

    // Another session of the same device.
    const other = await m.client(mara);
    await touch(app, mine);
    expect(await add(other)).toBe('passkey_required');
    expect(await add()).toBe('result');

    // Given for a removal.
    await m.t.services.db.delete(appliancePasskeys);
    await first(mine);
    expect(codeOf((await touch(app, mine, { do: 'remove', id: mine.auth.id })).answer)).toBe('result');
    expect(await add()).toBe('passkey_required');

    // Too long ago.
    await touch(app, mine);
    later = 5 * 60_000 + 1_000;
    expect(await add()).toBe('passkey_required');
    later = 0;

    // The passkey touched was removed meanwhile, and another one is still there.
    const spare = key();
    await touch(app, mine);
    expect(codeOf(await ADD['personalPasskey.register'](app, spare))).toBe('result');
    expect(codeOf((await touch(app, spare)).answer)).toBe('result');
    expect(codeOf(await remove(other, spare.auth.id))).toBe('result');
    expect(await add()).toBe('passkey_required');

    // Asked about another change meanwhile: the first yes is gone.
    await touch(app, mine);
    await begin(app, { do: 'remove', id: mine.auth.id });
    expect(await add()).toBe('passkey_required');
    other.close();
  });

  it('isn’t asked for again while a yes is still unused and has time left to make a passkey', async () => {
    const mine = await first();
    await touch(app, mine);
    // The device's prompt for the new passkey was dismissed, and the person tries again.
    later = 2 * 60_000;
    expect(await begin(app)).toEqual({ ask: 'nothing', nonce: null, options: null, until: null });
    expect(codeOf(await ADD['personalPasskey.register'](app, key()))).toBe('result');
    expect((await begin(app)).ask).toBe('touch');
    // With less left than making one may take, it is asked for afresh.
    await touch(app, mine);
    later += 3 * 60_000;
    expect((await begin(app)).ask).toBe('touch');
    expect(codeOf(await ADD['personalPasskey.register'](app, key()))).toBe('passkey_required');
  });
});

describe('removing a passkey', () => {
  it('with a touch lets the next one in at once', async () => {
    const mine = await first();
    const { begun, answer } = await touch(app, mine, { do: 'remove', id: mine.auth.id });
    expect(begun.ask).toBe('touch');
    expect(codeOf(answer)).toBe('result');
    const pushed = vi.spyOn(m.runtime.trust.push as NonNullable<typeof m.runtime.trust.push>, 'security');
    expect(out(await remove(app, mine.auth.id))).toEqual({ ok: true });
    expect(await live(mine.auth.id)).toBe(false);
    expect(pushed).not.toHaveBeenCalled();
    expect((await begin(app)).ask).toBe('nothing');
    expect(codeOf(await ADD['personalPasskey.register'](app, key()))).toBe('result');
  });

  it.each(WAYS)('without one is just as quick, and %s waits a day', async (way) => {
    const mine = await first();
    const pushed = vi.spyOn(m.runtime.trust.push as NonNullable<typeof m.runtime.trust.push>, 'security');
    const answer = out<{ ok: boolean; addFrom?: string }>(await remove(app, mine.auth.id));
    expect(await live(mine.auth.id)).toBe(false);
    const wait = Date.parse(answer.addFrom ?? '') - Date.now();
    expect(wait).toBeGreaterThan(DAY - 60_000);
    expect(wait).toBeLessThanOrEqual(DAY);
    expect(pushed).toHaveBeenCalledWith(
      [mara.accountId],
      `passkey-removed:${mine.auth.id}`,
      SECURITY_NOTICES.passkeyRemoved,
    );
    expect(out(await app.request('passkeys.list', {})).addFrom).toBe(answer.addFrom);
    expect(await begin(app)).toEqual({ ask: 'wait', nonce: null, options: null, until: answer.addFrom });
    expect(await ADD[way](app, key())).toMatchObject({
      t: 'error',
      code: 'not_allowed',
      details: { code: 'passkey_wait', until: answer.addFrom },
    });
    later = DAY + 1_000;
    const next = await m.client(mara);
    expect(out(await next.request('passkeys.list', {})).addFrom).toBeUndefined();
    expect((await begin(next)).ask).toBe('nothing');
    expect(codeOf(await ADD[way](next, key()))).toBe('result');
    next.close();
  });

  it('costs nothing while another for app.whombat.com stays, or when it was for another place', async () => {
    const mine = await first();
    const second = key();
    await touch(app, mine);
    await ADD['personalPasskey.register'](app, second);
    const change = { do: 'remove', id: second.auth.id } as const;
    expect((await begin(app, change)).ask).toBe('nothing');
    expect(out(await remove(app, second.auth.id))).toEqual({ ok: true });
    await m.t.services.db.delete(appliancePasskeys);
    const box = key();
    await ADD['boxPasskey.register'](app, box);
    expect(out(await remove(app, box.auth.id))).toEqual({ ok: true });
    expect((await begin(app)).ask).toBe('nothing');
  });

  it('takes its turn, so two at once can’t each count the other’s passkey as the one that stays', async () => {
    const [one, two] = [await first(), key()];
    await touch(app, one);
    expect(codeOf(await ADD['personalPasskey.register'](app, two))).toBe('result');
    let commit = () => {};
    let held = () => {};
    const holding = new Promise<void>((r) => {
      held = r;
    });
    // The first removal half done: it holds the account's passkeys lock, and nobody else sees its change yet.
    const removal = m.t.services.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`whombat/passkeys/${mara.accountId}`}))`);
      await tx
        .update(appliancePasskeys)
        .set({ removedAt: new Date(), removedByAccountId: mara.accountId })
        .where(eq(appliancePasskeys.id, one.auth.id));
      held();
      await new Promise<void>((r) => {
        commit = r;
      });
    });
    await holding;
    const second = remove(app, two.auth.id);
    try {
      await vi.waitFor(async () => {
        const [waiting] = await m.t.services.db.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_locks
              where locktype = 'advisory' and not granted
                and database = (select oid from pg_database where datname = current_database())`,
        );
        expect(waiting?.n).toBeGreaterThan(0);
      });
    } finally {
      commit();
      await removal;
    }
    expect(out(await second).addFrom).toEqual(expect.any(String));
    expect(codeOf(await ADD['personalPasskey.register'](app, key()))).toBe('passkey_wait');
  });

  it('makes nobody wait in the account’s first day here', async () => {
    await m.t.services.db
      .update(accounts)
      .set({ createdAt: new Date(Date.now() - DAY / 2) })
      .where(eq(accounts.id, mara.accountId));
    const mine = await first();
    // One already there is asked for all the same.
    expect(codeOf(await ADD['personalPasskey.register'](app, key()))).toBe('passkey_required');
    expect((await begin(app, { do: 'remove', id: mine.auth.id })).ask).toBe('nothing');
    expect(out(await remove(app, mine.auth.id))).toEqual({ ok: true });
    const again = key();
    expect(codeOf(await ADD['personalPasskey.register'](app, again))).toBe('result');
    // An account that starts after now isn't new: a clock was wrong.
    await m.t.services.db
      .update(accounts)
      .set({ createdAt: new Date(Date.now() + 3 * DAY) })
      .where(eq(accounts.id, mara.accountId));
    expect(out(await remove(app, again.auth.id)).addFrom).toEqual(expect.any(String));
  });

  it('leaves the wait where it is when someone else takes the removed one over', async () => {
    const mine = await first();
    await remove(app, mine.auth.id);
    // A member saves a passkey of theirs under the removed one's id: the row is theirs now (OPK-S04).
    const invited = out<{ secret: string }>(
      await app.request('members.invite', { name: 'Noor', access: 'ask' }),
    );
    const device = testIdentity();
    const noor = await m.client(device);
    expect(
      codeOf(
        await noor.request('enroll.invite.accept', {
          secret: invited.secret,
          name: 'Noor',
          endpoint: { label: 'Phone', platform: 'android' },
        }),
      ),
    ).toBe('result');
    const forged = key();
    const taken = { credentialId: mine.auth.id, peerId: device.peerId };
    expect(codeOf(await ADD['personalPasskey.link'](noor, forged, taken))).toBe('result');
    const [row] = await m.t.services.db
      .select()
      .from(appliancePasskeys)
      .where(eq(appliancePasskeys.id, mine.auth.id));
    expect(row?.accountId).not.toBe(mara.accountId);
    expect(codeOf(await ADD['personalPasskey.register'](app, key()))).toBe('passkey_wait');
    // The rule is each account's own: the member has one now, and is asked for it.
    expect((await begin(noor)).ask).toBe('touch');
    expect(codeOf(await ADD['personalPasskey.link'](noor, key(), { peerId: device.peerId }))).toBe(
      'passkey_required',
    );
    noor.close();
  });

  it('holds nobody up over a wait written while the clock was wrong', async () => {
    await m.t.services.db
      .update(accounts)
      .set({ passkeyWaitUntil: new Date(Date.now() + 400 * DAY) })
      .where(eq(accounts.id, mara.accountId));
    expect((await begin(app)).ask).toBe('nothing');
    expect(codeOf(await ADD['personalPasskey.register'](app, key()))).toBe('result');
  });
});

describe('where the touch can be given', () => {
  it('at app.whombat.com takes its own passkeys, the older ones too', async () => {
    const older = await first(key(), 'passkey.register');
    await touch(app, older);
    const today = key();
    await ADD['personalPasskey.register'](app, today);
    for (const k of [older, today]) {
      const web = await m.client(mara, { transport: APP_PAGE });
      const { begun, answer } = await touch(web, k, undefined, HOSTED_APP_ORIGIN);
      expect(begun.options?.rpId).toBe(HOSTED_APP_RP_ID);
      expect(begun.options?.allowCredentials.map((c) => c.id).sort()).toEqual(
        [older.auth.id, today.auth.id].sort(),
      );
      expect(codeOf(answer)).toBe('result');
      web.close();
    }
  });

  it('on the Whombat’s own page takes the ones for that page, and says so when there are none', async () => {
    const own = await m.client(mara, { transport: OWN_PAGE });
    const anywhere = key();
    await ADD['personalPasskey.register'](app, anywhere, PERSONAL_PASSKEY_RP_ID);
    const box = key();
    await ADD['boxPasskey.register'](app, box);
    const mine = await first();
    const origin = `https://${HOST}`;

    const with1 = await touch(own, anywhere, undefined, origin);
    expect(with1.begun.options?.rpId).toBe(PERSONAL_PASSKEY_RP_ID);
    expect(codeOf(with1.answer)).toBe('result');
    await remove(app, anywhere.auth.id);
    const with2 = await touch(own, box, undefined, origin);
    expect(with2.begun.options?.rpId).toBe(HOST);
    expect(codeOf(with2.answer)).toBe('result');
    await remove(app, box.auth.id);
    // Only the one for app.whombat.com is left, which this page can't ask for.
    expect(await begin(own)).toEqual({ ask: 'elsewhere', nonce: null, options: null, until: null });
    expect((await begin(own, { do: 'remove', id: mine.auth.id })).ask).toBe('elsewhere');
    own.close();
  });

  it('nowhere on a page without a secure context', async () => {
    await first();
    const plain = await m.client(mara, { transport: page(HOSTED_APP_ORIGIN, false) });
    expect((await begin(plain)).ask).toBe('elsewhere');
    plain.close();
  });

  it('is asked of an enrolled device only', async () => {
    const stranger = await m.client();
    expect(codeOf(await stranger.request('passkey.confirm.begin', { change: { do: 'add' } }))).toBe(
      'enrollment_required',
    );
    stranger.close();
  });
});
