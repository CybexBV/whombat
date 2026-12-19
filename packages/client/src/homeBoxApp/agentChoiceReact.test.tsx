// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import { HOME_ASSISTANT_CHOICE_MINOR } from '@whombat/home-api/v2';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { HaWhombatSource } from '../homeBox/v2/whombat';
import type { PersonalSignIn } from '../managed/personal-passkeys';
import type { ApplianceSession } from '../session/types';
import type { HomeAgentChoiceConnection } from './agentChoice';
import { createFakeAssistantChoiceBox } from './agentChoiceFake';
import { homeAskGate } from './agentDiscovery';
import {
  HOME_AGENT_FIRST_RIGHTS,
  type HomeAgentLinkKey,
  type HomeAgentLinkStore,
  memoryHomeAgentLinkStore,
} from './agentLink';
import { type HomeAgentLinkProps, useHomeAgentLink } from './agentLinkReact';
import { type FakeAgentWhombat, LINDEN, OFFICE, STUDIO, whombat } from './fakeAgentWhombats';

const MARA = 'hp_maraokaforaaaaaa';
const SAM = 'hp_samwillowsaaaaaa';
const mara = { home: LINDEN, person: MARA };
const sam = { home: LINDEN, person: SAM };
const list = (appliances: string[]) =>
  ({
    record: { appliances, credentialId: 'cred', revision: 1 },
    places: [],
  }) as unknown as PersonalPasskeyList;
const officePin = {
  device: 'dev_office',
  appliance: OFFICE,
  account: 'acc_mara',
  assistant: 'prn_dusty',
  name: 'Office',
  assistantName: 'Dusty',
};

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

/** Holds the Whombat's reads until released: what happens while a pick reads it once more. */
function holdReads(w: FakeAgentWhombat) {
  const session = w.session as unknown as { call: ApplianceSession['call'] };
  const call = session.call;
  let open = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  session.call = (async (...args: Parameters<ApplianceSession['call']>) => {
    await gate;
    return call(...args);
  }) as ApplianceSession['call'];
  return { release: () => open() };
}

function mount(input: {
  connection?: HomeAgentChoiceConnection;
  sources?: HaWhombatSource[];
  store?: HomeAgentLinkStore;
  extra?: Partial<HomeAgentLinkProps>;
  who?: HomeAgentLinkKey;
}) {
  const h = hub(input.sources ?? []);
  const store = input.store ?? memoryHomeAgentLinkStore();
  const hook = renderHook(
    (p: { who: HomeAgentLinkKey }) =>
      useHomeAgentLink({
        who: p.who,
        store,
        connection: input.connection ?? null,
        sources: h.sources,
        subscribe: h.subscribe,
        ...input.extra,
      }),
    { initialProps: { who: input.who ?? mara } },
  );
  return { h, store, hook };
}

describe('the choice follows its owner between the website and the phone', () => {
  it('picks on the website, shows on the phone, and switches off on the phone for the website too', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const web = mount({ connection: box.device({ person: MARA }).connection, sources: [office.source] });
    const phone = mount({
      connection: box.device({ person: MARA }).connection,
      extra: { passkey: () => list([OFFICE]), known: () => true },
    });
    await waitFor(() => expect(web.hook.result.current.sync).toBe('home'));
    expect(web.hook.result.current.resolved).toEqual({ kind: 'manual', skipped: false });
    await waitFor(() => expect(web.hook.result.current.discovery.state).toBe('found'));
    let kept = false;
    await act(async () => {
      kept = await web.hook.result.current.choose('dev_office');
    });
    expect(kept).toBe(true);
    expect(box.choices.held(MARA).choice).toMatchObject({ kind: 'chosen', rights: HOME_AGENT_FIRST_RIGHTS });
    // The device's own store isn't where it went.
    expect(web.store.get(mara)).toEqual({ kind: 'unset' });
    // The phone holds no session with the Whombat: it shows it as one to connect, by its exact PeerId.
    await waitFor(() =>
      expect(phone.hook.result.current.resolved).toMatchObject({
        kind: 'closed',
        candidate: { appliance: OFFICE },
      }),
    );
    act(() => phone.hook.result.current.off());
    await waitFor(() => expect(web.hook.result.current.resolved).toEqual({ kind: 'off' }));
    expect(homeAskGate(web.hook.result.current.resolved).hidden).toBe(true);
    expect(phone.store.get(mara)).toEqual({ kind: 'unset' });
  });

  it('allows nothing while the Home box hasn’t answered, and never falls back to the device’s choice', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const device = box.device({ person: MARA });
    device.close();
    const store = memoryHomeAgentLinkStore();
    store.put(mara, { kind: 'skipped', at: '2026-12-19T10:00:00.000Z' });
    const { hook } = mount({ connection: device.connection, store });
    expect(hook.result.current.sync).toBe('waiting');
    expect(hook.result.current.link).toBeNull();
    expect(homeAskGate(hook.result.current.resolved)).toMatchObject({ blocked: 'waiting', only: null });
    act(() => hook.result.current.off());
    expect(hook.result.current.problem).toBe('offline');
    expect(store.get(mara).kind).toBe('skipped');
    expect(box.choices.held(MARA).revision).toBeNull();
    act(() => device.open());
    await waitFor(() => expect(hook.result.current.sync).toBe('home'));
  });

  it('keeps a member’s choice, and anyone’s on an older Home box, on the device as before', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    for (const device of [
      box.device({ person: MARA, minor: HOME_ASSISTANT_CHOICE_MINOR - 1 }),
      box.device({ person: MARA, role: 'member' }),
    ]) {
      const { hook, store } = mount({ connection: device.connection });
      await waitFor(() => expect(hook.result.current.sync).toBe('device'));
      act(() => hook.result.current.off());
      expect(store.get(mara)).toMatchObject({ kind: 'off' });
      expect(device.calls).toEqual([]);
    }
    expect(box.choices.held(MARA).revision).toBeNull();
  });

  it('never writes over a change made elsewhere since the person looked, and shows it', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    box.choices.answer(
      { person: MARA, role: 'owner' },
      {
        action: 'set',
        revision: null,
        choice: { kind: 'chosen', pin: officePin, rights: HOME_AGENT_FIRST_RIGHTS },
      },
      HOME_ASSISTANT_CHOICE_MINOR,
    );
    const { hook } = mount({ connection: box.device({ person: MARA }).connection });
    await waitFor(() => expect(hook.result.current.link?.kind).toBe('chosen'));
    // Another device switches it off, and this one hasn't heard.
    box.choices.answer(
      { person: MARA, role: 'owner' },
      { action: 'set', revision: box.choices.held(MARA).revision, choice: { kind: 'off' } },
      HOME_ASSISTANT_CHOICE_MINOR,
    );
    act(() => hook.result.current.setRight('control', true));
    await waitFor(() => expect(hook.result.current.problem).toBe('changed'));
    expect(hook.result.current.link?.kind).toBe('off');
    expect(box.choices.held(MARA).choice.kind).toBe('off');
  });

  it('continues to hide Ask if the Home box refuses to save the device’s Off on upgrade', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const answer = box.choices.answer;
    vi.spyOn(box.choices, 'answer').mockImplementation((asker, input, minor) =>
      (input as { action: string }).action === 'set'
        ? { ok: false, error: { code: 'not_allowed', need: 'admin' } }
        : answer(asker, input, minor),
    );
    const store = memoryHomeAgentLinkStore();
    store.put(mara, { kind: 'off', at: null });
    const device = box.device({ person: MARA });
    const { hook } = mount({ connection: device.connection, store });
    await waitFor(() => expect(device.calls).toContain('assistant.choice:set'));
    expect(box.choices.held(MARA).revision).toBeNull();
    expect(hook.result.current.resolved).toEqual({ kind: 'off' });
    expect(homeAskGate(hook.result.current.resolved).hidden).toBe(true);
  });

  it('carries the device’s choice to the Home box the first time it keeps it, but not a skip', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const store = memoryHomeAgentLinkStore();
    store.put(mara, {
      kind: 'chosen',
      pin: officePin,
      rights: { read: true, suggest: true, control: true },
      at: '2026-12-19T09:00:00.000Z',
    });
    store.put(sam, { kind: 'skipped', at: '2026-12-19T09:00:00.000Z' });
    const { hook } = mount({ connection: box.device({ person: MARA }).connection, store });
    await waitFor(() => expect(box.choices.held(MARA).choice.kind).toBe('chosen'));
    await waitFor(() =>
      expect(hook.result.current.link).toMatchObject({ kind: 'chosen', rights: { control: true } }),
    );
    const skipped = mount({ connection: box.device({ person: SAM }).connection, store, who: sam });
    await waitFor(() => expect(skipped.hook.result.current.sync).toBe('home'));
    expect(skipped.hook.result.current.link).toEqual({ kind: 'unset' });
    expect(box.choices.held(SAM).revision).toBeNull();
  });

  it('checks the choice on the Home box at the moment Home goes on', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const { hook } = mount({ connection: box.device({ person: MARA }).connection, sources: [office.source] });
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
    await act(async () => {
      await hook.result.current.choose('dev_office');
    });
    const target = { device: 'dev_office', appliance: OFFICE, account: 'acc_mara', assistant: 'prn_dusty' };
    const share = await hook.result.current.check(target, { topic: 'device' });
    expect(share).toMatchObject({ ok: true, where: 'home' });
    if (!share.ok) throw new Error('refused');
    expect(await hook.result.current.check(target, { apply: 'control' }, share.revision)).toEqual({
      ok: false,
      why: 'right',
    });
    box.choices.answer(
      { person: MARA, role: 'owner' },
      { action: 'set', revision: box.choices.held(MARA).revision, choice: { kind: 'off' } },
      HOME_ASSISTANT_CHOICE_MINOR,
    );
    expect(await hook.result.current.check(target, { apply: 'rule' }, share.revision)).toEqual({
      ok: false,
      why: 'off',
    });
  });
});

describe('picking and connecting stay with the person and the assistant they were for', () => {
  it('a switch to another assistant at the same Whombat doesn’t carry the right to set things', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const { hook, h } = mount({
      connection: box.device({ person: MARA }).connection,
      sources: [office.source],
    });
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
    await act(async () => {
      await hook.result.current.choose('dev_office');
    });
    act(() => hook.result.current.setRight('control', true));
    await waitFor(() => expect(box.choices.held(MARA).choice).toMatchObject({ rights: { control: true } }));
    // The same Whombat and account, now with another assistant in the person's private Chat.
    const again = whombat({ device: 'dev_office', peer: OFFICE, assistant: 'prn_rufus' });
    act(() => h.set([again.source]));
    await waitFor(() => expect(hook.result.current.resolved?.kind).toBe('changed'));
    await waitFor(() =>
      expect(hook.result.current.discovery.candidates[0]?.pin?.assistant).toBe('prn_rufus'),
    );
    await act(async () => {
      await hook.result.current.choose('dev_office');
    });
    expect(box.choices.held(MARA).choice).toMatchObject({
      kind: 'chosen',
      pin: { assistant: 'prn_rufus' },
      rights: { read: true, suggest: true, control: false },
    });
  });

  it('the same on the device alone', async () => {
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const { hook, h, store } = mount({ sources: [office.source] });
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
    await act(async () => {
      await hook.result.current.choose('dev_office');
    });
    act(() => hook.result.current.setRight('control', true));
    const again = whombat({ device: 'dev_office', peer: OFFICE, assistant: 'prn_rufus' });
    act(() => h.set([again.source]));
    await waitFor(() =>
      expect(hook.result.current.discovery.candidates[0]?.pin?.assistant).toBe('prn_rufus'),
    );
    await act(async () => {
      await hook.result.current.choose('dev_office');
    });
    expect(store.get(mara)).toMatchObject({ rights: { control: false }, pin: { assistant: 'prn_rufus' } });
  });

  it('a connect that ends after the person changed picks nothing for anyone', async () => {
    let finish: (value: PersonalSignIn) => void = () => {};
    const connect = vi.fn(
      () =>
        new Promise<PersonalSignIn>((resolve) => {
          finish = resolve;
        }),
    );
    const onConnected = vi.fn();
    const { hook, h, store } = mount({ extra: { passkey: () => list([STUDIO]), connect, onConnected } });
    const id = hook.result.current.discovery.candidates[0]?.id ?? '';
    let going: Promise<void> = Promise.resolve();
    act(() => {
      going = hook.result.current.connect(id);
    });
    hook.rerender({ who: sam });
    await act(async () => {
      finish({
        credentialId: 'cred',
        list: list([STUDIO]),
        outcomes: [{ appliance: STUDIO, host: null, kind: 'open', enrolled: null, backupKey: null }],
      } as unknown as PersonalSignIn);
      await going;
    });
    const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
    act(() => h.set([studio.source]));
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
    await act(async () => {});
    expect(store.get(sam)).toEqual({ kind: 'unset' });
    expect(store.get(mara)).toEqual({ kind: 'unset' });
    expect(onConnected).not.toHaveBeenCalled();
  });

  it('a Whombat connected on the person’s tap isn’t picked over a choice changed elsewhere meanwhile', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const connect = vi.fn(
      async () =>
        ({
          credentialId: 'cred',
          list: list([STUDIO]),
          outcomes: [{ appliance: STUDIO, host: null, kind: 'open', enrolled: null, backupKey: null }],
        }) as unknown as PersonalSignIn,
    );
    const web = box.device({ person: MARA });
    const phone = box.device({ person: MARA });
    const { hook, h } = mount({
      connection: web.connection,
      extra: { passkey: () => list([STUDIO]), connect },
    });
    await waitFor(() => expect(hook.result.current.sync).toBe('home'));
    const id = hook.result.current.discovery.candidates[0]?.id ?? '';
    await act(async () => {
      await hook.result.current.connect(id);
    });
    // The phone switches the assistant off before the Whombat reads ready here.
    const off = mount({ connection: phone.connection });
    await waitFor(() => expect(off.hook.result.current.sync).toBe('home'));
    act(() => off.hook.result.current.off());
    await waitFor(() => expect(hook.result.current.link?.kind).toBe('off'));
    const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
    act(() => h.set([studio.source]));
    await waitFor(() => expect(hook.result.current.problem).toBe('changed'));
    expect(box.choices.held(MARA).choice.kind).toBe('off');
  });

  it('a pick never writes over a choice changed on another device while it read the Whombat again', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const { hook } = mount({ connection: box.device({ person: MARA }).connection, sources: [office.source] });
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
    const reads = holdReads(office);
    let going: Promise<boolean> = Promise.resolve(false);
    act(() => {
      going = hook.result.current.choose('dev_office');
    });
    // The phone switches the assistant off, and this page hears it, before the read again ends.
    const phone = mount({ connection: box.device({ person: MARA }).connection });
    await waitFor(() => expect(phone.hook.result.current.sync).toBe('home'));
    act(() => phone.hook.result.current.off());
    await waitFor(() => expect(hook.result.current.link?.kind).toBe('off'));
    let kept = true;
    await act(async () => {
      reads.release();
      kept = await going;
    });
    expect(kept).toBe(false);
    expect(hook.result.current.problem).toBe('changed');
    expect(box.choices.held(MARA).choice.kind).toBe('off');
  });

  it('connects only on the Home box too, with pickAfterConnect off', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const connect = vi.fn(
      async () =>
        ({
          credentialId: 'cred',
          list: list([STUDIO]),
          outcomes: [{ appliance: STUDIO, host: null, kind: 'open', enrolled: null, backupKey: null }],
        }) as unknown as PersonalSignIn,
    );
    const onConnected = vi.fn();
    const { hook, h } = mount({
      connection: box.device({ person: MARA }).connection,
      extra: { passkey: () => list([STUDIO]), connect, onConnected, pickAfterConnect: false },
    });
    await waitFor(() => expect(hook.result.current.sync).toBe('home'));
    const id = hook.result.current.discovery.candidates[0]?.id ?? '';
    await act(async () => {
      await hook.result.current.connect(id);
    });
    expect(onConnected).toHaveBeenCalledTimes(1);
    const studio = whombat({ device: 'dev_studio', peer: STUDIO, name: 'Studio' });
    act(() => h.set([studio.source]));
    await waitFor(() => expect(hook.result.current.discovery.state).toBe('found'));
    await act(async () => {});
    expect(box.choices.held(MARA).revision).toBeNull();
    expect(hook.result.current.link).toEqual({ kind: 'unset' });
  });
});
