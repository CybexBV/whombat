// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { HaWhombatSource } from '../homeBox/v2/whombat';
import type { ApplianceSummary } from '../managed/control';
import { PasskeyCancelled } from '../managed/passkeys';
import type { PersonalSignIn, PersonalSignInOutcome } from '../managed/personal-passkeys';
import type { ApplianceSession } from '../session/types';
import {
  createHomeAgentLinkStore,
  HOME_AGENT_FIRST_RIGHTS,
  type HomeAgentLinkStore,
  memoryHomeAgentLinkStore,
} from './agentLink';
import { type HomeAgentLinkProps, useHomeAgentLink } from './agentLinkReact';
import { type FakeAgentWhombat, LINDEN, OFFICE, STUDIO, whombat } from './fakeAgentWhombats';

const who = { home: LINDEN, person: 'per_mara' };
const list = (appliances: string[], homeBoxes?: string[]) =>
  ({
    record: { appliances, credentialId: 'cred', revision: 1 },
    places: [],
    ...(homeBoxes && { homeBoxes }),
  }) as unknown as PersonalPasskeyList;

/** The app's hub as the hook reads it: the person's Whombats, told when they change. */
function hub(initial: HaWhombatSource[]) {
  let sources = initial;
  const listeners = new Set<() => void>();
  return {
    sources: () => sources,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    set(next: HaWhombatSource[]) {
      sources = next;
      for (const l of [...listeners]) l();
    },
  };
}

function setup(
  sources: HaWhombatSource[],
  extra: Partial<HomeAgentLinkProps> = {},
  store: HomeAgentLinkStore = memoryHomeAgentLinkStore(),
) {
  const h = hub(sources);
  const hold = vi.fn();
  const hook = renderHook(() =>
    useHomeAgentLink({ who, store, sources: h.sources, subscribe: h.subscribe, hold, ...extra }),
  );
  return { h, store, hold, hook };
}

describe('the assistant a person picks for a home', () => {
  it('finds the person’s Whombat without opening anything, and keeps manual Ask until they pick', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const { hook, hold } = setup([office.source]);
    expect(hook.result.current.resolved).toEqual({ kind: 'manual', skipped: false });
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
    expect(hold).not.toHaveBeenCalled();
    act(() => hook.result.current.look());
    expect(hold).toHaveBeenCalledTimes(1);
  });

  it('picks a ready Whombat after reading it again, with read and suggest only', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const { hook, store } = setup([office.source]);
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
    let kept = false;
    await act(async () => {
      kept = await hook.result.current.choose('dev_office');
    });
    expect(kept).toBe(true);
    expect(store.get(who)).toMatchObject({ kind: 'chosen', rights: HOME_AGENT_FIRST_RIGHTS });
    expect(hook.result.current.resolved).toMatchObject({ kind: 'ready', destination: { id: 'dev_office' } });
    act(() => hook.result.current.setRight('control', true));
    expect(store.get(who)).toMatchObject({ rights: { read: true, suggest: true, control: true } });
  });

  it('refuses a pick whose assistant changed meanwhile, and keeps what was there', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const { hook, store } = setup([office.source]);
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
    office.setAssistant('prn_someone');
    await act(async () => {
      await hook.result.current.choose('dev_office');
    });
    expect(hook.result.current.problem).toBe('changed');
    expect(store.get(who)).toEqual({ kind: 'unset' });
  });

  it('a switch to another Whombat doesn’t carry the right to set things', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
    const { hook, store } = setup([office.source, studio.source]);
    await waitFor(() =>
      expect(hook.result.current.discovery.candidates.every((c) => c.availability === 'ready')).toBe(true),
    );
    await act(async () => {
      await hook.result.current.choose('dev_office');
    });
    act(() => hook.result.current.setRight('control', true));
    await act(async () => {
      await hook.result.current.choose('dev_studio');
    });
    expect(store.get(who)).toMatchObject({
      kind: 'chosen',
      pin: { device: 'dev_studio' },
      rights: { read: true, suggest: true, control: false },
    });
    // Switching back must not restore a permission the person turned off.
    act(() => hook.result.current.setRight('suggest', false));
    await act(async () => {
      await hook.result.current.choose('dev_office');
    });
    expect(store.get(who)).toMatchObject({
      kind: 'chosen',
      pin: { device: 'dev_office' },
      rights: { read: true, suggest: false, control: false },
    });
  });

  it('skips, switches off and goes back to picking each time', async () => {
    const { hook } = setup([]);
    act(() => hook.result.current.skip());
    expect(hook.result.current.resolved).toEqual({ kind: 'manual', skipped: true });
    act(() => hook.result.current.off());
    expect(hook.result.current.resolved).toEqual({ kind: 'off' });
    act(() => hook.result.current.manual());
    expect(hook.result.current.resolved).toEqual({ kind: 'manual', skipped: false });
  });

  it('says when the chosen Whombat stops answering, and never uses another', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
    const { hook, h } = setup([office.source, studio.source]);
    await waitFor(() =>
      expect(hook.result.current.discovery.candidates.every((c) => c.availability === 'ready')).toBe(true),
    );
    await act(async () => {
      await hook.result.current.choose('dev_office');
    });
    office.setStatus('reconnecting');
    act(() => h.set([office.source, studio.source]));
    await waitFor(() => expect(hook.result.current.resolved?.kind).toBe('unreachable'));
  });

  it('connects a Whombat only this passkey opens, then picks it once it reads ready', async () => {
    const connect = vi.fn(
      async () =>
        ({
          credentialId: 'cred',
          list: list([STUDIO, LINDEN], [LINDEN]),
          outcomes: [{ appliance: STUDIO, host: null, kind: 'open', enrolled: null, backupKey: null }],
        }) as unknown as PersonalSignIn,
    );
    const onConnected = vi.fn();
    const { hook, h, store } = setup([], {
      passkey: () => list([STUDIO, LINDEN], [LINDEN]),
      connect,
      onConnected,
    });
    const studioCandidate = hook.result.current.discovery.candidates[0];
    expect(hook.result.current.discovery.state).toBe('connect');
    if (!studioCandidate) throw new Error('no candidate');
    expect(hook.result.current.canConnect(studioCandidate)).toBe(true);
    await act(async () => {
      await hook.result.current.connect(studioCandidate.id);
    });
    expect(connect).toHaveBeenCalledWith(
      { app: 'home', integration: [STUDIO], only: [STUDIO] },
      expect.objectContaining({ appliance: STUDIO }),
    );
    expect(onConnected).toHaveBeenCalledWith({ kind: 'connected', appliance: STUDIO, host: null });
    const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
    act(() => h.set([studio.source]));
    await waitFor(() => expect(store.get(who)).toMatchObject({ kind: 'chosen', pin: { appliance: STUDIO } }));
  });

  it('a cancelled passkey touch is no problem, and a refused one says so', async () => {
    const connect = vi.fn(async (): Promise<PersonalSignIn> => {
      throw new PasskeyCancelled();
    });
    const { hook } = setup([], { passkey: () => list([STUDIO]), connect });
    const id = hook.result.current.discovery.candidates[0]?.id ?? '';
    await act(async () => {
      await hook.result.current.connect(id);
    });
    expect(hook.result.current.problem).toBeNull();
    connect.mockResolvedValueOnce({
      credentialId: 'cred',
      list: list([STUDIO]),
      outcomes: [{ appliance: STUDIO, host: null, kind: 'refused', reason: 'not_allowed' }],
    } as unknown as PersonalSignIn);
    await act(async () => {
      await hook.result.current.connect(id);
    });
    expect(hook.result.current.problem).toBe('refused');
  });

  it('can’t connect where the app has no way to (the Home phone app hands it to the website)', () => {
    const { hook } = setup([], { passkey: () => list([STUDIO]) });
    const candidate = hook.result.current.discovery.candidates[0];
    if (!candidate) throw new Error('no candidate');
    expect(hook.result.current.canConnect(candidate)).toBe(false);
  });
});

describe('the account’s list of Whombats', () => {
  const summary = (device: string, peer: string): ApplianceSummary => ({
    device,
    orgId: null,
    name: 'Studio',
    state: 'claimed',
    contentPeerId: peer,
    lastSeenAt: 1_766_000_000,
    revocationsPending: 0,
  });

  it('is looking while it is read, then lists the account’s Whombats closed without opening any', async () => {
    let answer: (list: ApplianceSummary[]) => void = () => {};
    const directory = vi.fn(
      () =>
        new Promise<readonly ApplianceSummary[]>((resolve) => {
          answer = resolve;
        }),
    );
    const connect = vi.fn();
    const { hook, hold } = setup([], { directory, passkey: () => list([STUDIO]), connect });
    expect(hook.result.current.discovery).toMatchObject({ state: 'looking', directory: 'reading' });
    await act(async () => answer([summary('dev_studio', STUDIO)]));
    expect(hook.result.current.discovery).toMatchObject({
      state: 'connect',
      directory: 'read',
      passkey: 'kept',
      candidates: [{ id: 'dev_studio', availability: 'closed', destination: null }],
    });
    expect(hold).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(directory).toHaveBeenCalledTimes(1);
  });

  it('a list that couldn’t be read isn’t an account without Whombats, and Look again reads it again', async () => {
    const directory = vi
      .fn<() => Promise<readonly ApplianceSummary[]>>()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce([]);
    const { hook, hold } = setup([], { directory });
    await waitFor(() => expect(hook.result.current.discovery.directory).toBe('failed'));
    expect(hook.result.current.discovery.state).toBe('looking');
    act(() => hook.result.current.look());
    expect(hold).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(hook.result.current.discovery.directory).toBe('read'));
    expect(hook.result.current.discovery).toMatchObject({ state: 'none', passkey: 'none', candidates: [] });
    expect(directory).toHaveBeenCalledTimes(2);
  });
});

const at = '2026-12-19T10:00:00.000Z';
const opened = (appliance: string, extra: Partial<PersonalSignInOutcome> = {}) =>
  ({
    appliance,
    host: null,
    kind: 'open',
    enrolled: null,
    backupKey: null,
    ...extra,
  }) as PersonalSignInOutcome;
const signedIn = (appliances: string[], outcomes: PersonalSignInOutcome[], homeBoxes?: string[]) =>
  ({ credentialId: 'cred', list: list(appliances, homeBoxes), outcomes }) as unknown as PersonalSignIn;
const studioSummary: ApplianceSummary = {
  device: 'dev_studio',
  orgId: null,
  name: 'Studio',
  state: 'claimed',
  contentPeerId: STUDIO,
  lastSeenAt: 1_766_000_000,
  revocationsPending: 0,
};

/** Two tabs' stores over one storage: a write in the other tab doesn't tell this one. */
function tabs() {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
  return { here: createHomeAgentLinkStore(storage), other: createHomeAgentLinkStore(storage) };
}

/** Holds the Whombat's reads while `held`: what happens while a pick reads it once more. */
function holdReads(w: FakeAgentWhombat) {
  const session = w.session as unknown as { call: ApplianceSession['call'] };
  const call = session.call;
  let gate: Promise<void> | null = null;
  let open = () => {};
  session.call = (async (...args: Parameters<ApplianceSession['call']>) => {
    if (gate) await gate;
    return call(...args);
  }) as ApplianceSession['call'];
  return {
    hold() {
      gate = new Promise((resolve) => {
        open = resolve;
      });
    },
    release() {
      gate = null;
      open();
    },
  };
}

describe('connecting a Whombat the account names, on a browser that keeps no passkey list', () => {
  async function fresh(connect: HomeAgentLinkProps['connect'], extra: Partial<HomeAgentLinkProps> = {}) {
    const onConnected = vi.fn();
    const directory = vi.fn(async () => [studioSummary]);
    const s = setup([], { directory, ...(connect && { connect }), onConnected, ...extra });
    await waitFor(() => expect(s.hook.result.current.discovery.directory).toBe('read'));
    const candidate = s.hook.result.current.discovery.candidates[0];
    if (!candidate) throw new Error('not listed');
    return { ...s, onConnected, directory, candidate };
  }

  it('offers Connect, touches nothing before the tap, and opens only that Whombat on it', async () => {
    const connect = vi.fn(async () => signedIn([STUDIO], [opened(STUDIO)]));
    const { hook, h, store, hold, onConnected, candidate } = await fresh(connect);
    expect(hook.result.current.discovery).toMatchObject({ state: 'connect', passkey: 'none' });
    expect(candidate).toMatchObject({ id: 'dev_studio', appliance: STUDIO, availability: 'closed' });
    expect(hook.result.current.canConnect(candidate)).toBe(true);
    expect(connect).not.toHaveBeenCalled();
    expect(hold).not.toHaveBeenCalled();
    await act(async () => {
      await hook.result.current.connect(candidate.id);
    });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledWith(
      { app: 'home', integration: [STUDIO], only: [STUDIO] },
      expect.objectContaining({ appliance: STUDIO }),
    );
    expect(onConnected).toHaveBeenCalledWith({ kind: 'connected', appliance: STUDIO, host: null });
    expect(store.get(who)).toEqual({ kind: 'unset' });
    // Picked only once its own session says the person owns it and has a private Chat there.
    const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
    act(() => h.set([studio.source]));
    await waitFor(() => expect(store.get(who)).toMatchObject({ kind: 'chosen', pin: { appliance: STUDIO } }));
  });

  it('picks nothing where its own session says the person is a member, or it has no assistant for Home', async () => {
    for (const w of [
      { box: whombat({ device: 'dev_studio', peer: STUDIO, role: 'member' }), problem: 'not_owner' },
      { box: whombat({ device: 'dev_studio', peer: STUDIO, assistant: null }), problem: 'unsupported' },
    ]) {
      const connect = vi.fn(async () => signedIn([STUDIO], [opened(STUDIO)]));
      const { hook, h, store, candidate } = await fresh(connect);
      await act(async () => {
        await hook.result.current.connect(candidate.id);
      });
      act(() => h.set([w.box.source]));
      await waitFor(() => expect(hook.result.current.problem).toBe(w.problem));
      expect(store.get(who)).toEqual({ kind: 'unset' });
    }
  });

  it('uses nothing of a touch whose own signed list doesn’t name it, names it a home, or opened something else', async () => {
    const cases: [PersonalSignIn, string][] = [
      [signedIn([OFFICE], []), 'not_listed'],
      [signedIn([STUDIO], [], [STUDIO]), 'unexpected'],
      [signedIn([STUDIO], [opened(STUDIO, { homeBox: true })]), 'unexpected'],
      [signedIn([STUDIO, OFFICE], [opened(STUDIO), opened(OFFICE)]), 'unexpected'],
      [signedIn([STUDIO], []), 'failed'],
    ];
    for (const [result, problem] of cases) {
      const connect = vi.fn(async () => result);
      const { hook, h, store, onConnected, candidate } = await fresh(connect);
      await act(async () => {
        await hook.result.current.connect(candidate.id);
      });
      expect(hook.result.current.problem).toBe(problem);
      expect(onConnected).not.toHaveBeenCalled();
      const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
      act(() => h.set([studio.source]));
      await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
      await act(async () => {});
      expect(store.get(who)).toEqual({ kind: 'unset' });
    }
  });

  it('a home this device keeps that the touch opened is never used', async () => {
    let homes: string[] = [];
    const connect = vi.fn(async () => {
      homes = [STUDIO];
      return signedIn([STUDIO], [opened(STUDIO)]);
    });
    const { hook, onConnected, candidate } = await fresh(connect, { homes: () => homes });
    await act(async () => {
      await hook.result.current.connect(candidate.id);
    });
    expect(hook.result.current.problem).toBe('unexpected');
    expect(onConnected).not.toHaveBeenCalled();
  });

  it('no Connect from the account’s list where a kept passkey list doesn’t name it, nor for a home or a list that broke', async () => {
    const connect = vi.fn(async () => signedIn([STUDIO], [opened(STUDIO)]));
    const kept = await fresh(connect, { passkey: () => list([OFFICE]) });
    const studio = kept.hook.result.current.discovery.candidates.find((c) => c.appliance === STUDIO);
    if (!studio) throw new Error('not listed');
    expect(kept.hook.result.current.canConnect(studio)).toBe(false);
    await act(async () => {
      await kept.hook.result.current.connect(studio.id);
    });
    expect(kept.hook.result.current.problem).toBe('not_listed');

    const asHome = setup([], { connect, directory: async () => [studioSummary], homes: () => [STUDIO] });
    await waitFor(() => expect(asHome.hook.result.current.discovery.directory).toBe('read'));
    expect(asHome.hook.result.current.discovery.candidates).toEqual([]);
    expect(asHome.hook.result.current.canConnect(studio)).toBe(false);

    const broke = setup([], {
      connect,
      directory: vi.fn(async (): Promise<readonly ApplianceSummary[]> => {
        throw new Error('unavailable');
      }),
    });
    await waitFor(() => expect(broke.hook.result.current.discovery.directory).toBe('failed'));
    expect(broke.hook.result.current.canConnect(studio)).toBe(false);
    const none = setup([], { connect });
    expect(none.hook.result.current.canConnect(studio)).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('a Whombat connected on the person’s tap is never picked over a newer choice', () => {
  const connectStudio = () => vi.fn(async () => signedIn([STUDIO], [opened(STUDIO)]));

  it('connects only, with pickAfterConnect off: told, and nothing picked', async () => {
    const connect = connectStudio();
    const onConnected = vi.fn();
    const { hook, h, store } = setup([], {
      passkey: () => list([STUDIO]),
      connect,
      onConnected,
      pickAfterConnect: false,
    });
    const id = hook.result.current.discovery.candidates[0]?.id ?? '';
    await act(async () => {
      await hook.result.current.connect(id);
    });
    expect(onConnected).toHaveBeenCalledWith({ kind: 'connected', appliance: STUDIO, host: null });
    const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
    act(() => h.set([studio.source]));
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
    await act(async () => {});
    expect(store.get(who)).toEqual({ kind: 'unset' });
    expect(hook.result.current.problem).toBeNull();
  });

  it('on the device: a choice changed in another tab since the tap stays', async () => {
    const { here, other } = tabs();
    const connect = connectStudio();
    const { hook, h } = setup([], { passkey: () => list([STUDIO]), connect }, here);
    const id = hook.result.current.discovery.candidates[0]?.id ?? '';
    await act(async () => {
      await hook.result.current.connect(id);
    });
    other.put(who, { kind: 'off', at });
    const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
    act(() => h.set([studio.source]));
    await waitFor(() => expect(hook.result.current.problem).toBe('changed'));
    expect(here.get(who)).toEqual({ kind: 'off', at });
  });

  it('on the device: the person’s own pick since the tap stays', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const connect = connectStudio();
    const { hook, h, store } = setup([office.source], { passkey: () => list([STUDIO]), connect });
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
    const id = hook.result.current.discovery.candidates.find((c) => c.appliance === STUDIO)?.id ?? '';
    await act(async () => {
      await hook.result.current.connect(id);
    });
    await act(async () => {
      expect(await hook.result.current.choose('dev_office')).toBe(true);
    });
    const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
    act(() => h.set([office.source, studio.source]));
    await waitFor(() =>
      expect(hook.result.current.discovery.candidates.every((c) => c.availability === 'ready')).toBe(true),
    );
    await act(async () => {});
    expect(store.get(who)).toMatchObject({ kind: 'chosen', pin: { appliance: OFFICE } });
    expect(hook.result.current.problem).toBeNull();
  });

  it('on the device: a choice changed in another tab while a pick reads the Whombat again stays', async () => {
    const { here, other } = tabs();
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const { hook } = setup([office.source], {}, here);
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
    const reads = holdReads(office);
    reads.hold();
    let going: Promise<boolean> = Promise.resolve(false);
    act(() => {
      going = hook.result.current.choose('dev_office');
    });
    other.put(who, { kind: 'off', at });
    let kept = true;
    await act(async () => {
      reads.release();
      kept = await going;
    });
    expect(kept).toBe(false);
    expect(hook.result.current.problem).toBe('changed');
    expect(here.get(who)).toEqual({ kind: 'off', at });
  });
});

describe('a Whombat this app is let in at, away or a member’s', () => {
  it('shows it as away, then as a member’s once the app learns it, and never offers to connect it', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE, status: 'closed' });
    // Away at first load: the app doesn't know whose it is yet.
    const away: HaWhombatSource = { ...office.source, owner: false, peer: OFFICE, enrolled: true };
    const connect = vi.fn();
    const { h, hook } = setup([away], { passkey: () => list([OFFICE]), connect });
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('unreachable'));
    const [candidate] = hook.result.current.discovery.candidates;
    expect(candidate).toMatchObject({ id: 'dev_office', appliance: OFFICE, availability: 'unreachable' });
    if (candidate) expect(hook.result.current.canConnect(candidate)).toBe(false);
    // Only the role changes, nothing about its session: discovery hears it all the same.
    act(() => h.set([{ ...away, member: true }]));
    await waitFor(() =>
      expect(hook.result.current.discovery.candidates.map((c) => c.availability)).toEqual(['not_owner']),
    );
    await act(async () => hook.result.current.connect('dev_office'));
    expect(connect).not.toHaveBeenCalled();
    expect(office.calls).toEqual([]);
  });
});
