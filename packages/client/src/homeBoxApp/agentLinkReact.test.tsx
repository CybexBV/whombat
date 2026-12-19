// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { HaWhombatSource } from '../homeBox/v2/whombat';
import type { ApplianceSummary } from '../managed/control';
import { PasskeyCancelled } from '../managed/passkeys';
import type { PersonalSignIn } from '../managed/personal-passkeys';
import { HOME_AGENT_FIRST_RIGHTS, memoryHomeAgentLinkStore } from './agentLink';
import { type HomeAgentLinkProps, useHomeAgentLink } from './agentLinkReact';
import { LINDEN, OFFICE, STUDIO, whombat } from './fakeAgentWhombats';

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

function setup(sources: HaWhombatSource[], extra: Partial<HomeAgentLinkProps> = {}) {
  const h = hub(sources);
  const store = memoryHomeAgentLinkStore();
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
