/**
 * Your passkey (one-passkey.md): one passkey under `whombat.app` that each box checks itself. Made on the box's page
 * (the registration and the owner-signed list), linked with one touch for several Whombats, its list carried to control
 * and fetched back through a fake manager, signing in on the box's page and in the apps with only this box's origins
 * and the apps', members with passkeys of their own, backups and the declared set only the owner's, and remote help's
 * step-up on the page. Postgres holds the passkeys, their lists, the members and the signed events.
 */
import { randomBytes } from 'node:crypto';
import { KIT_PRF_SALT_V2_B64 } from '@whombat/core/backup';
import {
  HOSTED_APP_ORIGIN,
  HOSTED_APP_RP_ID,
  newPasskeyOwner,
  type OwnerPasskeyRecord,
  PASSKEY_ANDROID_ORIGINS,
  PERSONAL_PASSKEY_IOS_ORIGIN,
  PERSONAL_PASSKEY_RP_ID,
  type PersonalPasskeyLinkItem,
  passkeyEnrollChallengeBase64url,
  personalPasskeyLinkChallengeBase64url,
  personalPasskeyRegisterChallengeBase64url,
  sealPasskeyOwner,
  signOwnerPasskey,
} from '@whombat/protocol/session';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { appliancePasskeys, backupKeyState, backupPasskeyKeys, principals } from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { SoftwareAuthenticator, touchFirst } from '../test/webauthn';
import type { SessionTransport } from './direct/transport';
import { FakeSupport } from './fake-support';
import { ManagerCallError } from './ports';
import { RemoteHelpService, remoteHelpPasskeys } from './remote-help';
import { SECURITY_NOTICES } from './security-push';
import {
  managerRefusal,
  TEST_WAYS,
  type TestIdentity,
  type TestSessionClient,
  testIdentity,
} from './testing';

const LABEL = 'quiet-otter-lamp';
const HOST = `${LABEL}.whombat.app`;
const ORIGIN = `https://${HOST}`;
const OTHER_BOX_ORIGIN = 'https://bright-heron-field.whombat.app';
const OTHER_BOX = testIdentity().peerId;

const DOOR: SessionTransport = {
  via: 'direct',
  network: 'door',
  tls: true,
  page: { origin: ORIGIN, secureContext: true },
};

const m = useManagedRuntime({
  seed: true,
  // Link starts off: the lists wait on the box until it runs.
  prepare: (manager) => manager.setLink('off'),
  sessions: { maxUnenrolled: 64, maxUnenrolledDirect: 64, maxUnenrolledDoor: 64, unenrolledDoorPerPeer: 64 },
});
m.manager.ownAddress = { v: 1, enabled: true, label: LABEL, host: HOST, acme: { state: 'idle' } };

type Answer = { t: string; code?: string; output?: Record<string, unknown>; details?: { code?: string } };
const out = <T = Record<string, unknown>>(r: unknown) => (r as { output: T }).output;
const codeOf = (r: unknown) => (r as Answer).details?.code ?? (r as Answer).code;
const hex32 = () => randomBytes(32).toString('hex');

/** A person's passkey with its owner key, as a device holds them. */
function owned() {
  const auth = new SoftwareAuthenticator({ synced: true });
  const owner = newPasskeyOwner();
  const prf = new Uint8Array(randomBytes(32));
  const list = (o: { appliances: string[]; revision?: number; publicKey?: string; credentialId?: string }) =>
    signOwnerPasskey(
      {
        kind: 'whombat.owner-passkey/1',
        credentialId: o.credentialId ?? auth.id,
        userHandle: owner.userHandle,
        publicKey: o.publicKey ?? auth.publicKey,
        revision: o.revision ?? 1,
        appliances: o.appliances,
        sealedSeed: sealPasskeyOwner(owner.seed, prf, o.credentialId ?? auth.id),
      },
      owner.seed,
    );
  return { auth, owner, list };
}

type Begin = { nonce: string; rpId: string; appliance: string; host: string; user: { name: string } };
const begin = async (client: TestSessionClient) =>
  out<Begin>(await client.request('personalPasskey.begin', {}));

/** `personalPasskey.begin` → `create` → `personalPasskey.register`, as the device does on the box's page. */
async function register(
  client: TestSessionClient,
  peerId: string,
  key: ReturnType<typeof owned>,
  o: { record?: (k: ReturnType<typeof owned>) => OwnerPasskeyRecord; origin?: string } = {},
) {
  const b = await begin(client);
  const response = key.auth.create({
    rpId: PERSONAL_PASSKEY_RP_ID,
    origin: o.origin ?? ORIGIN,
    challenge: personalPasskeyRegisterChallengeBase64url({
      nonce: b.nonce,
      appliance: m.appliance.peerId,
      endpoint: peerId,
    }),
    userId: key.owner.userHandle,
  });
  const record = o.record ? o.record(key) : key.list({ appliances: [m.appliance.peerId, OTHER_BOX] });
  return (await client.request('personalPasskey.register', {
    nonce: b.nonce,
    response,
    record,
    name: 'iCloud Keychain',
    places: [{ appliance: OTHER_BOX, host: 'bright-heron-field.whombat.app' }],
  })) as Answer;
}

/** One link touch for this box and another one, from `client`'s device. */
async function linkTouch(
  client: TestSessionClient,
  peerId: string,
  key: ReturnType<typeof owned>,
  o: { nonce?: string; origin?: string } = {},
) {
  const b = await begin(client);
  const items: PersonalPasskeyLinkItem[] = [
    { appliance: OTHER_BOX, nonce: hex32() },
    { appliance: m.appliance.peerId, nonce: o.nonce ?? b.nonce },
  ];
  const response = key.auth.get({
    rpId: PERSONAL_PASSKEY_RP_ID,
    origin: o.origin ?? ORIGIN,
    challenge: personalPasskeyLinkChallengeBase64url({ items, endpoint: peerId }),
    userHandle: key.owner.userHandle,
  });
  return { nonce: b.nonce, items, response };
}

/** A new device joining on the box's page (or the Android app) with a passkey. */
async function join(
  key: ReturnType<typeof owned>,
  o: { origin?: string; transport?: SessionTransport } = {},
) {
  const me = testIdentity();
  const client = await m.client(me, { transport: o.transport ?? DOOR });
  const b = out<{ nonce: string; rpId: string; personalRpId?: string }>(
    await client.request('boxPasskey.enroll.begin', {}),
  );
  const response = key.auth.get({
    rpId: b.personalRpId ?? 'missing',
    origin: o.origin ?? ORIGIN,
    challenge: passkeyEnrollChallengeBase64url({ nonce: b.nonce, endpoint: me.peerId }),
    userHandle: key.owner.userHandle,
  });
  const answer = await client.request('boxPasskey.enroll', {
    nonce: b.nonce,
    response,
    endpoint: { label: 'New laptop', platform: 'web' },
  });
  client.close();
  return answer as Answer;
}

/** A device signing in from the apps (`enroll.passkey`), the nonce its own. */
async function appSignIn(
  key: ReturnType<typeof owned>,
  origin = PERSONAL_PASSKEY_IOS_ORIGIN,
  rpId: string = PERSONAL_PASSKEY_RP_ID,
) {
  const me = testIdentity();
  const client = await m.client(me);
  const nonce = hex32();
  const response = key.auth.get({
    rpId,
    origin,
    challenge: passkeyEnrollChallengeBase64url({ nonce, endpoint: me.peerId }),
    userHandle: key.owner.userHandle,
  });
  const answer = await client.request('enroll.passkey', {
    nonce,
    response,
    endpoint: { label: 'iPhone', platform: 'ios' },
  });
  client.close();
  return answer as Answer;
}

const rowOf = async (id: string) =>
  (await m.t.services.db.select().from(appliancePasskeys).where(eq(appliancePasskeys.id, id)))[0];

async function linkOn(on: boolean) {
  m.manager.setLink(on ? 'on' : 'off', on ? { label: LABEL } : {});
  // A read already on its way may have started before the change: the second one starts after it.
  await m.runtime.link.refresh();
  await m.runtime.link.refresh();
}

let mara: TestIdentity & { accountId: string };
let owner: TestSessionClient;
let app: TestSessionClient;
const mine = owned();

beforeAll(async () => {
  mara = await m.enroll(IDS.mara);
  owner = await m.client(mara, { transport: DOOR });
  app = await m.client(mara);
  m.runtime.trust.ways = () => TEST_WAYS;
});

describe('making your passkey on the box’s page', () => {
  it('begins with this box, its address and the person’s email, and is refused without an own address', async () => {
    const b = await begin(owner);
    expect(b).toMatchObject({ rpId: PERSONAL_PASSKEY_RP_ID, appliance: m.appliance.peerId, host: HOST });
    expect(b.user.name).toMatch(/@/);
    const own = m.runtime.trust.ownAddress;
    m.runtime.trust.ownAddress = null;
    try {
      expect(codeOf(await owner.request('personalPasskey.begin', {}))).toBe('own_address_unavailable');
    } finally {
      m.runtime.trust.ownAddress = own;
    }
  });

  it('refuses a list signed by another key, one without this box, or naming another public key', async () => {
    const stranger = owned();
    const cases: ((k: ReturnType<typeof owned>) => OwnerPasskeyRecord)[] = [
      // Signed by another owner key, then claimed for this one's handle.
      (k) => ({ ...stranger.list({ appliances: [m.appliance.peerId] }), userHandle: k.owner.userHandle }),
      (k) => k.list({ appliances: [OTHER_BOX] }),
      (k) => k.list({ appliances: [m.appliance.peerId], publicKey: stranger.auth.publicKey }),
    ];
    for (const record of cases) {
      const key = owned();
      expect(codeOf(await register(owner, mara.peerId, key, { record }))).toBe('passkey_invalid');
      expect(await rowOf(key.auth.id)).toBeUndefined();
    }
  });

  it('refuses a registration from another box’s page', async () => {
    const key = owned();
    expect(codeOf(await register(owner, mara.peerId, key, { origin: OTHER_BOX_ORIGIN }))).toBe(
      'passkey_invalid',
    );
  });

  it('keeps the credential with its list and this box’s address among the places', async () => {
    const made = await register(owner, mara.peerId, mine);
    expect(made).toMatchObject({
      t: 'result',
      output: { id: mine.auth.id, rpId: PERSONAL_PASSKEY_RP_ID, ownerHandle: mine.owner.userHandle },
    });
    const row = await rowOf(mine.auth.id);
    expect(row).toMatchObject({ rpId: PERSONAL_PASSKEY_RP_ID, userHandle: mine.owner.userHandle });
    expect(row?.ownerRecord?.record.revision).toBe(1);
    expect(row?.ownerRecord?.places).toEqual(
      expect.arrayContaining([
        { appliance: m.appliance.peerId, host: HOST },
        { appliance: OTHER_BOX, host: 'bright-heron-field.whombat.app' },
      ]),
    );
    // Link is off: the list waits on the box.
    await m.runtime.trust.personalPasskeys.settled();
    expect(m.manager.passkeyRecordPuts).toHaveLength(0);
  });
});

describe('signing in with it', () => {
  it('lets a new device in on the box’s own page and from the apps', async () => {
    expect(await join(mine)).toMatchObject({ t: 'result', output: { accountId: mara.accountId } });
    expect(await join(mine, { origin: PASSKEY_ANDROID_ORIGINS[0] })).toMatchObject({ t: 'result' });
    expect(await appSignIn(mine)).toMatchObject({ t: 'result', output: { accountId: mara.accountId } });
    expect(await appSignIn(mine, PASSKEY_ANDROID_ORIGINS[0])).toMatchObject({ t: 'result' });
  });

  it('refuses a touch made on another Whombat’s page, under another RP ID, or with another user handle', async () => {
    expect(codeOf(await join(mine, { origin: OTHER_BOX_ORIGIN }))).toBe('passkey_invalid');
    expect(codeOf(await join(mine, { origin: 'https://app.whombat.com' }))).toBe('passkey_invalid');
    expect(codeOf(await appSignIn(mine, OTHER_BOX_ORIGIN))).toBe('passkey_invalid');
    // This box's own page joins through its own checks (`boxPasskey.enroll`), never as a phone.
    expect(codeOf(await appSignIn(mine, ORIGIN))).toBe('passkey_invalid');
    expect(codeOf(await appSignIn(mine, PERSONAL_PASSKEY_IOS_ORIGIN, 'app.whombat.test'))).toBe(
      'passkey_invalid',
    );
    const other = owned();
    const swapped = { ...mine, owner: other.owner };
    expect(codeOf(await join(swapped))).toBe('passkey_invalid');
  });
});

describe('its list at control', () => {
  it('goes to control once Link runs, as the person’s, and is taken once', async () => {
    await linkOn(true);
    await m.runtime.trust.personalPasskeys.settled();
    expect(m.manager.passkeyRecordPuts.at(-1)).toMatchObject({
      byPerson: true,
      list: { record: { credentialId: mine.auth.id, revision: 1 } },
    });
    expect((await rowOf(mine.auth.id))?.ownerRecordAcked).toBe(1);
    const puts = m.manager.passkeyRecordPuts.length;
    expect(await m.runtime.trust.personalPasskeys.send()).toBe('done');
    expect(m.manager.passkeyRecordPuts).toHaveLength(puts);
  });

  it('is fetched back for a touch of this session’s begin, and none when control has none', async () => {
    const t = await linkTouch(app, mara.peerId, mine, { origin: PERSONAL_PASSKEY_IOS_ORIGIN });
    const got = out<{ record: OwnerPasskeyRecord | null; places: unknown[] }>(
      await app.request('personalPasskey.record', { nonce: t.nonce, items: t.items, response: t.response }),
    );
    expect(got.record?.credentialId).toBe(mine.auth.id);
    expect(got.places).toEqual(expect.arrayContaining([{ appliance: m.appliance.peerId, host: HOST }]));
    // Control is asked once per begin: the same touch again is refused here.
    expect(
      codeOf(
        await app.request('personalPasskey.record', { nonce: t.nonce, items: t.items, response: t.response }),
      ),
    ).toBe('passkey_invalid');

    const fresh = owned();
    const t2 = await linkTouch(app, mara.peerId, fresh, { origin: PERSONAL_PASSKEY_IOS_ORIGIN });
    expect(
      out(
        await app.request('personalPasskey.record', {
          nonce: t2.nonce,
          items: t2.items,
          response: t2.response,
        }),
      ),
    ).toEqual({ record: null, places: [] });
  });

  it('refuses a touch for another nonce, and is unavailable while Link doesn’t run', async () => {
    const t = await linkTouch(app, mara.peerId, mine, {
      nonce: hex32(),
      origin: PERSONAL_PASSKEY_IOS_ORIGIN,
    });
    expect(
      codeOf(
        await app.request('personalPasskey.record', { nonce: t.nonce, items: t.items, response: t.response }),
      ),
    ).toBe('passkey_invalid');
    await linkOn(false);
    const t2 = await linkTouch(app, mara.peerId, mine, { origin: PERSONAL_PASSKEY_IOS_ORIGIN });
    expect(
      codeOf(
        await app.request('personalPasskey.record', {
          nonce: t2.nonce,
          items: t2.items,
          response: t2.response,
        }),
      ),
    ).toBe('unavailable');
    await linkOn(true);
  });

  it('is unavailable while control is busy or refuses, and once an account asked ten times in an hour', async () => {
    const ask = async () => {
      const t = await linkTouch(app, mara.peerId, mine, { origin: PERSONAL_PASSKEY_IOS_ORIGIN });
      return app.request('personalPasskey.record', { nonce: t.nonce, items: t.items, response: t.response });
    };
    const path = '/v1/link/passkey-record/get';
    m.manager.passkeyRecordFail = managerRefusal(path, 'rate_limited: control refused passkey.record.get');
    expect(codeOf(await ask())).toBe('unavailable');
    // A refusal is about this Whombat (its Link ended at control, say): the device asks another one.
    m.manager.passkeyRecordFail = managerRefusal(path, 'forbidden link_ended: control refused it');
    expect(codeOf(await ask())).toBe('unavailable');
    m.manager.passkeyRecordFail = null;
    // An hour on, the earlier asks no longer count.
    const realClock = m.t.services.clock;
    m.t.services.clock = () => new Date(realClock().getTime() + 2 * 60 * 60_000);
    try {
      for (let i = 0; i < 10; i++)
        expect(out(await ask())).toMatchObject({ record: { credentialId: mine.auth.id } });
      expect(codeOf(await ask())).toBe('unavailable');
    } finally {
      m.t.services.clock = realClock;
    }
  });

  it('is sent again after control was away, and a newer list at control counts as taken', async () => {
    await m.runtime.trust.personalPasskeys.settled();
    const t = await linkTouch(owner, mara.peerId, mine);
    m.manager.passkeyRecordFail = new ManagerCallError(
      '/v1/link/passkey-record',
      503,
      'control_unreachable',
      'away',
    );
    const newer = mine.list({ appliances: [m.appliance.peerId, OTHER_BOX], revision: 2 });
    expect(
      await owner.request('personalPasskey.link', {
        nonce: t.nonce,
        items: t.items,
        response: t.response,
        record: newer,
        name: 'iCloud Keychain',
      }),
    ).toMatchObject({ t: 'result', output: { id: mine.auth.id } });
    expect((await rowOf(mine.auth.id))?.ownerRecord?.record.revision).toBe(2);
    await m.runtime.trust.personalPasskeys.settled();
    expect(await m.runtime.trust.personalPasskeys.send()).toBe('later');
    // Control's budget for this box ran out: not a refusal of the list, it goes again later.
    m.manager.passkeyRecordFail = managerRefusal(
      '/v1/link/passkey-record',
      'rate_limited: control refused passkey.record.put: too many',
    );
    expect(await m.runtime.trust.personalPasskeys.send()).toBe('later');
    expect((await rowOf(mine.auth.id))?.ownerRecordAcked ?? 0).toBeLessThan(2);
    m.manager.passkeyRecordFail = null;
    expect(await m.runtime.trust.personalPasskeys.send()).toBe('done');
    expect((await rowOf(mine.auth.id))?.ownerRecordAcked).toBe(2);

    // Control already has revision 5: the box's 3 is stale. Control keeps its own, so 3 doesn't count as taken (2, which
    // control took, still does), and it isn't sent again while the box runs.
    m.manager.passkeyLists.set(mine.auth.id, { list: 'x', revision: 5 });
    const t2 = await linkTouch(owner, mara.peerId, mine);
    await owner.request('personalPasskey.link', {
      nonce: t2.nonce,
      items: t2.items,
      response: t2.response,
      record: mine.list({ appliances: [m.appliance.peerId], revision: 3 }),
      name: 'iCloud Keychain',
    });
    await m.runtime.trust.personalPasskeys.settled();
    expect((await rowOf(mine.auth.id))?.ownerRecordAcked).toBe(2);
    const puts = m.manager.passkeyRecordPuts.length;
    expect(await m.runtime.trust.personalPasskeys.send()).toBe('done');
    expect(m.manager.passkeyRecordPuts).toHaveLength(puts);
  });

  it('counts only a list control took: a refused one leaves the backup kit waiting and isn’t sent again', async () => {
    const path = '/v1/link/passkey-record';
    const refusals = [
      managerRefusal(path, 'bad_request invalid: control refused passkey.record.put'),
      new ManagerCallError(path, 413, 'too_large', `manager ${path}: 413`),
    ];
    for (const refusal of refusals) {
      const key = owned();
      m.manager.passkeyRecordFail = refusal;
      expect(await register(owner, mara.peerId, key)).toMatchObject({ t: 'result' });
      await m.runtime.trust.personalPasskeys.settled();
      m.manager.passkeyRecordFail = null;
      // Null: control doesn't count this Whombat a sender of the list, so the passkey's backup kit is held back.
      expect((await rowOf(key.auth.id))?.ownerRecordAcked).toBeNull();
      const puts = m.manager.passkeyRecordPuts.length;
      expect(await m.runtime.trust.personalPasskeys.send()).toBe('done');
      expect(m.manager.passkeyRecordPuts).toHaveLength(puts);
      // The next list the device signs goes as any.
      const t = await linkTouch(owner, mara.peerId, key);
      await owner.request('personalPasskey.link', {
        nonce: t.nonce,
        items: t.items,
        response: t.response,
        record: key.list({ appliances: [m.appliance.peerId, OTHER_BOX], revision: 2 }),
        name: 'iCloud Keychain',
      });
      await m.runtime.trust.personalPasskeys.settled();
      expect((await rowOf(key.auth.id))?.ownerRecordAcked).toBe(2);
    }
  });

  it('doesn’t count a list as taken when control kept another one, which may not name this Whombat', async () => {
    // Two devices linked at once and control kept the other one's list, of the same or a newer revision.
    const raced = owned();
    m.manager.passkeyLists.set(raced.auth.id, { list: 'x', revision: 2 });
    expect(await register(owner, mara.peerId, raced)).toMatchObject({ t: 'result' });
    await m.runtime.trust.personalPasskeys.settled();
    // 0: no revision of this box's is at control, but control counts the box among the list's senders (the kit may go).
    expect((await rowOf(raced.auth.id))?.ownerRecordAcked).toBe(0);
    // The next link here signs a newer list with this Whombat in it, and that one is taken.
    const t = await linkTouch(owner, mara.peerId, raced);
    await owner.request('personalPasskey.link', {
      nonce: t.nonce,
      items: t.items,
      response: t.response,
      record: raced.list({ appliances: [m.appliance.peerId, OTHER_BOX], revision: 3 }),
      name: 'iCloud Keychain',
    });
    await m.runtime.trust.personalPasskeys.settled();
    expect((await rowOf(raced.auth.id))?.ownerRecordAcked).toBe(3);
  });
});

describe('remote help on the box’s page', () => {
  const choice = { level: 'look', duration: 'hour' } as const;

  beforeAll(() => {
    m.runtime.dispatcher.remoteHelp = new RemoteHelpService(
      m.t.services,
      new FakeSupport(() => m.t.services.clock().getTime(), { visitAfterMs: null }),
      { ...remoteHelpPasskeys(m.runtime.trust), waitS: 0 },
    );
  });

  afterAll(() => {
    m.runtime.dispatcher.remoteHelp = undefined;
  });

  it('asks for your passkey there and takes it for exactly the choice begun', async () => {
    expect(codeOf(await owner.request('remoteHelp.start', choice))).toBe('passkey_required');
    const begun = out<{
      nonce: string;
      options: { rpId: string; challenge: string; allowCredentials: { id: string }[] };
    }>(await owner.request('remoteHelp.confirmBegin', choice));
    expect(begun.options.rpId).toBe(PERSONAL_PASSKEY_RP_ID);
    expect(begun.options.allowCredentials.map((c) => c.id)).toContain(mine.auth.id);
    const signed = mine.auth.get({
      rpId: PERSONAL_PASSKEY_RP_ID,
      origin: ORIGIN,
      challenge: begun.options.challenge,
      userHandle: mine.owner.userHandle,
    });
    expect(await owner.request('remoteHelp.start', { ...choice, passkey: signed })).toMatchObject({
      t: 'result',
      output: { grant: { level: 'look' } },
    });
    await owner.request('remoteHelp.stop', {});
  });
});

describe('members', () => {
  const noorKey = owned();
  /** One of Mara's passkeys whose id Noor learns. */
  const squatted = owned();
  let noor: TestIdentity;
  let noorClient: TestSessionClient;

  beforeAll(async () => {
    const made = out<{ secret: string }>(
      await owner.request('members.invite', { name: 'Noor', access: 'ask' }),
    );
    noor = testIdentity();
    const c = await m.client(noor);
    expect(
      await c.request('enroll.invite.accept', {
        secret: made.secret,
        name: 'Noor',
        endpoint: { label: 'Noor’s phone', platform: 'web' },
      }),
    ).toMatchObject({ t: 'result' });
    c.close();
    noorClient = await m.client(noor, { transport: DOOR });
  });

  it('link their own passkey, with their name for it and never their made-up address', async () => {
    const b = await begin(noorClient);
    expect(b.user.name).toBe('Noor');
    const t = await linkTouch(noorClient, noor.peerId, noorKey);
    const linked = await noorClient.request('personalPasskey.link', {
      nonce: t.nonce,
      items: t.items,
      response: t.response,
      record: noorKey.list({ appliances: [OTHER_BOX, m.appliance.peerId] }),
      name: 'Noor’s passkey',
    });
    expect(linked).toMatchObject({
      t: 'result',
      output: { id: noorKey.auth.id, rpId: PERSONAL_PASSKEY_RP_ID },
    });
    await m.runtime.trust.personalPasskeys.settled();
    expect(m.manager.passkeyRecordPuts.at(-1)).toMatchObject({
      byPerson: false,
      list: { record: { credentialId: noorKey.auth.id } },
    });
  });

  it('refuse linking someone else’s credential, and a link touch for another nonce', async () => {
    // The owner's credential, presented with a list of its own by Noor: kept for Mara here.
    const t = await linkTouch(noorClient, noor.peerId, mine);
    expect(
      codeOf(
        await noorClient.request('personalPasskey.link', {
          nonce: t.nonce,
          items: t.items,
          response: t.response,
          record: mine.list({ appliances: [m.appliance.peerId], revision: 9 }),
          name: 'Not mine',
        }),
      ),
    ).toBe('passkey_invalid');
    const wrong = await linkTouch(noorClient, noor.peerId, noorKey, { nonce: hex32() });
    expect(
      codeOf(
        await noorClient.request('personalPasskey.link', {
          nonce: wrong.nonce,
          items: wrong.items,
          response: wrong.response,
          record: noorKey.list({ appliances: [m.appliance.peerId] }),
          name: 'Again',
        }),
      ),
    ).toBe('passkey_invalid');
  });

  it('make one of their own on the box’s page', async () => {
    const made = owned();
    expect(await register(noorClient, noor.peerId, made)).toMatchObject({
      t: 'result',
      output: { id: made.auth.id, rpId: PERSONAL_PASSKEY_RP_ID },
    });
    expect(await noorClient.request('passkey.remove', { id: made.auth.id })).toMatchObject({ t: 'result' });
  });

  it('sign a member’s new device in as the member, and list only their own', async () => {
    const joined = await join(noorKey);
    expect(joined).toMatchObject({ t: 'result' });
    expect((joined.output as { accountId: string }).accountId).not.toBe(mara.accountId);
    const listed = out<{ passkeys: { id: string }[] }>(await noorClient.request('passkeys.list', {}));
    expect(listed.passkeys.map((p) => p.id)).toEqual([noorKey.auth.id]);
    expect(codeOf(await noorClient.request('passkey.remove', { id: mine.auth.id }))).toBe('not_found');
  });

  it('never arm the backups nor reach control’s declared set', async () => {
    const armed = await noorClient.request('backup.passkeyKey.set', {
      credentialId: noorKey.auth.id,
      salt: KIT_PRF_SALT_V2_B64,
      key: Buffer.alloc(32, 7).toString('base64url'),
    });
    expect((armed as Answer).t).toBe('error');
    const declared = await m.runtime.trust.boxPasskeys.declaredSet();
    expect(declared).toContain(mine.auth.id);
    expect(declared).not.toContain(noorKey.auth.id);
  });

  it('get control’s answer to a list noted only on the row that sent it, not on one saved again meanwhile', async () => {
    await m.runtime.trust.personalPasskeys.settled();
    const gone = owned();
    // Another passkey under the same id, with an owner and a list of its own.
    const again = owned();
    (again.auth as { credentialId: Uint8Array }).credentialId = gone.auth.credentialId;
    // Control takes each list of that id at once; its answer waits until the test lets it go.
    const put = m.manager.passkeyRecordPut.bind(m.manager);
    const answers: (() => void)[] = [];
    const held = vi.spyOn(m.manager, 'passkeyRecordPut').mockImplementation(async (request) => {
      const taken = await put(request);
      const sent = JSON.parse(Buffer.from(request.list, 'base64url').toString('utf8'));
      if (sent.record.credentialId === gone.auth.id) await new Promise<void>((go) => answers.push(go));
      return taken;
    });
    try {
      expect(await register(owner, mara.peerId, gone)).toMatchObject({ t: 'result' });
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      // While control's answer to Mara's list is on its way, she removes the passkey and Noor saves one under its id.
      expect(await owner.request('passkey.remove', { id: gone.auth.id })).toMatchObject({ t: 'result' });
      const t = await linkTouch(noorClient, noor.peerId, again);
      expect(
        await noorClient.request('personalPasskey.link', {
          nonce: t.nonce,
          items: t.items,
          response: t.response,
          record: again.list({ appliances: [m.appliance.peerId] }),
          name: 'Noor’s passkey',
        }),
      ).toMatchObject({ t: 'result', output: { id: gone.auth.id } });
      answers[0]?.();
      // Noor's row isn't noted as taken by that answer, and its own list goes with the next pass.
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      expect(await rowOf(gone.auth.id)).toMatchObject({
        ownerHandle: again.owner.userHandle,
        ownerRecordAcked: null,
      });
      expect(m.manager.passkeyRecordPuts.at(-1)).toMatchObject({
        byPerson: false,
        list: { record: { credentialId: gone.auth.id, userHandle: again.owner.userHandle } },
      });
      answers[1]?.();
      await m.runtime.trust.personalPasskeys.settled();
      expect((await rowOf(gone.auth.id))?.ownerRecordAcked).toBe(1);
    } finally {
      for (const go of answers) go();
      held.mockRestore();
    }
    expect(await noorClient.request('passkey.remove', { id: gone.auth.id })).toMatchObject({ t: 'result' });
  });

  it('wait for their removal on its way, and save no passkey for them after it', async () => {
    const accountId = (await rowOf(noorKey.auth.id))?.accountId as string;
    const t = await linkTouch(noorClient, noor.peerId, noorKey);
    let commit = () => {};
    let held = () => {};
    const holding = new Promise<void>((r) => {
      held = r;
    });
    // A removal half done: it holds the account's passkeys lock and has marked the member removed.
    const removal = m.t.services.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`whombat/passkeys/${accountId}`}))`);
      await tx
        .update(principals)
        .set({ memberRemovedAt: new Date() })
        .where(eq(principals.accountId, accountId));
      held();
      await new Promise<void>((r) => {
        commit = r;
      });
    });
    await holding;
    const linking = noorClient.request('personalPasskey.link', {
      nonce: t.nonce,
      items: t.items,
      response: t.response,
      record: noorKey.list({ appliances: [OTHER_BOX, m.appliance.peerId], revision: 2 }),
      name: 'Noor’s passkey',
    });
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
    expect(codeOf(await linking)).toBe('passkey_invalid');
    await m.t.services.db
      .update(principals)
      .set({ memberRemovedAt: null })
      .where(eq(principals.accountId, accountId));
  });

  it('may link a forged passkey under someone else’s id, only until they are removed', async () => {
    const forged = owned();
    (forged.auth as { credentialId: Uint8Array }).credentialId = squatted.auth.credentialId;
    // Its counter at the very end, so a real touch later would look like a replay against it.
    forged.auth.counter = 0xfffffffe;
    const t = await linkTouch(noorClient, noor.peerId, forged);
    expect(
      await noorClient.request('personalPasskey.link', {
        nonce: t.nonce,
        items: t.items,
        response: t.response,
        record: forged.list({ appliances: [m.appliance.peerId] }),
        name: 'Not theirs',
      }),
    ).toMatchObject({ t: 'result', output: { id: squatted.auth.id } });
    expect((await rowOf(squatted.auth.id))?.counter).toBe(0xffffffff);
  });

  it('go with a removed member: their passkey signs nobody in any more', async () => {
    const [noorRow] = await m.t.services.db
      .select({ accountId: appliancePasskeys.accountId })
      .from(appliancePasskeys)
      .where(eq(appliancePasskeys.id, noorKey.auth.id));
    const people = out<{ members: { principalId: string; name: string }[] }>(
      await app.request('members.list', {}),
    );
    const member = people.members.find((p) => p.name === 'Noor');
    expect(member && noorRow).toBeTruthy();
    expect(await app.request('members.remove', { principalId: member?.principalId })).toMatchObject({
      t: 'result',
    });
    expect((await rowOf(noorKey.auth.id))?.removedAt).not.toBeNull();
    expect(codeOf(await join(noorKey))).toBe('passkey_invalid');
  });

  it('give the passkey a removed member forged back to its owner, whatever counter the forged one had', async () => {
    // The real passkey counts its touches, far below the forged one's counter.
    squatted.auth.counter = 11;
    const t = await linkTouch(owner, mara.peerId, squatted);
    expect(
      await owner.request('personalPasskey.link', {
        nonce: t.nonce,
        items: t.items,
        response: t.response,
        record: squatted.list({ appliances: [m.appliance.peerId] }),
        name: 'Mara’s other passkey',
      }),
    ).toMatchObject({ t: 'result', output: { id: squatted.auth.id } });
    expect(await rowOf(squatted.auth.id)).toMatchObject({
      accountId: mara.accountId,
      ownerHandle: squatted.owner.userHandle,
      removedAt: null,
      counter: 12,
    });
    // And it signs her in from then on.
    expect(await join(squatted)).toMatchObject({ t: 'result', output: { accountId: mara.accountId } });
  });
});

describe('app.whombat.com personal passkey', () => {
  const APP_DOOR: SessionTransport = {
    via: 'direct',
    network: 'door',
    tls: true,
    page: { origin: HOSTED_APP_ORIGIN, secureContext: true },
    host: HOST,
  };
  const appKey = owned();

  it('registers, signs in, and rejects other origins under app.whombat.com', async () => {
    const appDoor = await m.client(mara, { transport: APP_DOOR });
    // Made before there is one for app.whombat.com, which the Whombat's own page couldn't touch first (PK-15).
    const legacyKey = owned();
    expect(await register(owner, mara.peerId, legacyKey)).toMatchObject({ t: 'result' });
    const pushSpy = m.runtime.trust.push ? vi.spyOn(m.runtime.trust.push, 'security') : null;
    try {
      const b = await begin(appDoor);
      expect(b.rpId).toBe(HOSTED_APP_RP_ID);
      const response = appKey.auth.create({
        rpId: HOSTED_APP_RP_ID,
        origin: HOSTED_APP_ORIGIN,
        challenge: personalPasskeyRegisterChallengeBase64url({
          nonce: b.nonce,
          appliance: m.appliance.peerId,
          endpoint: mara.peerId,
        }),
        userId: appKey.owner.userHandle,
      });
      const registered = await appDoor.request('personalPasskey.register', {
        nonce: b.nonce,
        response,
        record: appKey.list({ appliances: [m.appliance.peerId] }),
        name: 'App passkey',
        places: [],
      });
      expect(registered).toMatchObject({
        t: 'result',
        output: { id: appKey.auth.id, rpId: HOSTED_APP_RP_ID },
      });
      expect(pushSpy).toHaveBeenCalledWith(
        [mara.accountId],
        `passkey-registered:${appKey.auth.id}`,
        SECURITY_NOTICES.passkeyRegistered,
      );
      pushSpy?.mockRestore();
      expect(await rowOf(appKey.auth.id)).toMatchObject({ rpId: HOSTED_APP_RP_ID });
      // Joins over the door from app.whombat.com and via native app enroll.passkey.
      expect(await join(appKey, { origin: HOSTED_APP_ORIGIN, transport: APP_DOOR })).toMatchObject({
        t: 'result',
        output: { accountId: mara.accountId },
      });
      expect(await appSignIn(appKey, HOSTED_APP_ORIGIN, HOSTED_APP_RP_ID)).toMatchObject({
        t: 'result',
        output: { accountId: mara.accountId },
      });
      // Refuses assertions from another box, arbitrary origin, or cross-RP-ID origins.
      expect(codeOf(await join(appKey, { origin: OTHER_BOX_ORIGIN, transport: APP_DOOR }))).toBe(
        'passkey_invalid',
      );
      expect(codeOf(await join(appKey, { origin: 'https://evil.example', transport: APP_DOOR }))).toBe(
        'passkey_invalid',
      );
      // An app.whombat.com passkey must NEVER accept https://whombat.app as its origin (native or door).
      expect(codeOf(await join(appKey, { origin: PERSONAL_PASSKEY_IOS_ORIGIN, transport: APP_DOOR }))).toBe(
        'passkey_invalid',
      );
      expect(codeOf(await appSignIn(appKey, PERSONAL_PASSKEY_IOS_ORIGIN, HOSTED_APP_RP_ID))).toBe(
        'passkey_invalid',
      );
      // A legacy whombat.app passkey must NEVER accept https://app.whombat.com as its origin.
      expect(codeOf(await appSignIn(legacyKey, HOSTED_APP_ORIGIN, PERSONAL_PASSKEY_RP_ID))).toBe(
        'passkey_invalid',
      );
      // The hosted unified app (`app.whombat.com`) can enroll with one touch via `enroll.passkey` for an
      // `app.whombat.com` personal passkey, while `whombat.app` passkeys and box-page transports are still refused.
      const browserId = testIdentity();
      const browserClient = await m.client(browserId, { transport: APP_DOOR });
      try {
        const nonce = hex32();
        const browserResp = appKey.auth.get({
          rpId: HOSTED_APP_RP_ID,
          origin: HOSTED_APP_ORIGIN,
          challenge: passkeyEnrollChallengeBase64url({ nonce, endpoint: browserId.peerId }),
          userHandle: appKey.owner.userHandle,
        });
        expect(
          await browserClient.request('enroll.passkey', {
            nonce,
            response: browserResp,
            endpoint: { label: 'Browser', platform: 'web' },
          }),
        ).toMatchObject({ t: 'result', output: { accountId: mara.accountId } });
      } finally {
        browserClient.close();
      }
      // `whombat.app` personal passkeys are still refused on `enroll.passkey` from a browser page.
      const legacyBrowserId = testIdentity();
      const legacyBrowserClient = await m.client(legacyBrowserId, { transport: APP_DOOR });
      try {
        const nonce = hex32();
        const legacyResp = legacyKey.auth.get({
          rpId: PERSONAL_PASSKEY_RP_ID,
          origin: ORIGIN,
          challenge: passkeyEnrollChallengeBase64url({ nonce, endpoint: legacyBrowserId.peerId }),
          userHandle: legacyKey.owner.userHandle,
        });
        const refused = (await legacyBrowserClient.request('enroll.passkey', {
          nonce,
          response: legacyResp,
          endpoint: { label: 'Browser', platform: 'web' },
        })) as Answer;
        expect(codeOf(refused)).toBe('passkey_invalid');
      } finally {
        legacyBrowserClient.close();
      }
      // A non-hosted box page (`DOOR`) cannot call `enroll.passkey` even with an `app.whombat.com` assertion.
      const boxPageId = testIdentity();
      const boxPageClient = await m.client(boxPageId, { transport: DOOR });
      try {
        const nonce = hex32();
        const appResp = appKey.auth.get({
          rpId: HOSTED_APP_RP_ID,
          origin: HOSTED_APP_ORIGIN,
          challenge: passkeyEnrollChallengeBase64url({ nonce, endpoint: boxPageId.peerId }),
          userHandle: appKey.owner.userHandle,
        });
        const refused = (await boxPageClient.request('enroll.passkey', {
          nonce,
          response: appResp,
          endpoint: { label: 'Browser', platform: 'web' },
        })) as Answer;
        expect(codeOf(refused)).toBe('passkey_invalid');
      } finally {
        boxPageClient.close();
      }
    } finally {
      appDoor.close();
    }
  });

  it('registers and signs in under app.whombat.com over relay when requested explicitly', async () => {
    const relayKey = owned();
    const relayClient = await m.client(mara);
    try {
      await touchFirst(relayClient, { keys: [appKey.auth], origin: HOSTED_APP_ORIGIN });
      const b = out<{ nonce: string; rpId: string; host: string; user: { name: string } }>(
        await relayClient.request('personalPasskey.begin', { rpId: HOSTED_APP_RP_ID }),
      );
      expect(b.rpId).toBe(HOSTED_APP_RP_ID);
      expect(b.user.name).toContain(' · Whombats');
      const response = relayKey.auth.create({
        rpId: HOSTED_APP_RP_ID,
        origin: HOSTED_APP_ORIGIN,
        challenge: personalPasskeyRegisterChallengeBase64url({
          nonce: b.nonce,
          appliance: m.appliance.peerId,
          endpoint: mara.peerId,
        }),
        userId: relayKey.owner.userHandle,
      });
      const registered = await relayClient.request('personalPasskey.register', {
        nonce: b.nonce,
        response,
        record: relayKey.list({ appliances: [m.appliance.peerId] }),
        name: 'Relay app passkey',
        places: [],
      });
      expect(registered).toMatchObject({
        t: 'result',
        output: { id: relayKey.auth.id, rpId: HOSTED_APP_RP_ID },
      });
      expect(await join(relayKey, { origin: HOSTED_APP_ORIGIN, transport: APP_DOOR })).toMatchObject({
        t: 'result',
        output: { accountId: mara.accountId },
      });
    } finally {
      relayClient.close();
    }
  });

  it('refuses remote-help dialog downgrade on app.whombat.com when only an earlier whombat.app passkey exists', async () => {
    const choice = { level: 'look' as const, duration: 'hour' as const };
    await m.t.services.db.delete(appliancePasskeys);
    const prevRemoteHelp = m.runtime.dispatcher.remoteHelp;
    m.manager.setLink('on');
    const support = new FakeSupport(() => m.t.services.clock().getTime(), { visitAfterMs: null });
    const remoteHelp = new RemoteHelpService(m.t.services, support, {
      ...remoteHelpPasskeys(m.runtime.trust),
      waitS: 0,
    });
    m.runtime.dispatcher.remoteHelp = remoteHelp;
    const appDoor = await m.client(mara, { transport: APP_DOOR });
    try {
      // Register ONLY an earlier `whombat.app` personal passkey.
      const legacy = owned();
      expect(await register(owner, mara.peerId, legacy)).toMatchObject({ t: 'result' });

      // On app.whombat.com without an app.whombat.com passkey, remoteHelp MUST NOT downgrade to dialog-only.
      expect(codeOf(await appDoor.request('remoteHelp.confirmBegin', choice))).toBe('passkey_required');
      expect(codeOf(await appDoor.request('remoteHelp.start', choice))).toBe('passkey_required');

      // Over a non-browser relay session (phone app), a whombat.app personal passkey does not lock out dialog step-up.
      const relayClient = await m.client(mara);
      try {
        expect(out(await relayClient.request('remoteHelp.confirmBegin', choice))).toEqual({
          nonce: null,
          options: null,
        });
      } finally {
        relayClient.close();
      }

      // Once an app.whombat.com passkey is registered, confirmBegin returns app.whombat.com options and start verifies it.
      const appKey = owned();
      const b = out<{ nonce: string; rpId: string }>(await appDoor.request('personalPasskey.begin', {}));
      expect(b.rpId).toBe(HOSTED_APP_RP_ID);
      const regResp = appKey.auth.create({
        rpId: HOSTED_APP_RP_ID,
        origin: HOSTED_APP_ORIGIN,
        challenge: personalPasskeyRegisterChallengeBase64url({
          nonce: b.nonce,
          appliance: m.appliance.peerId,
          endpoint: mara.peerId,
        }),
        userId: appKey.owner.userHandle,
      });
      expect(
        await appDoor.request('personalPasskey.register', {
          nonce: b.nonce,
          response: regResp,
          record: appKey.list({ appliances: [m.appliance.peerId] }),
          name: 'App step-up key',
          places: [],
        }),
      ).toMatchObject({ t: 'result' });

      const begun = out<{ nonce: string; options: { rpId: string; challenge: string } }>(
        await appDoor.request('remoteHelp.confirmBegin', choice),
      );
      expect(begun.options.rpId).toBe(HOSTED_APP_RP_ID);
      const signed = appKey.auth.get({
        rpId: HOSTED_APP_RP_ID,
        origin: HOSTED_APP_ORIGIN,
        challenge: begun.options.challenge,
        userHandle: appKey.owner.userHandle,
      });
      expect(await appDoor.request('remoteHelp.start', { ...choice, passkey: signed })).toMatchObject({
        t: 'result',
        output: { grant: { level: 'look' } },
      });
      await appDoor.request('remoteHelp.stop', {});

      // Symmetric no-downgrade: removing the whombat.app passkey leaves only the app.whombat.com passkey; on the box's
      // own page, remoteHelp MUST NOT downgrade to dialog-only either.
      await m.t.services.db.delete(appliancePasskeys).where(eq(appliancePasskeys.id, legacy.auth.id));
      expect(codeOf(await owner.request('remoteHelp.confirmBegin', choice))).toBe('passkey_required');
      expect(codeOf(await owner.request('remoteHelp.start', choice))).toBe('passkey_required');
    } finally {
      appDoor.close();
      m.runtime.dispatcher.remoteHelp = prevRemoteHelp;
      m.manager.setLink('off');
    }
  });

  it('adopts a caller-owned shared app.whombat.com passkey (rpId null) in place on link', async () => {
    const shared = owned();
    const now = new Date();
    // Simulate a pre-existing shared `app.whombat.com` passkey (`rpId = null`, same ownerHandle & public key).
    await m.t.services.db.insert(appliancePasskeys).values({
      id: shared.auth.id,
      accountId: mara.accountId,
      name: 'Older shared key',
      ownerHandle: shared.owner.userHandle,
      publicKey: Buffer.from(shared.auth.publicKey, 'base64url'),
      counter: 1,
      transports: [],
      backupEligible: true,
      backedUp: true,
      createdAt: now,
      rpId: null,
      userHandle: null,
      ownerRecord: null,
      ownerRecordAcked: null,
    });
    const appDoor = await m.client(mara, { transport: APP_DOOR });
    try {
      const b = await begin(appDoor);
      expect(b.rpId).toBe(HOSTED_APP_RP_ID);
      const items: PersonalPasskeyLinkItem[] = [{ appliance: m.appliance.peerId, nonce: b.nonce }];
      shared.auth.counter = 2;
      const response = shared.auth.get({
        rpId: HOSTED_APP_RP_ID,
        origin: HOSTED_APP_ORIGIN,
        challenge: personalPasskeyLinkChallengeBase64url({ items, endpoint: mara.peerId }),
        userHandle: shared.owner.userHandle,
      });
      const linked = await appDoor.request('personalPasskey.link', {
        nonce: b.nonce,
        items,
        response,
        record: shared.list({ appliances: [m.appliance.peerId], revision: 1 }),
        name: 'Unified key',
        places: [],
      });
      expect(linked).toMatchObject({
        t: 'result',
        output: { id: shared.auth.id, rpId: HOSTED_APP_RP_ID },
      });
      const row = await rowOf(shared.auth.id);
      expect(row?.rpId).toBe(HOSTED_APP_RP_ID);
      expect(row?.userHandle).toBe(shared.owner.userHandle);
      expect(row?.ownerRecord?.record.credentialId).toBe(shared.auth.id);
      expect(row?.removedAt).toBeNull();
    } finally {
      appDoor.close();
    }
  });

  it('retires older owner passkeys only after app.whombat.com passkey is live and backups are verified', async () => {
    await m.t.services.db.delete(backupPasskeyKeys);
    await m.t.services.db.delete(backupKeyState);
    await m.t.services.db.delete(appliancePasskeys);
    const appDoor = await m.client(mara, { transport: APP_DOOR });
    const legacy = owned();
    const unified = owned();
    const now = new Date();
    try {
      // Seed an older whombat.app passkey and an older box-scoped passkey.
      expect(await register(owner, mara.peerId, legacy)).toMatchObject({ t: 'result' });
      const boxScopedId = `box_key_${hex32().slice(0, 12)}`;
      await m.t.services.db.insert(appliancePasskeys).values({
        id: boxScopedId,
        accountId: mara.accountId,
        name: 'Box scoped key',
        publicKey: Buffer.from(owned().auth.publicKey, 'base64url'),
        counter: 0,
        transports: [],
        backupEligible: true,
        backedUp: true,
        createdAt: now,
        rpId: HOST,
      });

      // Refuses when keepCredentialId is not an app.whombat.com passkey.
      expect(
        codeOf(await appDoor.request('personalPasskey.retireLegacy', { keepCredentialId: legacy.auth.id })),
      ).toBe('passkey_invalid');

      // Register the unified app.whombat.com passkey.
      const b = await begin(appDoor);
      const regResp = unified.auth.create({
        rpId: HOSTED_APP_RP_ID,
        origin: HOSTED_APP_ORIGIN,
        challenge: personalPasskeyRegisterChallengeBase64url({
          nonce: b.nonce,
          appliance: m.appliance.peerId,
          endpoint: mara.peerId,
        }),
        userId: unified.owner.userHandle,
      });
      expect(
        await appDoor.request('personalPasskey.register', {
          nonce: b.nonce,
          response: regResp,
          record: unified.list({ appliances: [m.appliance.peerId] }),
          name: 'Unified passkey',
          places: [],
        }),
      ).toMatchObject({ t: 'result' });

      // Add a second app.whombat.com passkey (e.g. from the owner's phone): retireLegacy MUST leave it intact.
      const phoneUnified = owned();
      await touchFirst(appDoor, { keys: [unified.auth], origin: HOSTED_APP_ORIGIN });
      const b2 = await begin(appDoor);
      const regPhone = phoneUnified.auth.create({
        rpId: HOSTED_APP_RP_ID,
        origin: HOSTED_APP_ORIGIN,
        challenge: personalPasskeyRegisterChallengeBase64url({
          nonce: b2.nonce,
          appliance: m.appliance.peerId,
          endpoint: mara.peerId,
        }),
        userId: phoneUnified.owner.userHandle,
      });
      expect(
        await appDoor.request('personalPasskey.register', {
          nonce: b2.nonce,
          response: regPhone,
          record: phoneUnified.list({ appliances: [m.appliance.peerId] }),
          name: 'iPhone passkey',
          places: [],
        }),
      ).toMatchObject({ t: 'result' });

      // Null-rpId rows represent hosted-app (`app.whombat.com`) passkeys (shared `wo1:` or older phone per-box keys)
      // and MUST also survive `retireLegacy` so other devices are never locked out.
      const nullShared = owned();
      const nullPhoneId = `cred_null_phone_${hex32().slice(0, 8)}`;
      await m.t.services.db.insert(appliancePasskeys).values([
        {
          id: nullShared.auth.id,
          accountId: mara.accountId,
          name: 'Android shared key',
          ownerHandle: nullShared.owner.userHandle,
          publicKey: Buffer.from(nullShared.auth.publicKey, 'base64url'),
          counter: 0,
          transports: [],
          backupEligible: true,
          backedUp: true,
          createdAt: now,
          rpId: null,
          userHandle: nullShared.owner.userHandle,
        },
        {
          id: nullPhoneId,
          accountId: mara.accountId,
          name: 'Older phone app key',
          ownerHandle: null,
          publicKey: Buffer.from(nullShared.auth.publicKey, 'base64url'),
          counter: 0,
          transports: [],
          backupEligible: true,
          backedUp: true,
          createdAt: now,
          rpId: null,
          userHandle: null,
        },
      ]);

      // Realistic distinct digests: `detailsDigest` is secretsDigest(material), `lockedDigest` is lockDigest(material).
      const detailsDigest = hex32();
      const lockedDigest = hex32();
      expect(detailsDigest).not.toBe(lockedDigest);
      await m.t.services.db.insert(backupKeyState).values({
        appliance: m.appliance.peerId,
        detailsDigest,
        updatedAt: now,
      });
      await m.t.services.db.insert(backupPasskeyKeys).values({
        appliance: m.appliance.peerId,
        credentialId: legacy.auth.id,
        accountId: mara.accountId,
        salt: KIT_PRF_SALT_V2_B64,
        keySealed: 'sealed-legacy',
        envelope: 'wbkit1.legacy',
        generation: 2,
        lockedDigest,
        lockedAt: now,
        storedAt: now,
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
      });
      expect(
        codeOf(await appDoor.request('personalPasskey.retireLegacy', { keepCredentialId: unified.auth.id })),
      ).toBe('backup_not_verified');

      // Also refuse if keepKey has an envelope but storedAt or verifiedAt is still null, or generation lags.
      await m.t.services.db.insert(backupPasskeyKeys).values({
        appliance: m.appliance.peerId,
        credentialId: unified.auth.id,
        accountId: mara.accountId,
        salt: KIT_PRF_SALT_V2_B64,
        keySealed: 'sealed-unified',
        envelope: 'wbkit1.unified',
        generation: 2,
        lockedDigest,
        lockedAt: now,
        storedAt: null,
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
      });
      expect(
        codeOf(await appDoor.request('personalPasskey.retireLegacy', { keepCredentialId: unified.auth.id })),
      ).toBe('backup_not_verified');

      await m.t.services.db
        .update(backupPasskeyKeys)
        .set({ storedAt: now, verifiedAt: null })
        .where(eq(backupPasskeyKeys.credentialId, unified.auth.id));
      expect(
        codeOf(await appDoor.request('personalPasskey.retireLegacy', { keepCredentialId: unified.auth.id })),
      ).toBe('backup_not_verified');

      // Once stored and verified on the current lockedDigest/generation (distinct from detailsDigest!), retireLegacy
      // removes only legacy (non-app.whombat.com) passkeys and preserves other app.whombat.com keys.
      await m.t.services.db
        .update(backupPasskeyKeys)
        .set({ verifiedAt: now })
        .where(eq(backupPasskeyKeys.credentialId, unified.auth.id));
      const retired = await appDoor.request('personalPasskey.retireLegacy', {
        keepCredentialId: unified.auth.id,
      });
      expect(retired).toMatchObject({ t: 'result' });
      const removedIds = out<{ removed: { id: string }[] }>(retired)
        .removed.map((r) => r.id)
        .sort();
      expect(removedIds).toEqual([boxScopedId, legacy.auth.id].sort());
      expect((await rowOf(legacy.auth.id))?.removedAt).not.toBeNull();
      expect((await rowOf(boxScopedId))?.removedAt).not.toBeNull();
      expect((await rowOf(unified.auth.id))?.removedAt).toBeNull();
      expect((await rowOf(phoneUnified.auth.id))?.removedAt).toBeNull();
      expect((await rowOf(nullShared.auth.id))?.removedAt).toBeNull();
      expect((await rowOf(nullPhoneId))?.removedAt).toBeNull();
      const remainingBackupKeys = await m.t.services.db
        .select({ credentialId: backupPasskeyKeys.credentialId })
        .from(backupPasskeyKeys);
      expect(remainingBackupKeys.map((k) => k.credentialId)).toEqual([unified.auth.id]);

      // Idempotent second call removes nothing.
      expect(
        out<{ removed: unknown[] }>(
          await appDoor.request('personalPasskey.retireLegacy', { keepCredentialId: unified.auth.id }),
        ).removed,
      ).toEqual([]);
    } finally {
      appDoor.close();
      await m.t.services.db.delete(backupPasskeyKeys);
      await m.t.services.db.delete(backupKeyState);
    }
  });

  it('retires older passkeys when no remote backups exist even if pre-armed backup rows are present', async () => {
    await m.t.services.db.delete(backupPasskeyKeys);
    await m.t.services.db.delete(backupKeyState);
    await m.t.services.db.delete(appliancePasskeys);
    const appDoor = await m.client(mara, { transport: APP_DOOR });
    const legacy = owned();
    const unified = owned();
    const now = new Date();
    try {
      expect(await register(owner, mara.peerId, legacy)).toMatchObject({ t: 'result' });
      const b = await begin(appDoor);
      const regResp = unified.auth.create({
        rpId: HOSTED_APP_RP_ID,
        origin: HOSTED_APP_ORIGIN,
        challenge: personalPasskeyRegisterChallengeBase64url({
          nonce: b.nonce,
          appliance: m.appliance.peerId,
          endpoint: mara.peerId,
        }),
        userId: unified.owner.userHandle,
      });
      expect(
        await appDoor.request('personalPasskey.register', {
          nonce: b.nonce,
          response: regResp,
          record: unified.list({ appliances: [m.appliance.peerId] }),
          name: 'Unified passkey',
          places: [],
        }),
      ).toMatchObject({ t: 'result' });

      // Simulate pre-armed backup_passkey_keys rows (envelope=null, storedAt=null) on a box with no remote backups.
      await m.t.services.db.insert(backupPasskeyKeys).values([
        {
          appliance: m.appliance.peerId,
          credentialId: legacy.auth.id,
          accountId: mara.accountId,
          salt: KIT_PRF_SALT_V2_B64,
          keySealed: 'sealed-legacy-unbacked',
          envelope: null,
          generation: null,
          lockedDigest: null,
          lockedAt: null,
          storedAt: null,
          verifiedAt: null,
          createdAt: now,
          updatedAt: now,
        },
        {
          appliance: m.appliance.peerId,
          credentialId: unified.auth.id,
          accountId: mara.accountId,
          salt: KIT_PRF_SALT_V2_B64,
          keySealed: 'sealed-unified-unbacked',
          envelope: null,
          generation: null,
          lockedDigest: null,
          lockedAt: null,
          storedAt: null,
          verifiedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      ]);

      const retired = await appDoor.request('personalPasskey.retireLegacy', {
        keepCredentialId: unified.auth.id,
      });
      expect(retired).toMatchObject({ t: 'result' });
      expect(out<{ removed: { id: string }[] }>(retired).removed.map((r) => r.id)).toEqual([legacy.auth.id]);
      expect((await rowOf(legacy.auth.id))?.removedAt).not.toBeNull();
      expect((await rowOf(unified.auth.id))?.removedAt).toBeNull();
    } finally {
      appDoor.close();
      await m.t.services.db.delete(backupPasskeyKeys);
      await m.t.services.db.delete(backupKeyState);
    }
  });

  it('logs one structured PII-free line for every refused passkey ceremony', async () => {
    await m.t.services.db.delete(appliancePasskeys);
    const legacy = owned();
    const unknownHosted = owned();
    expect(await register(owner, mara.peerId, legacy)).toMatchObject({ t: 'result' });
    const infoSpy = vi.spyOn(m.t.services.log, 'info');
    const capturedAll: unknown[] = [];
    const refusalLogs = () => {
      const batch = infoSpy.mock.calls
        .filter((args) => args[1] === 'passkey ceremony refused')
        .map((args) => args[0]);
      capturedAll.push(...batch);
      return batch;
    };

    const doorJoiner = await m.client(testIdentity(), { transport: DOOR });
    const appJoiner = await m.client(testIdentity(), { transport: APP_DOOR });
    const appOwner = await m.client(mara, { transport: APP_DOOR });
    try {
      // 1. boxPasskey.enroll with an unknown app.whombat.com passkey from the box's own address page:
      // still identifies site='own_address', passkeyKind='personal_hosted', route='door', reason='unknown_credential'.
      infoSpy.mockClear();
      const begun = out<{ nonce: string }>(await doorJoiner.request('boxPasskey.enroll.begin', {}));
      const unknownAssertion = unknownHosted.auth.get({
        rpId: HOSTED_APP_RP_ID,
        origin: HOSTED_APP_ORIGIN,
        challenge: passkeyEnrollChallengeBase64url({
          nonce: begun.nonce,
          endpoint: doorJoiner.identity.peerId,
        }),
        userHandle: unknownHosted.owner.userHandle,
      });
      expect(
        codeOf(
          await doorJoiner.request('boxPasskey.enroll', {
            nonce: begun.nonce,
            response: unknownAssertion,
            endpoint: { label: 'Browser', platform: 'web' },
          }),
        ),
      ).toBe('passkey_invalid');
      expect(refusalLogs()).toEqual([
        {
          op: 'boxPasskey.enroll',
          site: 'own_address',
          passkeyKind: 'personal_hosted',
          route: 'door',
          reason: 'unknown_credential',
        },
      ]);

      // 2. enroll.passkey hosted-page rule: whombat.app personal passkey sent over a direct browser page
      // logs ONE structured line (never a duplicate dispatcher line) with reason='browser_page_must_use_box_passkey'.
      infoSpy.mockClear();
      const nonce = hex32();
      const legacyOnAppPage = legacy.auth.get({
        rpId: PERSONAL_PASSKEY_RP_ID,
        origin: HOSTED_APP_ORIGIN,
        challenge: passkeyEnrollChallengeBase64url({ nonce, endpoint: appJoiner.identity.peerId }),
        userHandle: legacy.owner.userHandle,
      });
      expect(
        codeOf(
          await appJoiner.request('enroll.passkey', {
            nonce,
            response: legacyOnAppPage,
            endpoint: { label: 'Browser', platform: 'web' },
          }),
        ),
      ).toBe('passkey_invalid');
      expect(refusalLogs()).toEqual([
        {
          op: 'enroll.passkey',
          site: 'hosted',
          passkeyKind: 'personal_legacy',
          route: 'door',
          reason: 'browser_page_must_use_box_passkey',
        },
      ]);

      // 3. personalPasskey.register with wrong origin logs origin_mismatch and zero raw origin/host.
      infoSpy.mockClear();
      const b = await begin(owner);
      const wrongOriginKey = owned();
      const badReg = wrongOriginKey.auth.create({
        rpId: PERSONAL_PASSKEY_RP_ID,
        origin: OTHER_BOX_ORIGIN,
        challenge: personalPasskeyRegisterChallengeBase64url({
          nonce: b.nonce,
          appliance: m.appliance.peerId,
          endpoint: mara.peerId,
        }),
        userId: wrongOriginKey.owner.userHandle,
      });
      expect(
        codeOf(
          await owner.request('personalPasskey.register', {
            nonce: b.nonce,
            response: badReg,
            record: wrongOriginKey.list({ appliances: [m.appliance.peerId] }),
            name: 'Wrong origin',
            places: [],
          }),
        ),
      ).toBe('passkey_invalid');
      expect(refusalLogs()).toEqual([
        {
          op: 'personalPasskey.register',
          site: 'own_address',
          passkeyKind: 'personal_legacy',
          route: 'door',
          reason: 'origin_mismatch',
        },
      ]);

      // 4. remoteHelp step-up refusal on app.whombat.com when only a whombat.app passkey is registered.
      const prevRemoteHelp = m.runtime.dispatcher.remoteHelp;
      m.manager.setLink('on');
      const support = new FakeSupport(() => m.t.services.clock().getTime(), { visitAfterMs: null });
      m.runtime.dispatcher.remoteHelp = new RemoteHelpService(m.t.services, support, {
        ...remoteHelpPasskeys(m.runtime.trust),
        waitS: 0,
      });
      try {
        infoSpy.mockClear();
        const choice = { level: 'look' as const, duration: 'hour' as const };
        expect(codeOf(await appOwner.request('remoteHelp.confirmBegin', choice))).toBe('passkey_required');
        expect(refusalLogs()).toEqual([
          {
            op: 'remoteHelp.confirmBegin',
            site: 'hosted',
            passkeyKind: 'unknown',
            route: 'door',
            reason: 'passkey_on_other_site',
          },
        ]);

        // Remote-help start with a bad assertion logs ONE structured line from confirm (not two).
        infoSpy.mockClear();
        const rhBegin = out<{ nonce: string; options: { challenge: string } }>(
          await owner.request('remoteHelp.confirmBegin', choice),
        );
        const wrongKeyAssertion = unknownHosted.auth.get({
          rpId: PERSONAL_PASSKEY_RP_ID,
          origin: ORIGIN,
          challenge: rhBegin.options.challenge,
          userHandle: unknownHosted.owner.userHandle,
        });
        expect(
          codeOf(await owner.request('remoteHelp.start', { ...choice, passkey: wrongKeyAssertion })),
        ).toBe('passkey_failed');
        expect(refusalLogs()).toEqual([
          {
            op: 'remoteHelp.start',
            site: 'own_address',
            passkeyKind: 'personal_legacy',
            route: 'door',
            reason: 'unknown_credential',
          },
        ]);
      } finally {
        m.runtime.dispatcher.remoteHelp = prevRemoteHelp;
      }

      // Privacy invariant: none of the captured refusal log lines contain hosts, labels, origins, or IDs.
      expect(capturedAll.length).toBe(5);
      const allLogged = JSON.stringify(capturedAll);
      expect(allLogged).not.toContain(LABEL);
      expect(allLogged).not.toContain(HOST);
      expect(allLogged).not.toContain(OTHER_BOX_ORIGIN);
      expect(allLogged).not.toContain('https://');
      expect(allLogged).not.toContain(mara.accountId);
      expect(allLogged).not.toContain(mara.peerId);
      expect(allLogged).not.toContain(legacy.auth.id);
      expect(allLogged).not.toContain(unknownHosted.auth.id);
    } finally {
      infoSpy.mockRestore();
      doorJoiner.close();
      appJoiner.close();
      appOwner.close();
    }
  });
});

describe('a member moving to app.whombat.com', () => {
  /** app.whombat.com reaching the box by its PeerId through the relay (the open route): no host, the relay's origin. */
  const OPEN_APP: SessionTransport = {
    via: 'direct',
    network: 'door',
    tls: false,
    page: { origin: HOSTED_APP_ORIGIN, secureContext: true },
    door: 'open',
  };

  it('hands a browser over from the old address and makes their own passkey there, nothing of the owner’s', async () => {
    const invite = out<{ secret: string }>(
      await owner.request('members.invite', { name: 'Sam', access: 'ask' }),
    );
    const sam = testIdentity();
    const joining = await m.client(sam, { transport: DOOR });
    const joined = out<{ accountId: string }>(
      await joining.request('enroll.invite.accept', {
        secret: invite.secret,
        name: 'Sam',
        endpoint: { label: 'Sam’s laptop', platform: 'web' },
      }),
    );
    joining.close();
    const oldPage = await m.client(sam, { transport: DOOR });
    const older = owned();
    const newer = owned();
    const browser = testIdentity();
    try {
      // What the member has today: a passkey made at the old address, which app.whombat.com can't use.
      expect(await register(oldPage, sam.peerId, older)).toMatchObject({
        t: 'result',
        output: { rpId: PERSONAL_PASSKEY_RP_ID },
      });
      expect(codeOf(await appSignIn(older, HOSTED_APP_ORIGIN, PERSONAL_PASSKEY_RP_ID))).toBe(
        'passkey_invalid',
      );

      // Signed in at the old address, they make a one-time device link; app.whombat.com takes it for this browser.
      const link = out<{ secret: string }>(await oldPage.request('enroll.link.create', {}));
      const handedOver = await m.client(browser, { transport: OPEN_APP });
      expect(
        await handedOver.request('enroll.link.accept', {
          secret: link.secret,
          endpoint: { label: 'Browser', platform: 'web' },
        }),
      ).toMatchObject({ t: 'result', output: { accountId: joined.accountId } });
      handedOver.close();

      // There, their own passkey under app.whombat.com.
      const app = await m.client(browser, { transport: OPEN_APP });
      try {
        const b = await begin(app);
        expect(b.rpId).toBe(HOSTED_APP_RP_ID);
        expect(b.user.name).toContain('Sam');
        const response = newer.auth.create({
          rpId: HOSTED_APP_RP_ID,
          origin: HOSTED_APP_ORIGIN,
          challenge: personalPasskeyRegisterChallengeBase64url({
            nonce: b.nonce,
            appliance: m.appliance.peerId,
            endpoint: browser.peerId,
          }),
          userId: newer.owner.userHandle,
        });
        expect(
          await app.request('personalPasskey.register', {
            nonce: b.nonce,
            response,
            record: newer.list({ appliances: [m.appliance.peerId] }),
            name: 'Browser',
            places: [],
          }),
        ).toMatchObject({ t: 'result', output: { id: newer.auth.id, rpId: HOSTED_APP_RP_ID } });
        expect(await rowOf(newer.auth.id)).toMatchObject({
          accountId: joined.accountId,
          rpId: HOSTED_APP_RP_ID,
        });
        // Only their own: the owner's switch, backups and older passkeys stay out of a member's reach.
        expect(
          await app.request('personalPasskey.retireLegacy', { keepCredentialId: newer.auth.id }),
        ).toMatchObject({ t: 'error', code: 'unknown_op' });
        expect((await rowOf(older.auth.id))?.removedAt).toBeNull();
        const listed = out<{ passkeys: { id: string }[] }>(await app.request('passkeys.list', {}));
        expect(listed.passkeys.map((p) => p.id).sort()).toEqual([older.auth.id, newer.auth.id].sort());
      } finally {
        app.close();
      }

      // The new passkey lets another browser in at app.whombat.com as the member, by the open route.
      const fresh = testIdentity();
      const signIn = await m.client(fresh, { transport: OPEN_APP });
      try {
        const nonce = hex32();
        expect(
          await signIn.request('enroll.passkey', {
            nonce,
            response: newer.auth.get({
              rpId: HOSTED_APP_RP_ID,
              origin: HOSTED_APP_ORIGIN,
              challenge: passkeyEnrollChallengeBase64url({ nonce, endpoint: fresh.peerId }),
              userHandle: newer.owner.userHandle,
            }),
            endpoint: { label: 'Other browser', platform: 'web' },
          }),
        ).toMatchObject({ t: 'result', output: { accountId: joined.accountId } });
      } finally {
        signIn.close();
      }
    } finally {
      oldPage.close();
    }
  });
});
