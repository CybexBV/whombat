import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { ApplianceSummary, LinkedBox } from '../managed/control';
import type { PersonalSignIn, PersonalSignInOutcome } from '../managed/personal-passkeys';
import { fakePeerId } from '../session/fake';
import {
  checkHomeAgent,
  type HomeAgentCheckFor,
  homeAgentConnectOutcome,
  homeAgentConnectScope,
  homeAgentConnectScopeFor,
  homeAgentDiscovery,
  homeAgentLinkDirectory,
  homeAskDestinations,
  homeAskGate,
  resolveHomeAgent,
} from './agentDiscovery';
import { HOME_AGENT_FIRST_RIGHTS, type HomeAgentLink } from './agentLink';
import { LINDEN, OFFICE, STUDIO, whombat } from './fakeAgentWhombats';

const at = '2026-12-19T10:00:00.000Z';

const summary = (device: string, peer: string, name: string | null = 'Studio'): ApplianceSummary => ({
  device,
  orgId: 'org_1',
  name,
  state: 'claimed',
  contentPeerId: peer,
  lastSeenAt: 1_766_000_000,
  revocationsPending: 0,
});
const list = (appliances: string[], homeBoxes?: string[]) =>
  ({
    record: { appliances, credentialId: 'cred', revision: 1 },
    places: [],
    ...(homeBoxes && { homeBoxes }),
  }) as unknown as PersonalPasskeyList;

const linked = (device: string, peerId: string | undefined, extra: Partial<LinkedBox> = {}): LinkedBox => ({
  device,
  name: 'Studio',
  state: 'on',
  since: 1_765_000_000,
  graceEndsAt: null,
  label: null,
  host: null,
  lastSeenAt: 1_766_000_000,
  kind: 'whombat',
  ...(peerId && { peerId }),
  ...extra,
});

async function readyChecks(...boxes: ReturnType<typeof whombat>[]) {
  const checks = new Map<string, HomeAgentCheckFor>();
  for (const b of boxes)
    checks.set(b.source.device, { session: b.session, check: await checkHomeAgent(b.source) });
  return checks;
}

describe('reading one Whombat', () => {
  it('is ready when the person owns it and has a private Chat with an assistant', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const check = await checkHomeAgent(office.source);
    expect(check).toMatchObject({
      kind: 'ready',
      destination: { id: 'dev_office', name: 'Office · Dusty' },
      pin: {
        device: 'dev_office',
        appliance: OFFICE,
        account: 'acc_mara',
        assistant: 'prn_dusty',
        assistantName: 'Dusty',
      },
    });
  });

  it('never reads a member’s Whombat or one whose session isn’t open', async () => {
    const member = whombat({ device: 'dev_club', peer: STUDIO, role: 'member' });
    expect(await checkHomeAgent(member.source)).toEqual({ kind: 'not_owner' });
    const away = whombat({ device: 'dev_office', peer: OFFICE, status: 'closed' });
    expect(await checkHomeAgent(away.source)).toEqual({ kind: 'unreachable' });
    expect(member.calls).toEqual([]);
    expect(away.calls).toEqual([]);
  });

  it('an owned Whombat without an assistant for Home is unsupported', async () => {
    const old = whombat({ device: 'dev_office', peer: OFFICE, assistant: null });
    expect(await checkHomeAgent(old.source)).toEqual({ kind: 'unsupported' });
  });
});

describe('finding the person’s Whombats', () => {
  it('tells looking, none and unreachable apart', async () => {
    expect(homeAgentDiscovery({ sources: [], known: false }).state).toBe('looking');
    expect(homeAgentDiscovery({ sources: [] }).state).toBe('none');
    const away = whombat({ device: 'dev_office', peer: OFFICE, status: 'reconnecting' });
    const found = homeAgentDiscovery({ sources: [away.source] });
    expect(found.state).toBe('unreachable');
    expect(found.candidates).toMatchObject([{ id: 'dev_office', availability: 'unreachable' }]);
    const member = whombat({ device: 'dev_club', peer: STUDIO, role: 'member' });
    expect(homeAgentDiscovery({ sources: [member.source] }).state).toBe('none');
  });

  it('is ready only after reading the very session it holds', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    expect(homeAgentDiscovery({ sources: [office.source] }).state).toBe('looking');
    const checks = await readyChecks(office);
    const found = homeAgentDiscovery({ sources: [office.source], checks });
    expect(found.state).toBe('found');
    expect(found.candidates[0]).toMatchObject({ availability: 'ready', assistantName: 'Dusty' });
    const again = whombat({ device: 'dev_office', peer: OFFICE });
    expect(homeAgentDiscovery({ sources: [again.source], checks }).candidates[0]?.availability).toBe(
      'checking',
    );
  });

  it('lists the account’s and the passkey’s other Whombats as closed, never a home', () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE, status: 'closed' });
    const found = homeAgentDiscovery({
      sources: [office.source],
      directory: [
        summary('dev_office', OFFICE),
        summary('dev_studio', STUDIO),
        summary('dev_linden', LINDEN),
      ],
      passkey: list([OFFICE, STUDIO, LINDEN, fakePeerId('cabin')], [LINDEN]),
    });
    expect(found.candidates.map((c) => [c.id, c.availability])).toEqual([
      ['dev_office', 'unreachable'],
      ['dev_studio', 'closed'],
      [`peer:${fakePeerId('cabin')}`, 'closed'],
    ]);
    expect(found.state).toBe('connect');
    expect(found.candidates[1]).toMatchObject({
      name: 'Studio',
      appliance: STUDIO,
      lastSeenAt: 1_766_000_000,
    });
  });
});

describe('a personal account’s Whombat Link list', () => {
  it('names the account’s Whombats by their PeerId, never a Home box, an unclaimed box or one without a PeerId', () => {
    const boxes = [
      linked('dev_studio', STUDIO),
      linked('dev_linden', LINDEN, { kind: 'homebox', name: 'Linden' }),
      linked('dev_new', fakePeerId('new'), { claimUrl: 'https://abc.whombat.app/c/ABCDEF' }),
      linked('dev_old', undefined),
      linked('dev_bad', 'not-a-peer'),
      // Began Link before it had a name: still the person’s, shown by its fingerprint.
      linked('dev_office', OFFICE, { name: null }),
    ];
    expect(homeAgentLinkDirectory(boxes)).toEqual([
      {
        device: 'dev_studio',
        orgId: null,
        name: 'Studio',
        state: 'claimed',
        contentPeerId: STUDIO,
        lastSeenAt: 1_766_000_000,
        revocationsPending: 0,
      },
      expect.objectContaining({ device: 'dev_office', name: null, contentPeerId: OFFICE }),
    ]);
  });

  it('lists them without open sessions, closed, whatever their Link state, and connects only what the passkey opens', () => {
    const directory = homeAgentLinkDirectory([
      linked('dev_studio', STUDIO, { state: 'on' }),
      linked('dev_office', OFFICE, { state: 'ended', name: 'Office' }),
    ]);
    const found = homeAgentDiscovery({ sources: [], directory, passkey: list([STUDIO]) });
    expect(found).toMatchObject({ state: 'connect', directory: 'read', passkey: 'kept' });
    expect(found.candidates.map((c) => [c.id, c.availability, c.destination, c.pin])).toEqual([
      ['dev_studio', 'closed', null, null],
      ['dev_office', 'closed', null, null],
    ]);
    const [studio, office] = found.candidates;
    if (!studio || !office) throw new Error('not listed');
    // A Link that runs is billing, not a way in: only the signed passkey list lets a touch open it.
    expect(homeAgentConnectScope(studio, list([STUDIO]))).toEqual({
      app: 'home',
      integration: [STUDIO],
      only: [STUDIO],
    });
    expect(homeAgentConnectScope(office, list([STUDIO]))).toBeNull();
    expect(homeAgentConnectScope(studio, null)).toBeNull();
  });

  it('keeps an account list being read, one that broke, one with nothing and no passkey here apart', () => {
    expect(homeAgentDiscovery({ sources: [], directory: 'reading' })).toMatchObject({
      state: 'looking',
      directory: 'reading',
    });
    // A list that broke never reads as an account without Whombats.
    expect(homeAgentDiscovery({ sources: [], directory: 'failed' })).toMatchObject({
      state: 'looking',
      directory: 'failed',
      candidates: [],
    });
    expect(homeAgentDiscovery({ sources: [], directory: [] })).toMatchObject({
      state: 'none',
      directory: 'read',
      passkey: 'none',
    });
    expect(homeAgentDiscovery({ sources: [] })).toMatchObject({ state: 'none', directory: 'none' });
    // Without a passkey list here the account’s Whombat still shows, closed, and nothing can open it.
    const noPasskey = homeAgentDiscovery({ sources: [], directory: [summary('dev_studio', STUDIO)] });
    expect(noPasskey).toMatchObject({ state: 'connect', passkey: 'none' });
    const away = whombat({ device: 'dev_office', peer: OFFICE, status: 'closed' });
    expect(homeAgentDiscovery({ sources: [away.source], directory: 'failed' }).state).toBe('unreachable');
  });
});

describe('the person’s choice against what was found', () => {
  const chosenLink = (pin: NonNullable<ReturnType<typeof homeAgentDiscovery>['candidates'][0]['pin']>) =>
    ({ kind: 'chosen', pin, rights: HOME_AGENT_FIRST_RIGHTS, at }) satisfies HomeAgentLink;

  it('keeps manual Ask with nothing chosen, and none with the assistant off', () => {
    const empty = homeAgentDiscovery({ sources: [] });
    expect(resolveHomeAgent({ kind: 'unset' }, empty)).toEqual({ kind: 'manual', skipped: false });
    expect(resolveHomeAgent({ kind: 'skipped', at }, empty)).toEqual({ kind: 'manual', skipped: true });
    expect(resolveHomeAgent({ kind: 'off', at }, empty)).toEqual({ kind: 'off' });
  });

  it('recognises the chosen peer on a phone with only its signed list, without granting access', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const check = await checkHomeAgent(office.source);
    if (check.kind !== 'ready') throw new Error('no pin');
    const chosen = chosenLink(check.pin);
    const phone = homeAgentDiscovery({ sources: [], passkey: list([OFFICE]) });
    const resolved = resolveHomeAgent(chosen, phone);
    expect(resolved).toMatchObject({ kind: 'closed', candidate: { appliance: OFFICE, device: null } });
    expect(homeAskGate(resolved).topics(['device', 'control'])).toEqual([]);
    const changed = homeAgentDiscovery({ sources: [], directory: [summary('dev_other', OFFICE)] });
    expect(resolveHomeAgent(chosen, changed).kind).toBe('changed');
  });

  it('is ready only for the same Whombat, account and assistant, and never falls back to another', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
    const checks = await readyChecks(office, studio);
    const found = homeAgentDiscovery({ sources: [office.source, studio.source], checks });
    const pin = found.candidates[0]?.pin;
    if (!pin) throw new Error('no pin');
    const ready = resolveHomeAgent(chosenLink(pin), found);
    expect(ready).toMatchObject({ kind: 'ready', destination: { id: 'dev_office' } });

    expect(resolveHomeAgent(chosenLink({ ...pin, assistant: 'prn_other' }), found).kind).toBe('changed');
    expect(resolveHomeAgent(chosenLink({ ...pin, appliance: LINDEN }), found).kind).toBe('changed');
    expect(resolveHomeAgent(chosenLink({ ...pin, account: 'acc_other' }), found).kind).toBe('changed');

    office.setStatus('reconnecting');
    const away = homeAgentDiscovery({ sources: [office.source, studio.source], checks });
    expect(resolveHomeAgent(chosenLink(pin), away)).toMatchObject({ kind: 'unreachable' });
    expect(
      resolveHomeAgent(chosenLink(pin), homeAgentDiscovery({ sources: [studio.source], checks })).kind,
    ).toBe('missing');
    expect(resolveHomeAgent(chosenLink(pin), homeAgentDiscovery({ sources: [], known: false })).kind).toBe(
      'waiting',
    );
    // Only a list that answered can say the chosen Whombat left the account.
    const unsure = (directory: 'reading' | 'failed') =>
      resolveHomeAgent(chosenLink(pin), homeAgentDiscovery({ sources: [studio.source], checks, directory }))
        .kind;
    expect(unsure('reading')).toBe('waiting');
    expect(unsure('failed')).toBe('waiting');
    expect(
      resolveHomeAgent(
        chosenLink(pin),
        homeAgentDiscovery({ sources: [studio.source], checks, directory: [summary('dev_studio', STUDIO)] }),
      ).kind,
    ).toBe('missing');
  });

  it('lets Ask go only where the choice allows', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
    const checks = await readyChecks(office, studio);
    const found = homeAgentDiscovery({ sources: [office.source, studio.source], checks });
    const destinations = found.candidates.flatMap((c) => (c.destination ? [c.destination] : []));
    const pin = found.candidates[0]?.pin;
    if (!pin) throw new Error('no pin');
    const topics = ['energy', 'device', 'control', 'rule'] as const;

    const manual = homeAskGate(resolveHomeAgent({ kind: 'unset' }, found));
    expect(homeAskDestinations(manual, destinations).map((d) => d.id)).toEqual(['dev_office', 'dev_studio']);
    expect(manual.topics(topics)).toEqual(topics);

    const mine = homeAskGate(resolveHomeAgent(chosenLink(pin), found));
    expect(homeAskDestinations(mine, destinations).map((d) => d.id)).toEqual(['dev_office']);
    expect(mine.topics(topics)).toEqual(['energy', 'device', 'rule']);
    expect(mine.mayApply('control')).toBe(false);
    expect(mine.mayApply('rule')).toBe(true);

    const off = homeAskGate(resolveHomeAgent({ kind: 'off', at }, found));
    expect(off.hidden).toBe(true);
    expect(homeAskDestinations(off, destinations)).toEqual([]);

    office.setStatus('closed');
    const blocked = homeAskGate(
      resolveHomeAgent(
        chosenLink(pin),
        homeAgentDiscovery({ sources: [office.source, studio.source], checks }),
      ),
    );
    expect(blocked.blocked).toBe('unreachable');
    expect(homeAskDestinations(blocked, destinations)).toEqual([]);
    expect(homeAskGate(null).topics(topics)).toEqual([]);
  });
});

describe('connecting the picked Whombat from Home', () => {
  it('opens only that Whombat, and only one the passkey list names that isn’t a home', () => {
    const closed = { appliance: STUDIO, availability: 'closed' as const };
    expect(homeAgentConnectScope(closed, list([OFFICE, STUDIO]))).toEqual({
      app: 'home',
      integration: [STUDIO],
      only: [STUDIO],
    });
    expect(homeAgentConnectScope(closed, list([OFFICE]))).toBeNull();
    expect(homeAgentConnectScope(closed, list([STUDIO], [STUDIO]))).toBeNull();
    expect(homeAgentConnectScope(closed, list([STUDIO]), [STUDIO])).toBeNull();
    expect(homeAgentConnectScope({ ...closed, availability: 'ready' }, list([STUDIO]))).toBeNull();
    expect(homeAgentConnectScope(closed, null)).toBeNull();
  });

  it('counts only that one Whombat opening, and nothing else', () => {
    const open = (appliance: string, extra: Partial<PersonalSignInOutcome> = {}) =>
      ({
        appliance,
        host: null,
        kind: 'open',
        enrolled: null,
        backupKey: null,
        ...extra,
      }) as PersonalSignInOutcome;
    const result = (outcomes: PersonalSignInOutcome[], appliances = [OFFICE, STUDIO, LINDEN]) =>
      ({ credentialId: 'cred', list: list(appliances), outcomes }) as unknown as PersonalSignIn;
    expect(homeAgentConnectOutcome(result([open(STUDIO)]), STUDIO)).toEqual({
      kind: 'connected',
      appliance: STUDIO,
      host: null,
    });
    expect(homeAgentConnectOutcome(result([open(STUDIO), open(OFFICE)]), STUDIO).kind).toBe('unexpected');
    expect(homeAgentConnectOutcome(result([open(STUDIO, { homeBox: true })]), STUDIO).kind).toBe(
      'unexpected',
    );
    expect(
      homeAgentConnectOutcome(
        result([{ appliance: STUDIO, host: null, kind: 'offline', reason: 'unreachable' }]),
        STUDIO,
      ).kind,
    ).toBe('offline');
    expect(homeAgentConnectOutcome(result([], [OFFICE]), STUDIO).kind).toBe('not_listed');
    expect(homeAgentConnectOutcome(result([]), STUDIO).kind).toBe('failed');
  });
});

describe('connecting a Whombat the account names, on a browser that keeps no passkey list', () => {
  const only = (peer: string) => ({ app: 'home', integration: [peer], only: [peer] });
  const studio = { device: 'dev_studio', appliance: STUDIO, availability: 'closed' as const };
  const directory = [summary('dev_studio', STUDIO), summary('dev_office', OFFICE)];

  it('opens only that Whombat, when the account’s list as read names it claimed under its device id and PeerId', () => {
    expect(homeAgentConnectScopeFor(studio, { directory })).toEqual(only(STUDIO));
    expect(homeAgentConnectScopeFor(studio, { directory, passkey: null, homes: [OFFICE] })).toEqual(
      only(STUDIO),
    );
    // From discovery as a fresh browser has it: the account's list, no passkey list, no session.
    const found = homeAgentDiscovery({ sources: [], directory });
    expect(found).toMatchObject({ state: 'connect', passkey: 'none' });
    const candidate = found.candidates.find((c) => c.appliance === STUDIO);
    if (!candidate) throw new Error('not listed');
    expect(homeAgentConnectScopeFor(candidate, { directory })).toEqual(only(STUDIO));
  });

  it('never falls back to the account’s list when a kept passkey list doesn’t name it, or names it as a home', () => {
    expect(homeAgentConnectScopeFor(studio, { directory, passkey: list([OFFICE]) })).toBeNull();
    expect(homeAgentConnectScopeFor(studio, { directory, passkey: list([STUDIO], [STUDIO]) })).toBeNull();
    // A kept list that names it decides as it always did.
    expect(homeAgentConnectScopeFor(studio, { directory, passkey: list([STUDIO]) })).toEqual(only(STUDIO));
    expect(homeAgentConnectScopeFor(studio, { passkey: list([STUDIO]) })).toEqual(only(STUDIO));
  });

  it('never a known home, nor a list being read, that broke or isn’t there', () => {
    expect(homeAgentConnectScopeFor(studio, { directory, homes: [STUDIO] })).toBeNull();
    expect(homeAgentConnectScopeFor(studio, { directory: 'reading' })).toBeNull();
    expect(homeAgentConnectScopeFor(studio, { directory: 'failed' })).toBeNull();
    expect(homeAgentConnectScopeFor(studio, { directory: null })).toBeNull();
    expect(homeAgentConnectScopeFor(studio, {})).toBeNull();
    expect(homeAgentConnectScopeFor(studio, { directory: [] })).toBeNull();
  });

  it('never one the list doesn’t name exactly, claimed, or that isn’t closed', () => {
    const at = (extra: Partial<ApplianceSummary>) => [{ ...summary('dev_studio', STUDIO), ...extra }];
    for (const state of ['unclaimed', 'claim_pending', 'retired'] as const)
      expect(homeAgentConnectScopeFor(studio, { directory: at({ state }) })).toBeNull();
    // The device id names another PeerId, or the PeerId another device id: nothing opens.
    expect(homeAgentConnectScopeFor(studio, { directory: at({ contentPeerId: OFFICE }) })).toBeNull();
    expect(homeAgentConnectScopeFor(studio, { directory: at({ device: 'dev_other' }) })).toBeNull();
    expect(
      homeAgentConnectScopeFor(studio, {
        directory: [summary('dev_studio', STUDIO), summary('dev_twin', STUDIO)],
      }),
    ).toBeNull();
    expect(homeAgentConnectScopeFor({ ...studio, device: null }, { directory })).toBeNull();
    expect(homeAgentConnectScopeFor({ ...studio, appliance: null }, { directory })).toBeNull();
    expect(
      homeAgentConnectScopeFor(
        { ...studio, appliance: 'not-a-peer' },
        { directory: [summary('dev_studio', 'not-a-peer')] },
      ),
    ).toBeNull();
    for (const availability of ['ready', 'checking', 'connecting', 'unreachable', 'not_owner'] as const)
      expect(homeAgentConnectScopeFor({ ...studio, availability }, { directory })).toBeNull();
  });

  it('uses the touch only when its own signed list names it, and never as a home', () => {
    const opened = { appliance: STUDIO, host: null, kind: 'open', enrolled: null, backupKey: null };
    const result = (appliances: string[], homeBoxes?: string[]) =>
      ({
        credentialId: 'cred',
        list: list(appliances, homeBoxes),
        outcomes: [opened],
      }) as unknown as PersonalSignIn;
    expect(homeAgentConnectOutcome(result([STUDIO]), STUDIO).kind).toBe('connected');
    expect(homeAgentConnectOutcome(result([OFFICE]), STUDIO).kind).toBe('not_listed');
    expect(homeAgentConnectOutcome(result([STUDIO], [STUDIO]), STUDIO).kind).toBe('unexpected');
    expect(homeAgentConnectOutcome(result([STUDIO]), STUDIO, [STUDIO]).kind).toBe('unexpected');
    expect(homeAgentConnectOutcome(result([STUDIO]), STUDIO, [OFFICE]).kind).toBe('connected');
  });
});

describe('a Whombat this app is let in at, away or a member’s', () => {
  /** As the app holds them at first load: the Office away before the app learnt whose it is, the club a member’s. */
  function enrolled() {
    const office = whombat({ device: 'dev_office', peer: OFFICE, status: 'closed' });
    const club = whombat({
      device: 'dev_club',
      peer: STUDIO,
      role: 'member',
      name: 'Club',
      status: 'closed',
    });
    const sources = [
      { ...office.source, owner: false, peer: OFFICE, enrolled: true },
      { ...club.source, peer: STUDIO, member: true, enrolled: true },
    ];
    return { office, club, sources };
  }
  // The account names the club under another device id; the passkey names both by PeerId.
  const directory = [summary('dev_office', OFFICE, 'Office'), summary('dev_studio', STUDIO)];
  const passkey = list([OFFICE, STUDIO]);

  it('stays the app’s own, unreachable or not the person’s, never also one to connect', () => {
    const { office, club, sources } = enrolled();
    for (const seen of [{ directory, passkey }, { passkey }, { directory }]) {
      const found = homeAgentDiscovery({ sources, ...seen });
      expect(found.candidates.map((c) => [c.id, c.appliance, c.availability])).toEqual([
        ['dev_office', OFFICE, 'unreachable'],
        ['dev_club', STUDIO, 'not_owner'],
      ]);
      expect(found.state).toBe('unreachable');
      for (const c of found.candidates)
        expect(
          homeAgentConnectScopeFor(c, { passkey: seen.passkey ?? null, directory: seen.directory }),
        ).toBeNull();
    }
    // A member’s alone is no Whombat of the person’s own.
    const memberOnly = homeAgentDiscovery({
      sources: sources.slice(1),
      directory: [summary('dev_studio', STUDIO)],
      passkey: list([STUDIO]),
    });
    expect(memberOnly.candidates.map((c) => c.availability)).toEqual(['not_owner']);
    expect(memberOnly.state).toBe('none');
    // Even with an open session a member’s Whombat is never read, nor a Whombat the app only says the person owns.
    expect([office.calls, club.calls]).toEqual([[], []]);
  });

  it('is never read when the app says the person is a member there, whatever else it says', async () => {
    const club = whombat({ device: 'dev_club', peer: STUDIO });
    const source = { ...club.source, member: true, enrolled: true };
    expect(await checkHomeAgent(source)).toEqual({ kind: 'not_owner' });
    const found = homeAgentDiscovery({ sources: [source] });
    expect(found.candidates.map((c) => c.availability)).toEqual(['not_owner']);
    expect(club.calls).toEqual([]);
  });

  it('shows one Whombat once when the app or the lists name it twice by its PeerId', async () => {
    const old = whombat({ device: 'dev_office_old', peer: OFFICE, status: 'closed' });
    const now = whombat({ device: 'dev_office', peer: OFFICE });
    const checks = await readyChecks(now);
    const away = { ...old.source, owner: false, peer: OFFICE, enrolled: true };
    const open = { ...now.source, peer: OFFICE, enrolled: true };
    for (const sources of [
      [away, open],
      [open, away],
    ]) {
      const found = homeAgentDiscovery({
        sources,
        checks,
        directory: [summary('dev_office_2', OFFICE, 'Office')],
        passkey: list([OFFICE]),
      });
      expect(found.candidates.map((c) => [c.id, c.availability])).toEqual([['dev_office', 'ready']]);
      expect(found.state).toBe('found');
    }
    // Both away: one entry, never also closed under the passkey’s PeerId.
    const twice = homeAgentDiscovery({
      sources: [away, { ...away, device: 'dev_office_3' }],
      passkey: list([OFFICE]),
    });
    expect(twice.candidates.map((c) => [c.id, c.availability])).toEqual([['dev_office_old', 'unreachable']]);
  });

  it('keeps a chosen Whombat that is away as away, and a member’s as changed, never as one to connect', () => {
    const { sources } = enrolled();
    const chosen = (device: string, appliance: string): HomeAgentLink => ({
      kind: 'chosen',
      pin: {
        device,
        appliance,
        account: 'acc_mara',
        assistant: 'prn_dusty',
        name: 'Office',
        assistantName: 'Dusty',
      },
      rights: HOME_AGENT_FIRST_RIGHTS,
      at,
    });
    const found = homeAgentDiscovery({ sources, directory, passkey });
    const away = resolveHomeAgent(chosen('dev_office', OFFICE), found);
    expect(away.kind).toBe('unreachable');
    expect(homeAskGate(away).blocked).toBe('unreachable');
    expect(homeAskDestinations(homeAskGate(away), [])).toEqual([]);
    expect(resolveHomeAgent(chosen('dev_club', STUDIO), found).kind).toBe('changed');
  });
});
