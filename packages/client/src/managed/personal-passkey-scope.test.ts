/**
 * Your passkey in two apps: each opens only its own product's boxes, the whole signed list is kept and edits keep every
 * box, so the Whombat app and the Home app can both use one passkey.
 */
import { toBase64url } from '@whombat/core/backup';
import { base64urlEncode } from '@whombat/protocol';
import {
  newPasskeyOwner,
  type OwnerPasskeyRecord,
  PERSONAL_PASSKEY_RP_ID,
  type PersonalPasskeyList,
  passkeyEnrollChallengeBase64url,
  sealPasskeyOwner,
  signOwnerPasskey,
  verifyOwnerPasskey,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { HomeAppSession } from '../homeBox/v2/session';
import { fakePeerId } from '../session/fake';
import type { ApplianceSession } from '../session/types';
import { readAppProduct } from './app-product';
import { canonicalAssertion, type PasskeyPlatform } from './passkeys';
import { type PersonalSignInScope, personalBoxAction, personalBoxKind } from './personal-passkey-scope';
import {
  createPersonalPasskeyListStore,
  enrollPersonalPasskeyList,
  linkPersonalPasskey,
  type PersonalHomeSignIn,
  signInWithPersonalPasskey,
} from './personal-passkeys';

/** Whombats. */
const OFFICE = fakePeerId('office');
const STUDIO = fakePeerId('studio');
const CABIN = fakePeerId('cabin');
/** Home boxes. */
const LINDEN = fakePeerId('linden');
const ORCHARD = fakePeerId('orchard');
/** A box nobody named: a Home box that came before control said so. */
const ATTIC = fakePeerId('attic');
const ME = fakePeerId('this-phone');
const HOME_KEY = fakePeerId('this-phone-home');

const CRED = 'Y3JlZGVudGlhbC1zY29wZQ';
const PRF = new Uint8Array(32).fill(5);
const NONCE = 'e'.repeat(64);
const hostOf = (peer: string) =>
  ({
    [OFFICE]: 'office.whombat.app',
    [STUDIO]: 'studio.whombat.app',
    [CABIN]: 'cabin.whombat.app',
    [LINDEN]: 'linden.whombat.app',
    [ORCHARD]: 'orchard.whombat.app',
    [ATTIC]: 'attic.whombat.app',
  })[peer] ?? null;
const placesOf = (peers: string[]) =>
  peers.map((appliance) => ({ appliance, host: hostOf(appliance) as string }));

/* The passkey and its list ---------------------------------------------------------------------------------------- */

type Owner = ReturnType<typeof newPasskeyOwner>;

function signed(
  owner: Owner,
  appliances: string[],
  revision: number,
  credentialId = CRED,
): OwnerPasskeyRecord {
  return signOwnerPasskey(
    {
      kind: 'whombat.owner-passkey/1',
      credentialId,
      userHandle: owner.userHandle,
      publicKey: base64urlEncode(new Uint8Array(65).fill(4)),
      revision,
      appliances,
      sealedSeed: sealPasskeyOwner(owner.seed, PRF, credentialId),
    },
    owner.seed,
  );
}

/** The passkey's touch: its owner handle, the PRF output it was sealed with. */
function passkey(owner: Owner) {
  const gets: Record<string, unknown>[] = [];
  const raw = () => ({
    id: CRED,
    rawId: CRED,
    type: 'public-key' as const,
    response: {
      clientDataJSON: 'e30',
      authenticatorData: 'AAAA',
      signature: 'AAAA',
      userHandle: owner.userHandle,
    },
    clientExtensionResults: { prf: { results: { first: toBase64url(PRF) } } },
  });
  const platform: PasskeyPlatform = {
    isAvailable: async () => true,
    supportsConditional: async () => false,
    create: async () => {
      throw new Error('not here');
    },
    get: async (options) => {
      gets.push(options as unknown as Record<string, unknown>);
      return raw();
    },
  };
  return { platform, gets, response: canonicalAssertion(raw()) };
}

/* The boxes ----------------------------------------------------------------------------------------------------- */

const ok = (body: unknown) => ({ status: 200, body });
const enrolledAt = {
  accountId: 'acc_mara',
  name: 'Mara',
  principals: [],
  endpoint: {
    endpointId: 'end_1',
    peerId: ME,
    label: 'Pixel 9',
    platform: 'android',
    accountId: 'acc_mara',
    createdAt: '2026-12-18T10:00:00Z',
    lastSeenAt: '2026-12-18T10:00:00Z',
    current: true,
    revokedAt: null,
    revocation: 'none',
  },
  authzGeneration: 1,
};
const summary = {
  id: CRED,
  name: 'Pixel 9',
  accountId: 'acc_mara',
  personName: 'Mara',
  createdAt: '2026-12-18T10:00:00Z',
  lastUsedAt: null,
  synced: true,
  current: false,
  rpId: PERSONAL_PASSKEY_RP_ID,
};

type Answer = (input: Record<string, unknown>) => { status: number; body: unknown };

/** A Whombat's session: what it was asked, answering from `answers`. */
function whombatSession(peer: string, answers: Record<string, Answer> = {}) {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const all: Record<string, Answer> = {
    'enroll.passkey': () => ok(enrolledAt),
    'personalPasskey.begin': () =>
      ok({
        nonce: 'c'.repeat(64),
        rpId: PERSONAL_PASSKEY_RP_ID,
        appliance: peer,
        host: hostOf(peer),
        user: { name: 'mara@example.com' },
        excludeCredentialIds: [],
        timeoutMs: 120_000,
      }),
    'personalPasskey.record': () => ok({ record: null, places: [] }),
    'personalPasskey.link': () => ok(summary),
    ...answers,
  };
  const session = {
    state: () => ({ status: 'open', info: { appliance: { id: peer }, protocol: { major: 2, minor: 99 } } }),
    invoke: async (op: string, input: unknown) => {
      calls.push({ op, input: input as Record<string, unknown> });
      const answer = all[op];
      return answer
        ? answer(input as Record<string, unknown>)
        : { status: 404, body: { error: { code: 'unknown_op' } } };
    },
    close: () => {},
  } as unknown as ApplianceSession;
  return { session, of: (op: string) => calls.filter((c) => c.op === op).map((c) => c.input) };
}

/**
 * A world of boxes for a sign-in: Whombats answer an enrolment, Home boxes a Home session's hello, and each refuses the
 * other's (a Whombat can't open a Home session, a Home box can't take a Whombat enrolment).
 */
function boxes(input: { whombats: string[]; homes: string[]; refuses?: string[] }) {
  const asked = { whombat: [] as string[], home: [] as { box: string; nonce: string }[] };
  const openEnroll = async ({ appliance }: { appliance: string; host: string | null }) => {
    asked.whombat.push(appliance);
    if (!input.whombats.includes(appliance)) throw new Error('no Whombat answers there');
    return whombatSession(
      appliance,
      input.refuses?.includes(appliance)
        ? {
            'enroll.passkey': () => ({
              status: 403,
              body: { error: { code: 'forbidden', details: { code: 'passkey_not_allowed' } } },
            }),
          }
        : {},
    ).session;
  };
  const home = (known: string[] = []): PersonalHomeSignIn => ({
    known,
    open: async (target) => {
      asked.home.push({ box: target.box, nonce: target.nonce });
      return input.homes.includes(target.box)
        ? { kind: 'open', name: 'Linden Lane' }
        : { kind: 'failed', reason: 'failed' };
    },
  });
  return { asked, openEnroll, home };
}

async function signIn(input: {
  appliances: string[];
  homeBoxes?: string[];
  scope?: PersonalSignInScope;
  knownHome?: string[];
  whombats?: string[];
  world: ReturnType<typeof boxes>;
}) {
  const owner = newPasskeyOwner();
  const record = signed(owner, input.appliances, 4);
  const { response } = passkey(owner);
  const list: PersonalPasskeyList = {
    record,
    places: placesOf(input.appliances),
    ...(input.homeBoxes && { homeBoxes: input.homeBoxes }),
  };
  const done = await enrollPersonalPasskeyList({
    list,
    nonce: NONCE,
    response,
    prf: null,
    endpoint: { label: 'Pixel 9', platform: 'android' },
    openEnroll: input.world.openEnroll,
    home: input.world.home(input.knownHome),
    ...(input.scope && { scope: input.scope }),
    ...(input.whombats && { whombats: input.whombats }),
  });
  return { done, record };
}

/* Which app opens what --------------------------------------------------------------------------------------------- */

describe('which boxes each app opens with your passkey', () => {
  it('tells a box’s kind by what the device saw first, then control’s word, and never guesses', () => {
    const knowledge = {
      saidHome: [LINDEN, OFFICE],
      knownHome: [ORCHARD, CABIN],
      knownWhombats: [OFFICE, CABIN],
    };
    expect(personalBoxKind(LINDEN, knowledge)).toBe('homebox');
    expect(personalBoxKind(ORCHARD, knowledge)).toBe('homebox');
    // The device was let in to it as a Whombat: control saying otherwise can't make it a Home box.
    expect(personalBoxKind(OFFICE, knowledge)).toBe('whombat');
    // Seen as both, which can't be: nobody can tell.
    expect(personalBoxKind(CABIN, knowledge)).toBe('unknown');
    expect(personalBoxKind(ATTIC, knowledge)).toBe('unknown');
  });

  it('opens an unnamed box only as the asking app’s own kind, never as the other', () => {
    const whombat = { app: 'whombat' } as const;
    const home = { app: 'home' } as const;
    expect(personalBoxAction('unknown', whombat)).toBe('whombat');
    expect(personalBoxAction('unknown', home)).toBe('home');
    expect(personalBoxAction('homebox', whombat)).toBe('skip');
    expect(personalBoxAction('whombat', home)).toBe('skip');
    // The combined web tries a box nobody named both ways, as it always has.
    expect(personalBoxAction('unknown', undefined)).toBe('whombat_then_home');
    expect(personalBoxAction('homebox', undefined)).toBe('home');
  });

  it('the Whombat app lets its key in at Whombats only, and keeps the whole list', async () => {
    const world = boxes({ whombats: [OFFICE, STUDIO], homes: [LINDEN, ORCHARD, ATTIC] });
    const { done, record } = await signIn({
      appliances: [OFFICE, LINDEN, STUDIO, ORCHARD, ATTIC],
      homeBoxes: [LINDEN],
      knownHome: [ORCHARD],
      scope: { app: 'whombat' },
      world,
    });
    expect(world.asked.whombat.sort()).toEqual([OFFICE, STUDIO, ATTIC].sort());
    // No Home session was asked, not even for the box that wasn't a Whombat after all.
    expect(world.asked.home).toEqual([]);
    expect(done.outcomes).toMatchObject([
      { appliance: OFFICE, kind: 'open' },
      { appliance: STUDIO, kind: 'open' },
      { appliance: ATTIC, kind: 'offline' },
    ]);
    expect(done.skipped).toEqual([
      { appliance: LINDEN, host: 'linden.whombat.app', kind: 'homebox' },
      { appliance: ORCHARD, host: 'orchard.whombat.app', kind: 'homebox' },
    ]);
    // The list keeps every box, and which of them are Home boxes, for the Home app and the next edit.
    expect(done.list.record).toEqual(record);
    expect(done.list.places.map((p) => p.appliance)).toEqual(record.appliances);
    expect(done.list.homeBoxes).toEqual([LINDEN, ORCHARD]);
  });

  it('the Home app opens Home boxes only, and never enrols its key at a Whombat', async () => {
    const world = boxes({ whombats: [OFFICE, STUDIO], homes: [LINDEN, ORCHARD, ATTIC] });
    const { done, record } = await signIn({
      appliances: [OFFICE, LINDEN, STUDIO, ORCHARD, ATTIC],
      homeBoxes: [LINDEN],
      knownHome: [ORCHARD],
      whombats: [OFFICE],
      scope: { app: 'home' },
      world,
    });
    expect(world.asked.whombat).toEqual([]);
    // The unnamed boxes are asked as Home boxes, with the touch's own nonce; the one it knows is in already.
    expect(world.asked.home.map((h) => h.box).sort()).toEqual([LINDEN, STUDIO, ATTIC].sort());
    expect(world.asked.home.every((h) => h.nonce === NONCE)).toBe(true);
    expect(done.outcomes).toMatchObject([
      { appliance: LINDEN, kind: 'open', homeBox: true },
      { appliance: ORCHARD, kind: 'open', homeBox: true, enrolled: null },
      { appliance: ATTIC, kind: 'open', homeBox: true },
    ]);
    // A Whombat it knows is skipped as one; an unnamed box that didn't open is no Home failure.
    expect(done.skipped).toEqual([
      { appliance: OFFICE, host: 'office.whombat.app', kind: 'whombat' },
      { appliance: STUDIO, host: 'studio.whombat.app', kind: 'unknown' },
    ]);
    expect(done.list.record.appliances).toEqual(record.appliances);
    expect(done.list.homeBoxes).toEqual([LINDEN, ORCHARD, ATTIC]);
  });

  it('an old list control says nothing about: the Whombat app asks each box as a Whombat, the Home app as a Home box', async () => {
    const appliances = [OFFICE, STUDIO, ATTIC];
    const forWhombat = boxes({ whombats: [OFFICE, STUDIO], homes: [ATTIC] });
    const whombat = await signIn({ appliances, scope: { app: 'whombat' }, world: forWhombat });
    expect(forWhombat.asked.whombat.sort()).toEqual([...appliances].sort());
    expect(forWhombat.asked.home).toEqual([]);
    expect(whombat.done.outcomes.map((o) => o.kind)).toEqual(['open', 'open', 'offline']);
    expect(whombat.done.skipped).toEqual([]);

    const forHome = boxes({ whombats: [OFFICE, STUDIO], homes: [ATTIC] });
    const home = await signIn({ appliances, scope: { app: 'home' }, world: forHome });
    expect(forHome.asked.whombat).toEqual([]);
    expect(home.done.outcomes).toMatchObject([{ appliance: ATTIC, kind: 'open', homeBox: true }]);
    expect(home.done.skipped?.map((s) => [s.appliance, s.kind])).toEqual([
      [OFFICE, 'unknown'],
      [STUDIO, 'unknown'],
    ]);
    expect(home.done.list.homeBoxes).toEqual([ATTIC]);
  });

  it('control’s word can’t make an app open the other product’s box', async () => {
    // Control calls a Whombat this device was let in to a Home box.
    const world = boxes({ whombats: [OFFICE], homes: [LINDEN] });
    const { done } = await signIn({
      appliances: [OFFICE, LINDEN],
      homeBoxes: [OFFICE, LINDEN],
      whombats: [OFFICE],
      scope: { app: 'home' },
      world,
    });
    expect(world.asked.whombat).toEqual([]);
    expect(world.asked.home.map((h) => h.box)).toEqual([LINDEN]);
    expect(done.skipped).toEqual([{ appliance: OFFICE, host: 'office.whombat.app', kind: 'whombat' }]);
  });

  it('opens the other product’s box only when the person approved it for one integration', async () => {
    const world = boxes({ whombats: [OFFICE, STUDIO], homes: [LINDEN] });
    const { done } = await signIn({
      appliances: [OFFICE, STUDIO, LINDEN],
      homeBoxes: [LINDEN],
      whombats: [OFFICE, STUDIO],
      // A PeerId off the list is ignored: an approval never adds a box.
      scope: { app: 'home', integration: [OFFICE, CABIN] },
      world,
    });
    expect(world.asked.whombat).toEqual([OFFICE]);
    expect(done.outcomes).toMatchObject([
      { appliance: OFFICE, kind: 'open' },
      { appliance: LINDEN, kind: 'open', homeBox: true },
    ]);
    expect(done.skipped).toEqual([{ appliance: STUDIO, host: 'studio.whombat.app', kind: 'whombat' }]);
  });

  it('unlocks just the home in a browser link with a Home key', async () => {
    const world = boxes({ whombats: [OFFICE], homes: [LINDEN, ATTIC] });
    const { done } = await signIn({
      appliances: [OFFICE, LINDEN, ATTIC],
      homeBoxes: [LINDEN, ATTIC],
      scope: { app: 'home', only: [LINDEN] },
      world,
    });
    expect(world.asked.home.map((h) => h.box)).toEqual([LINDEN]);
    expect(world.asked.whombat).toEqual([]);
    expect(done.outcomes).toMatchObject([{ appliance: LINDEN, homeBox: true, kind: 'open' }]);
    expect(done.list.record.appliances).toEqual([OFFICE, LINDEN, ATTIC]);
  });

  it('connecting the assistant a person picked opens that one Whombat and nothing else', async () => {
    const world = boxes({ whombats: [OFFICE, STUDIO], homes: [LINDEN] });
    const { done } = await signIn({
      appliances: [OFFICE, STUDIO, LINDEN],
      homeBoxes: [LINDEN],
      whombats: [],
      scope: { app: 'home', integration: [OFFICE], only: [OFFICE] },
      world,
    });
    expect(world.asked.whombat).toEqual([OFFICE]);
    expect(world.asked.home).toEqual([]);
    expect(done.outcomes).toMatchObject([{ appliance: OFFICE, kind: 'open' }]);
    expect(done.skipped?.map((s) => s.appliance)).toEqual([STUDIO, LINDEN]);
    expect(personalBoxAction('whombat', { app: 'whombat', only: [] }, OFFICE)).toBe('skip');
    expect(personalBoxAction('homebox', { app: 'home', only: [OFFICE] })).toBe('skip');
  });

  it('never sends an assistant sign-in to a Home box even if the list changed during the touch', async () => {
    for (const knownHome of [[], [ATTIC]]) {
      const world = boxes({ whombats: [], homes: [ATTIC] });
      const { done } = await signIn({
        appliances: [ATTIC],
        knownHome,
        scope: { app: 'home', integration: [ATTIC], only: [ATTIC] },
        world,
      });
      expect(world.asked.home).toEqual([]);
      expect(world.asked.whombat).toEqual(knownHome.length ? [] : [ATTIC]);
      expect(done.outcomes.some((o) => o.kind === 'open')).toBe(false);
    }
  });

  it('does not open a cached Whombat if either Home list now names it as a home', async () => {
    for (const knownHome of [[], [OFFICE]]) {
      const world = boxes({ whombats: [OFFICE], homes: [] });
      const { done } = await signIn({
        appliances: [OFFICE],
        homeBoxes: knownHome.length ? [] : [OFFICE],
        knownHome,
        whombats: [OFFICE],
        scope: { app: 'home', integration: [OFFICE], only: [OFFICE] },
        world,
      });
      expect(world.asked).toEqual({ whombat: [], home: [] });
      expect(done.outcomes).toEqual([]);
      expect(done.skipped).toMatchObject([{ appliance: OFFICE }]);
    }
  });

  it('a box that took the passkey away refuses, and the others still open', async () => {
    const world = boxes({ whombats: [OFFICE, STUDIO], homes: [], refuses: [STUDIO] });
    const { done } = await signIn({ appliances: [OFFICE, STUDIO], scope: { app: 'whombat' }, world });
    expect(done.outcomes).toMatchObject([
      { appliance: OFFICE, kind: 'open' },
      { appliance: STUDIO, kind: 'refused', reason: 'not_allowed' },
    ]);
  });

  it('without a scope, the combined web opens every box as before and skips none', async () => {
    const world = boxes({ whombats: [OFFICE], homes: [ATTIC] });
    const { done } = await signIn({ appliances: [OFFICE, ATTIC], world });
    expect(world.asked.whombat.sort()).toEqual([OFFICE, ATTIC].sort());
    expect(world.asked.home.map((h) => h.box)).toEqual([ATTIC]);
    expect(done.outcomes).toMatchObject([
      { appliance: OFFICE, kind: 'open' },
      { appliance: ATTIC, kind: 'open', homeBox: true },
    ]);
    expect(done).not.toHaveProperty('skipped');
  });

  it('a sign-in through control carries the app’s scope', async () => {
    const owner = newPasskeyOwner();
    const record = signed(owner, [OFFICE, LINDEN], 2);
    const { platform } = passkey(owner);
    const world = boxes({ whombats: [OFFICE], homes: [LINDEN] });
    const done = await signInWithPersonalPasskey({
      control: {
        personalPasskeyOptions: async () => ({
          challengeId: 'ch_1',
          nonce: NONCE,
          options: {
            challenge: passkeyEnrollChallengeBase64url({ nonce: NONCE, endpoint: HOME_KEY }),
            rpId: 'app.whombat.com',
          },
        }),
        personalPasskeyVerify: async () => ({
          list: {
            record,
            places: placesOf([OFFICE, LINDEN]),
            homeBoxes: [LINDEN],
            names: [
              { appliance: OFFICE, name: 'Office' },
              { appliance: STUDIO, name: 'Outside the list' },
              { appliance: LINDEN, name: 'A home' },
            ],
          },
        }),
      },
      platform,
      endpoint: { peerId: HOME_KEY, label: 'Pixel 9', platform: 'android' },
      openEnroll: world.openEnroll,
      home: world.home(),
      scope: { app: 'home' },
    });
    expect(world.asked.whombat).toEqual([]);
    expect(done.outcomes).toMatchObject([{ appliance: LINDEN, kind: 'open', homeBox: true }]);
    expect(done.skipped).toMatchObject([{ appliance: OFFICE, kind: 'unknown' }]);
    expect(done.list.record).toEqual(record);
    expect(done.list.names).toEqual([{ appliance: OFFICE, name: 'Office' }]);
  });

  it('a build setting names Home only when it says exactly that', () => {
    expect(readAppProduct('home')).toBe('home');
    for (const other of ['whombat', 'Home', 'garden', '', undefined, null, 1])
      expect(readAppProduct(other)).toBe('whombat');
  });
});

/* Editing the list ------------------------------------------------------------------------------------------------- */

/** A Home box answering your passkey's calls in the person's sealed session. */
function homeBox(peer: string, record: unknown = null) {
  const calls: { call: string; input: Record<string, unknown> }[] = [];
  const answers: Record<string, () => unknown> = {
    'personalPasskey.begin': () => ({
      nonce: 'd'.repeat(64),
      rpId: PERSONAL_PASSKEY_RP_ID,
      appliance: peer,
      host: hostOf(peer),
      user: { name: 'Mara Okafor' },
      excludeCredentialIds: [],
      timeoutMs: 120_000,
    }),
    'personalPasskey.record': () => ({ record, places: [] }),
    'personalPasskey.link': () => ({ way: null }),
  };
  const home: Pick<HomeAppSession, 'call' | 'passkeyContext'> = {
    call: (async (call: string, input: Record<string, unknown>) => {
      calls.push({ call, input });
      return answers[call]?.();
    }) as never,
    passkeyContext: () => ({ homeBoxPeerId: peer, appPeerId: HOME_KEY, nonce: 'EBESExQVFhcYGRobHB0eHw' }),
  };
  return { home, of: (call: string) => calls.filter((c) => c.call === call).map((c) => c.input) };
}

const sentRecord = (input: Record<string, unknown> | undefined, owner: Owner) =>
  verifyOwnerPasskey(input?.record, owner.userHandle);

describe('editing your passkey’s list from either app', () => {
  it('the Home app adds a Home box and keeps every Whombat the list names', async () => {
    const owner = newPasskeyOwner();
    const kept: PersonalPasskeyList = {
      record: signed(owner, [OFFICE, LINDEN, STUDIO], 2),
      places: placesOf([OFFICE, LINDEN, STUDIO]),
      homeBoxes: [LINDEN],
    };
    const orchard = homeBox(ORCHARD);
    const { platform } = passkey(owner);
    const done = await linkPersonalPasskey({
      targets: [{ kind: 'homebox', appliance: ORCHARD, home: orchard.home }],
      platform,
      endpoint: null,
      name: 'Pixel 9',
      list: kept,
    });
    const sent = sentRecord(orchard.of('personalPasskey.link')[0], owner);
    expect(sent?.revision).toBe(3);
    expect(sent?.appliances).toEqual([OFFICE, LINDEN, STUDIO, ORCHARD]);
    expect(done.list.record).toEqual(sent);
    expect(done.list.places.map((p) => p.appliance).sort()).toEqual([OFFICE, LINDEN, STUDIO, ORCHARD].sort());
    expect(done.list.homeBoxes).toEqual([LINDEN, ORCHARD]);
  });

  it('two apps that edited at once: the next link names both apps’ boxes', async () => {
    const owner = newPasskeyOwner();
    // The Whombat app added STUDIO while the Home app added LINDEN: two revision 3s, each signed by the owner key.
    const mine: PersonalPasskeyList = {
      record: signed(owner, [OFFICE, STUDIO], 3),
      places: placesOf([OFFICE, STUDIO]),
    };
    const control = signed(owner, [OFFICE, LINDEN], 3);
    const cabin = whombatSession(CABIN, {
      'personalPasskey.record': () => ok({ record: control, places: placesOf([LINDEN]) }),
    });
    const { platform } = passkey(owner);
    const done = await linkPersonalPasskey({
      targets: [{ appliance: CABIN, session: cabin.session }],
      platform,
      endpoint: ME,
      name: 'Pixel 9',
      list: mine,
    });
    const sent = sentRecord(cabin.of('personalPasskey.link')[0], owner);
    expect(sent?.revision).toBe(4);
    expect([...(sent?.appliances ?? [])].sort()).toEqual([OFFICE, STUDIO, LINDEN, CABIN].sort());
    expect(done.outcomes).toMatchObject([{ appliance: CABIN, kind: 'linked' }]);
  });

  it('an older list on this device: the newer one control keeps is the base, and nothing of either is lost', async () => {
    const owner = newPasskeyOwner();
    const older: PersonalPasskeyList = { record: signed(owner, [OFFICE], 1), places: placesOf([OFFICE]) };
    const control = signed(owner, [OFFICE, LINDEN, STUDIO], 5);
    const cabin = whombatSession(CABIN, {
      'personalPasskey.record': () => ok({ record: control, places: [] }),
    });
    const { platform } = passkey(owner);
    await linkPersonalPasskey({
      targets: [{ appliance: CABIN, session: cabin.session }],
      platform,
      endpoint: ME,
      name: 'Pixel 9',
      list: older,
    });
    const sent = sentRecord(cabin.of('personalPasskey.link')[0], owner);
    // One past the newest revision anyone signed, never a jump that would outrank another edit.
    expect(sent?.revision).toBe(6);
    expect(sent?.appliances).toEqual([OFFICE, LINDEN, STUDIO, CABIN]);
  });

  it('the device keeps where each box answers and which are Home boxes when a sign-in brings the same list bare', () => {
    const data = new Map<string, string>();
    const store = createPersonalPasskeyListStore({
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    });
    const owner = newPasskeyOwner();
    const record = signed(owner, [OFFICE, LINDEN], 2);
    const names = [{ appliance: OFFICE, name: 'Office' }];
    store.put({ record, places: placesOf([OFFICE, LINDEN]), homeBoxes: [LINDEN], names });
    // A scoped sign-in or an older control answered no hints for these boxes.
    store.put({ record, places: [] });
    expect(store.get()).toEqual({ record, places: placesOf([OFFICE, LINDEN]), homeBoxes: [LINDEN], names });
    store.put({ record, places: [], names: [] });
    expect(store.get()?.names).toEqual([]);
    store.put({ record, places: [], names });
    // A newer revision keeps the hints for the boxes it still names, its own places winning.
    const next = signed(owner, [OFFICE, LINDEN, ORCHARD], 3);
    store.put({
      record: next,
      places: [{ appliance: OFFICE, host: 'office2.whombat.app' }],
      homeBoxes: [ORCHARD],
    });
    expect(store.get()?.record.appliances).toEqual([OFFICE, LINDEN, ORCHARD]);
    expect(store.get()?.places).toEqual([
      { appliance: OFFICE, host: 'office2.whombat.app' },
      { appliance: LINDEN, host: 'linden.whombat.app' },
    ]);
    expect(store.get()?.homeBoxes).toEqual([LINDEN, ORCHARD]);
    expect(store.get()?.names).toEqual(names);
    // An older revision from the other app never replaces it.
    store.put({ record, places: [] });
    expect(store.get()?.record.revision).toBe(3);
    // Another passkey's list replaces it whole, keeping none of the old hints.
    const other = newPasskeyOwner();
    const theirs = signed(other, [STUDIO], 1, 'b3RoZXItY3JlZGVudGlhbA');
    store.put({ record: theirs, places: [] });
    expect(store.get()).toEqual({ record: theirs, places: [] });
  });
});
