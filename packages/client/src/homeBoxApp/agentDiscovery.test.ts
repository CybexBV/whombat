import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { ApplianceSummary } from '../managed/control';
import type { PersonalSignIn, PersonalSignInOutcome } from '../managed/personal-passkeys';
import { fakePeerId } from '../session/fake';
import {
  checkHomeAgent,
  type HomeAgentCheckFor,
  homeAgentConnectOutcome,
  homeAgentConnectScope,
  homeAgentDiscovery,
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
