// @vitest-environment jsdom
/** What the screens get: who can be asked, the list before the yes, how it went, and what may never be near them. */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { type ConnectionsSetupInput, HOME_API, type TypedLogin } from '@whombat/home-api/v2';
import { PEOPLE } from '@whombat/home-api/v2/examples';
import { HOME_CONNECTOR_HELP_MINOR } from '@whombat/protocol/session';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { homeAppApi } from './api';
import { BRING_PASSKEY_PAGE } from './bringAlong';
import { type BringProps, useBringAlong, useBringForConnector, useBringLater } from './bringAlongReact';
import type { SourcesHere } from './connectionsSetupReact';
import { createFakeHomeApp, type FakeHomeAppOptions } from './fake';
import { createFakeTouch, type FakeBringConnection, FAKE_BRING_CONNECTIONS as HAS } from './fakeBringAlong';
import { FAKE_SOURCE_SECRETS } from './fakeConnections';
import {
  createFakeBringDemo,
  createFakeHomeWhombat,
  type FakeBringStory,
  type FakeHomeWhombatOptions,
} from './fakeHomeWhombat';
import { makeHomeBoxQueryClient } from './reactBase';

afterEach(cleanup);

function setup(
  options: {
    home?: FakeHomeAppOptions;
    whombat?: FakeHomeWhombatOptions;
    has?: readonly FakeBringConnection[];
  } = {},
) {
  const box = createFakeHomeApp({ empty: true, ...options.home });
  const whombat = createFakeHomeWhombat({
    device: 'dev_office',
    name: 'Office',
    bring: { connections: options.has ?? [HAS.protect, HAS.esphome, HAS.victron] },
    ...options.whombat,
  });
  const app = homeAppApi(() => box.session);
  const state = box.connection.state();
  const here = {
    box: box.box,
    app,
    connection: box.connection,
    state,
    role: state.phase === 'open' ? state.you.role : null,
  } as SourcesHere;
  const qc = makeHomeBoxQueryClient();
  const touch = createFakeTouch();
  const props: BringProps = {
    here,
    homeName: 'Linden Lane',
    sources: [whombat.source],
    endpoint: whombat.endpoint,
    passkeys: { platform: touch.platform },
    locale: 'en',
  };
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const choose = async (bring?: { on: boolean; handled: string[] }) => {
    const { revision } = await app.call('assistant.choice', { action: 'read' });
    await app.call('assistant.choice', {
      action: 'set',
      revision,
      choice: {
        kind: 'chosen',
        pin: {
          device: 'dev_office',
          appliance: whombat.source.peer as string,
          account: 'acc_mara',
          assistant: 'prn_dusty',
          name: 'Office',
          assistantName: 'Dusty',
        },
        rights: { read: true, suggest: true, control: false },
        ...(bring && { bring }),
      },
    });
    return true;
  };
  const cached = () =>
    JSON.stringify(
      qc
        .getQueryCache()
        .getAll()
        .map((q) => [q.queryKey, q.state.data]),
    );
  return { box, whombat, app, props, wrapper, touch, choose, cached };
}

describe('who can be asked', () => {
  const access = async (options: Parameters<typeof setup>[0], over: Partial<BringProps> = {}) => {
    const s = setup(options);
    const { result } = renderHook(() => useBringAlong({ ...s.props, ...over, device: 'dev_office' }), {
      wrapper: s.wrapper,
    });
    await waitFor(() => expect(result.current.access).not.toBe('checking'));
    // Only two sides that both speak it are asked anything about it.
    if (result.current.access !== 'ready') expect(s.whombat.calls).toEqual([]);
    return result.current.access;
  };

  it('needs Home 2.62, a Whombat of the person’s own at session minor 145, and Home’s owner', async () => {
    expect(await access({})).toBe('ready');
    expect(await access({ home: { minor: 61 } })).toBe('older_home');
    expect(await access({ home: { minor: 45 } })).toBe('older_home');
    expect(await access({ whombat: { minor: HOME_CONNECTOR_HELP_MINOR - 1 } })).toBe('older_whombat');
    expect(await access({ whombat: { role: 'member' } })).toBe('none');
    expect(await access({}, { endpoint: null })).toBe('none');
    // A phone's Home app holds no session with a Whombat.
    expect(await access({}, { sources: [] })).toBe('none');
    expect(await access({ home: { as: 'admin' } })).toBe('owner');
    expect(HOME_API.minor).toBeGreaterThanOrEqual(62);
  });
});

describe('the page where a Whombat is chosen', () => {
  it('lists what comes, takes one yes and one touch, and says how each went', async () => {
    const s = setup();
    const { result } = renderHook(() => useBringAlong({ ...s.props, device: 'dev_office' }), {
      wrapper: s.wrapper,
    });
    await waitFor(() => expect(result.current.list).toHaveLength(3));
    expect(result.current.list.map((g) => [g.title, g.line, g.is, g.picked, g.directory])).toEqual([
      ['UniFi Protect', result.current.w.login.shared, 'comes', true, 'c-unifi-protect'],
      ['ESPHome, 3 devices', result.current.w.login.own, 'comes', true, 'esphome'],
      ['Victron Energy', result.current.w.login.none, 'comes', true, 'c-victron'],
    ]);
    act(() => result.current.list[1]?.pick(false));
    expect(result.current.list[1]?.picked).toBe(false);
    act(() => {
      expect(result.current.start({ on: true, first: () => s.choose() })).toBe(true);
    });
    expect(result.current.busy).toBe(true);
    await waitFor(() => expect(result.current.phase).toBe('done'));
    expect(s.touch.asked).toHaveLength(1);
    expect(result.current.rows.map((r) => [r.name, r.is, r.tone, r.undo?.can])).toEqual([
      ['UniFi Protect', 'Connected', 'good', true],
      ['Victron Energy', 'Connected', 'good', true],
    ]);
    expect(result.current.rows[0]?.line).toMatch(/^3 cameras/);
    expect(result.current.done).toMatch(/^2 connections/);
    // What wasn't ticked stays behind, and the page reads the home again.
    await waitFor(() =>
      expect(result.current.list.map((g) => [g.is, g.handled, g.picked])).toEqual([
        ['here', true, false],
        ['comes', true, false],
        ['here', true, false],
      ]),
    );
    await waitFor(() => expect(result.current.on).toBe(true));
    act(() => result.current.setOn(false));
    await waitFor(() => expect(result.current.on).toBe(false));
    act(() => result.current.undoAll());
    await waitFor(() => expect(result.current.rows.map((r) => r.is)).toEqual(['Undone', 'Undone']));
    act(() => result.current.close());
    expect(result.current.rows).toEqual([]);
  });

  it('keeps no login, seal, ticket or touch in a cache, storage or address', async () => {
    const s = setup({ has: Object.values(HAS), home: { sources: { connections: 'seeded' } } });
    const seen: string[] = [];
    const { invoke } = s.whombat.session;
    s.whombat.session.invoke = async (op, input, options) => {
      const out = await invoke(op, input, options);
      const { input: asked } = input as {
        input: { ticket?: string; touch?: { response: { signature: string } } };
      };
      if (asked.ticket) seen.push(asked.ticket);
      if (asked.touch) seen.push(asked.touch.response.signature);
      const items = (out.body as { output?: { items?: { login?: { sealed: string; enc: string } }[] } })
        .output?.items;
      for (const i of items ?? []) if (i.login) seen.push(i.login.sealed, i.login.enc);
      return out;
    };
    const shown: string[] = [];
    const { result } = renderHook(
      () => {
        const hook = useBringAlong({ ...s.props, device: 'dev_office' });
        shown.push(JSON.stringify(hook));
        return hook;
      },
      { wrapper: s.wrapper },
    );
    await waitFor(() => expect(result.current.list.some((g) => g.picked)).toBe(true));
    act(() => void result.current.start());
    await waitFor(() => expect(result.current.phase).toBe('done'));
    const logins = Object.values(HAS).flatMap((c) => Object.values(c.logins as Record<string, TypedLogin>));
    const secrets = logins.map((l) => (l.kind === 'account' ? l.password : 'key' in l ? l.key : ''));
    expect(seen.length).toBeGreaterThan(6);
    const places = [
      s.cached(),
      shown.join('\n'),
      JSON.stringify({ ...localStorage, ...sessionStorage }),
      location.href,
    ];
    for (const one of [...secrets, ...seen])
      for (const place of places) expect(place.includes(one)).toBe(false);
  });

  it('goes on when the page is left, and the next page finds it', async () => {
    const s = setup({ has: [HAS.protect] });
    const page = () =>
      renderHook(() => useBringAlong({ ...s.props, device: 'dev_office' }), { wrapper: s.wrapper });
    const first = page();
    await waitFor(() => expect(first.result.current.list).toHaveLength(1));
    act(() => void first.result.current.start());
    first.unmount();
    const second = page();
    await waitFor(() => expect(second.result.current.rows).toMatchObject([{ is: 'Connected' }]));
  });

  it('shows a button for the touch once the prompt was dismissed', async () => {
    const s = setup({ has: [HAS.protect] });
    const { result } = renderHook(() => useBringAlong({ ...s.props, device: 'dev_office' }), {
      wrapper: s.wrapper,
    });
    await waitFor(() => expect(result.current.list).toHaveLength(1));
    s.touch.dismissNext();
    act(() => void result.current.start());
    await waitFor(() =>
      expect(result.current).toMatchObject({ phase: 'touch', prompt: false, problem: null }),
    );
    act(() => result.current.touch());
    await waitFor(() => expect(result.current.done).toMatch(/^1 connection/));
  });
});

describe('one connector’s page', () => {
  it('offers the connection the Whombat has, by name and model, and brings only that', async () => {
    const s = setup();
    const { result } = renderHook(() => useBringForConnector({ ...s.props, family: 'c-unifi-protect' }), {
      wrapper: s.wrapper,
    });
    await waitFor(() => expect(result.current.offers).toHaveLength(1));
    expect(result.current.offers[0]).toMatchObject({
      whombat: { name: 'Office' },
      line: 'UniFi Protect, UNVR Pro. Home can use that connection.',
      detail: result.current.w.known.shared,
    });
    act(() => result.current.offers[0]?.use?.start());
    await waitFor(() => expect(result.current.rows).toMatchObject([{ is: 'Connected' }]));
    await waitFor(() => expect(result.current.offers).toEqual([]));
    const { single, connections } = await (await import('./bringAlong')).readBringHome(s.app);
    expect([connections.length, single.length]).toEqual([1, 0]);
  });

  it('asks the Whombat nothing on a page of something it can’t bring', async () => {
    const s = setup();
    const { result } = renderHook(() => useBringForConnector({ ...s.props, family: 'c-shelly' }), {
      wrapper: s.wrapper,
    });
    expect(result.current).toMatchObject({ reading: false, offers: [], renews: [] });
    expect(s.whombat.calls).toEqual([]);
  });

  it.each([undefined, BRING_PASSKEY_PAGE])(
    'leads to a passkey where there is none yet (%s)',
    async (path) => {
      const s = setup({
        has: [HAS.protect],
        home: { sources: { connections: 'seeded' } },
        whombat: { bring: { connections: [HAS.protect], passkeys: [] } },
      });
      const { connections } = await (await import('./bringAlong')).readBringHome(s.app);
      const lost = connections.find((c) => c.address === '192.168.4.2')?.connection as string;
      s.box.connectionBecame(lost, { state: 'auth' });
      const passkeys = { ...s.props.passkeys, ...(path && { page: path }) };
      const { result } = renderHook(
        () => useBringForConnector({ ...s.props, passkeys, family: 'c-unifi-protect' }),
        { wrapper: s.wrapper },
      );
      await waitFor(() => expect(result.current.renews).toHaveLength(1));
      act(() => result.current.renews[0]?.start());
      await waitFor(() => expect(result.current.rows).toHaveLength(1));
      await waitFor(() => expect(result.current.rows[0]).toMatchObject({ is: 'One step left', again: true }));
      expect(result.current.rows[0]?.line).toBe(result.current.w.step.passkey);
      expect(result.current.rows[0]?.way).toEqual(
        path ? { to: 'passkey', device: 'dev_office', path, text: 'Add a passkey' } : null,
      );
      // Added in the meantime: the same row goes on.
      s.whombat.bring?.addPasskey();
      act(() => result.current.again());
      await waitFor(() => expect(result.current.rows[0]).toMatchObject({ is: 'Connected' }));
    },
  );

  it('says what is needed first instead of a button that can’t work', async () => {
    const s = setup({ has: [HAS.frigate] });
    const { result } = renderHook(() => useBringForConnector({ ...s.props, family: 'c-frigate' }), {
      wrapper: s.wrapper,
    });
    await waitFor(() => expect(result.current.offers).toHaveLength(1));
    expect(result.current.offers[0]).toMatchObject({ use: null, detail: result.current.w.step.broker });
  });

  it('takes the login again for a connection that lost its own', async () => {
    const s = setup({ has: [HAS.protect], home: { sources: { connections: 'seeded' } } });
    const { connections } = await (await import('./bringAlong')).readBringHome(s.app);
    const lost = connections.find((c) => c.address === '192.168.4.2')?.connection as string;
    s.box.connectionBecame(lost, { state: 'auth' });
    const { result } = renderHook(
      () => useBringForConnector({ ...s.props, family: 'c-unifi-protect', connection: lost }),
      { wrapper: s.wrapper },
    );
    await waitFor(() => expect(result.current.renews).toMatchObject([{ connection: lost }]));
    expect(result.current.offers).toEqual([]);
    act(() => result.current.renews[0]?.start());
    await waitFor(() => expect(result.current.rows).toMatchObject([{ is: 'Connected', undo: null }]));
    await waitFor(() => expect(result.current.renews).toEqual([]));
  });
});

describe('when Home opens later', () => {
  const later = (s: ReturnType<typeof setup>) =>
    renderHook(() => useBringLater(s.props), { wrapper: s.wrapper });

  it('says what came by itself with Undo, and offers what takes a login', async () => {
    const s = setup();
    await s.choose({ on: true, handled: ['con_esphome'] });
    const { result } = later(s);
    await waitFor(() => expect(result.current.came).not.toBe(null));
    expect(result.current.came?.text).toBe('Victron Energy came along from your Whombat.');
    expect(result.current.offer).toMatchObject({
      text: 'Your Whombat now also uses UniFi Protect. Use it in Home too?',
      way: null,
    });
    expect(s.touch.asked).toEqual([]);
    act(() => result.current.came?.undo());
    await waitFor(() => expect(result.current.came?.rows[0]?.is).toBe('Undone'));
    act(() => result.current.offer?.start());
    await waitFor(() => expect(result.current.offer).toBe(null));
    expect(s.touch.asked).toHaveLength(1);
    // The notice itself says how that went, apart from what came by itself.
    await waitFor(() =>
      expect(result.current.went?.rows).toMatchObject([{ name: 'UniFi Protect', is: 'Connected' }]),
    );
    expect(result.current.came?.rows).toHaveLength(1);
    act(() => result.current.went?.close());
    expect(result.current.went).toBe(null);
  });

  it.each([
    ['nothing is new', { on: true, handled: ['con_unifi-protect', 'con_esphome', 'con_victron'] }, 1],
    ['it is switched off', { on: false, handled: [] }, 0],
  ])('is quiet when %s', async (_why, bring, asked) => {
    const s = setup();
    await s.choose(bring);
    const { result } = later(s);
    await waitFor(() => expect(s.cached()).toContain(`"bring":{"on":${bring.on}`));
    await act(async () => {
      await new Promise((done) => setTimeout(done, 50));
    });
    // The Whombat tries every connection it has when it is asked, so it is asked once at most.
    expect(s.whombat.calls.filter((c) => c === 'bring.candidates')).toHaveLength(asked);
    expect(result.current).toMatchObject({ came: null, offer: null, problem: null });
  });
});

describe('the demos’ stories', () => {
  const open = (story: FakeBringStory) => {
    const box = createFakeHomeApp({
      empty: story === 'later',
      ...(story === 'renew' && { sources: { connections: 'seeded' as const } }),
    });
    const demo = createFakeBringDemo(box, story, { device: 'dev_office', name: 'Office' });
    const state = box.connection.state();
    const here = {
      box: box.box,
      app: homeAppApi(() => box.session),
      connection: box.connection,
      state,
      role: 'owner',
    } as SourcesHere;
    const { sources, endpoint, passkeys } = demo;
    const props: BringProps = { here, homeName: 'Linden Lane', sources, endpoint, passkeys, locale: 'nl' };
    const qc = makeHomeBoxQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    return { props, wrapper };
  };

  it('show each of the states a screen has to draw', async () => {
    const chosen = open('nopasskey');
    const page = renderHook(() => useBringAlong({ ...chosen.props, device: 'dev_office' }), chosen);
    // Linden Lane has its GX and charger already, and no broker for Frigate's events.
    await waitFor(() => expect(page.result.current.list).toHaveLength(5));
    expect(new Set(page.result.current.list.map((g) => g.is))).toEqual(new Set(['comes', 'here', 'step']));
    act(() => void page.result.current.start());
    await waitFor(() =>
      expect(page.result.current.done).toBe('Er is nu niets meegegaan. Bij 2 moet jij nog iets doen.'),
    );
    expect(page.result.current.rows[0]).toMatchObject({ tone: 'step', way: null, again: true });

    const older = open('older');
    const update = renderHook(() => useBringAlong({ ...older.props, device: 'dev_office' }), older);
    await waitFor(() => expect(update.result.current.access).toBe('older_whombat'));

    const later = open('later');
    const notice = renderHook(() => useBringLater(later.props), later);
    await waitFor(() => expect(notice.result.current.came?.text).toMatch(/zijn meegegaan van je Whombat\.$/));
    expect(notice.result.current.offer?.text).toMatch(/^Je Whombat gebruikt nu ook/);

    const renew = open('renew');
    const cameras = renderHook(
      () => useBringForConnector({ ...renew.props, family: 'c-unifi-protect' }),
      renew,
    );
    await waitFor(() => expect(cameras.result.current.renews).toHaveLength(1));
  });
});

describe('what a page goes on showing', () => {
  it('is how it went, with Undo, also when the Whombat drops', async () => {
    const s = setup({ has: [HAS.protect] });
    const { result, rerender } = renderHook(
      (p: BringProps) => useBringForConnector({ ...p, family: 'c-unifi-protect' }),
      { initialProps: s.props, wrapper: s.wrapper },
    );
    await waitFor(() => expect(result.current.offers).toHaveLength(1));
    act(() => result.current.offers[0]?.use?.start());
    await waitFor(() =>
      expect(result.current.rows).toMatchObject([{ is: 'Connected', undo: { can: true } }]),
    );
    act(() => s.whombat.setOpen(false));
    rerender({ ...s.props, sources: [s.whombat.source] });
    expect(result.current.offers).toEqual([]);
    expect(result.current.rows).toMatchObject([{ is: 'Connected', undo: { can: true } }]);
    act(() => result.current.undo('con_unifi-protect'));
    await waitFor(() => expect(result.current.rows).toMatchObject([{ is: 'Undone' }]));
  });

  it('is no “Try again” that nobody can answer', async () => {
    const s = setup({ has: [HAS.protect] });
    const { result, rerender } = renderHook(
      (p: BringProps) => useBringAlong({ ...p, device: 'dev_office' }),
      {
        initialProps: s.props,
        wrapper: s.wrapper,
      },
    );
    await waitFor(() => expect(result.current.list).toHaveLength(1));
    const { call } = s.box.session;
    s.box.session.call = (async (name: string, input: { action?: string }) => {
      if (name === 'connections.setup' && input.action === 'begin')
        return { status: 'failed', problem: 'unreachable', draft: null, triesLeft: null };
      return (call as (n: string, i: unknown) => Promise<unknown>).call(s.box.session, name, input);
    }) as never;
    act(() => void result.current.start());
    await waitFor(() => expect(result.current.rows).toMatchObject([{ tone: 'bad', again: true }]));
    act(() => s.whombat.setOpen(false));
    rerender({ ...s.props, sources: [s.whombat.source] });
    expect(result.current.rows).toMatchObject([{ tone: 'bad', again: false }]);
  });
});

it('unticks what the person just undid, and lets them tick it again', async () => {
  const s = setup({ has: [HAS.protect] });
  await s.choose({ on: true, handled: [] });
  const { result } = renderHook(() => useBringAlong({ ...s.props, device: 'dev_office' }), {
    wrapper: s.wrapper,
  });
  await waitFor(() => expect(result.current.list).toHaveLength(1));
  act(() => result.current.list[0]?.pick(false));
  act(() => result.current.list[0]?.pick(true));
  act(() => void result.current.start());
  await waitFor(() => expect(result.current.rows).toMatchObject([{ is: 'Connected' }]));
  act(() => result.current.undo('con_unifi-protect'));
  await waitFor(() => expect(result.current.list[0]).toMatchObject({ is: 'comes', handled: true }));
  expect(result.current.list[0]?.picked).toBe(false);
  act(() => result.current.list[0]?.pick(true));
  expect(result.current.list[0]?.picked).toBe(true);
});

it('says every name as it is written, whatever is in it', async () => {
  const { candidate } = HAS.protect;
  const odd = { ...candidate, name: 'Cam $& {about}', about: 'UNVR $` Pro {name}' };
  const s = setup({
    has: [{ ...HAS.protect, candidate: odd }],
    home: { sources: { connections: 'seeded' } },
    whombat: { name: 'Office $1 {name}', bring: { connections: [{ ...HAS.protect, candidate: odd }] } },
  });
  const { connections } = await (await import('./bringAlong')).readBringHome(s.app);
  const here = connections.find((c) => c.address === candidate.address)?.connection as string;
  s.box.connectionBecame(here, { state: 'auth' });
  const { result } = renderHook(() => useBringForConnector({ ...s.props, family: 'c-unifi-protect' }), {
    wrapper: s.wrapper,
  });
  await waitFor(() => expect(result.current.renews).toHaveLength(1));
  expect(result.current.renews[0]?.text).toContain('Office $1 {name}');
  const other = setup({ has: [{ ...HAS.protect, candidate: odd }] });
  const offers = renderHook(() => useBringForConnector({ ...other.props, family: 'c-unifi-protect' }), {
    wrapper: other.wrapper,
  });
  await waitFor(() => expect(offers.result.current.offers).toHaveLength(1));
  expect(offers.result.current.offers[0]?.line).toBe(
    'Cam $& {about}, UNVR $` Pro {name}. Home can use that connection.',
  );
});

it('takes an offer back once the person connected it by hand', async () => {
  const s = setup({ has: [HAS.protect] });
  await s.choose({ on: true, handled: [] });
  const { result } = renderHook(() => useBringLater(s.props), { wrapper: s.wrapper });
  await waitFor(() => expect(result.current.offer).not.toBe(null));
  // By hand, in Home's own guide.
  const { app } = s;
  const setupCall = async (input: ConnectionsSetupInput) => app.call('connections.setup', input);
  const begun = await setupCall({
    action: 'begin',
    target: { family: 'unifi_protect', address: '192.168.4.2' },
  });
  if (begun.status !== 'draft') throw new Error('no draft');
  const { draft, identity } = begun.draft;
  const login = { kind: 'api_key', key: FAKE_SOURCE_SECRETS.apiKey } as const;
  const signed = await setupCall({ action: 'signIn', draft, identity, login });
  if (signed.status !== 'draft' || !signed.draft.suggested) throw new Error('not signed in');
  const { summary } = (await setupCall({ action: 'summary' })) as { summary: { revision: number } };
  const shown = await setupCall({
    action: 'preview',
    revision: summary.revision,
    change: { kind: 'save', draft, settings: signed.draft.suggested },
  });
  if (shown.status !== 'preview') throw new Error('no preview');
  await act(async () => {
    await setupCall({ action: 'confirm', confirm: shown.confirm, request: 'by-hand-12345678' });
  });
  await waitFor(() => expect(result.current.offer).toBe(null));
});

it('shows somebody else on the same connection nothing of the one before', async () => {
  const s = setup({ has: [HAS.victron] });
  await s.choose({ on: true, handled: [] });
  const { result, rerender } = renderHook((p: BringProps) => useBringLater(p), {
    initialProps: s.props,
    wrapper: s.wrapper,
  });
  await waitFor(() => expect(result.current.came).not.toBe(null));
  const state = s.box.connection.state();
  if (state.phase !== 'open') throw new Error('not open');
  const other = { ...state, you: { ...state.you, person: PEOPLE.ines.person } };
  s.box.connection.state = () => other;
  rerender({ ...s.props, here: { ...s.props.here, state: other } as SourcesHere });
  expect(result.current.came).toBe(null);
});
