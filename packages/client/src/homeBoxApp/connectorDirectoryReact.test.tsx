// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  ConnectorsDirectoryOutput,
  type ConnectorsList,
  type DiscoveredDevice,
  type HomeRole,
  HUE_FAMILY,
} from '@whombat/home-api/v2';
import { CONNECTOR_DIRECTORY_EXAMPLES, DISCOVERED_2_8, DISCOVERED_2_9 } from '@whombat/home-api/v2/examples';
import type { ReactNode } from 'react';
import { assert, describe, expect, it } from 'vitest';
import type { HomeAppSession, HomeLiveEvent } from '../homeBox/v2/session';
import type { HomeConnection, HomeConnectionState } from './connection';
import {
  connectorDirectoryQuestion,
  connectorDirectoryView,
  readConnectorDirectory,
  validateConnectorDirectoryDraft,
} from './connectorDirectory';
import { invalidateConnectorDirectory, useConnectorDirectory } from './connectorDirectoryReact';
import { connectorQuestionSnapshot, freshConnectorSnapshot } from './connectorQuestion';
import type { HomeConnectorDraft } from './homeQuestion';
import { huePlaceQuestion } from './hueGuideReview';

const example = ConnectorsDirectoryOutput.parse(CONNECTOR_DIRECTORY_EXAMPLES['connectors.directory'].output);
const first = DISCOVERED_2_8.hue;
const second = {
  ...first,
  id: 'hue:001788fffe654321',
  hardwareId: '001788fffe654321',
  address: '10.100.20.81',
};
const setup = (id = 'cs_review123', address = '10.100.20.99') =>
  ({
    setup: id,
    family: HUE_FAMILY,
    name: 'Downstairs',
    address,
    expires: new Date(Date.now() + 300_000).toISOString(),
  }) as const;
const box = 'linden';
const person = 'mara';
const ordinary: HomeConnectorDraft = {
  box,
  person,
  intent: 'start',
  query: 'Hue',
  familyId: null,
  revision: null,
  equipment: null,
  placements: [],
};
const advertised = { hue: true, knx: true, directory: true } as const;

function home(role: HomeRole = 'owner', minor = 47) {
  const calls: string[] = [];
  const listeners = new Set<() => void>();
  const live = new Set<(event: HomeLiveEvent) => void>();
  const api = { major: 2, minor };
  const you = { role, person, name: 'Mara' };
  const route = 'home_network' as const;
  const way = 'browser';
  const connectors: ConnectorsList = { connectors: [], code: { used: 0, max: 4 }, setup: advertised };
  const directory: ConnectorsDirectoryOutput = {
    families: example.families,
    connections: [],
    pending: [],
    next: null,
  };
  const state = {
    items: [first, second] as DiscoveredDevice[],
    lastScanAt: null as string | null,
    answer: null as null | ((name: string, input: { after?: string }) => unknown),
  };
  let open: HomeConnectionState = { phase: 'open', api, route, reach: null, you };
  const call = async (name: string, input: { after?: string }) => {
    calls.push(name);
    const answer = await state.answer?.(name, input);
    if (answer !== undefined) return answer;
    if (name === 'me') return { ...you, ways: [{ way, thisOne: true, kind: 'browser' }] };
    if (name === 'connectors') return connectors;
    if (name === 'connectors.directory') return directory;
    if (name === 'discovery' || name === 'discovery.scan') {
      if (name === 'discovery.scan') state.lastScanAt = '2026-12-20T15:00:00Z';
      return { items: state.items, lastScanAt: state.lastScanAt, scanning: false, shellyPushUrl: null };
    }
    throw new Error('Unexpected change');
  };
  let session = {
    box,
    call,
    state: () => ({ state: 'open', api, you, route, way }),
  } as unknown as HomeAppSession;
  const connection: HomeConnection = {
    close() {},
    retry() {},
    signInWithPasskey: async () => 'open',
    box,
    session: () => session,
    state: () => open,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onLive(listener: (event: HomeLiveEvent) => void) {
      live.add(listener);
      return () => live.delete(listener);
    },
  };
  function replace(nextRole: HomeRole = role) {
    const next = { ...you, role: nextRole };
    session = { ...session, state: () => ({ state: 'open', you: next, route, way, api }) };
    open = { phase: 'open', api, route, reach: null, you: next };
    for (const listener of listeners) listener();
  }
  function changed() {
    for (const listener of live)
      listener({ type: 'message', seq: 1, message: { kind: 'changed', what: ['devices'] } });
  }
  function render(draft: HomeConnectorDraft | null = null) {
    const qc = new QueryClient();
    const here = { box, role, connection };
    const hook = renderHook((input: HomeConnectorDraft | null) => useConnectorDirectory(here, 'nl', input), {
      initialProps: draft,
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    });
    return { ...hook, qc };
  }
  return { connection, session, calls, connectors, directory, state, replace, changed, render };
}

describe('the signed-in directory', () => {
  it('reads all pages independently, keeps pending once and shows the second discovery', async () => {
    const h = home('admin');
    const pending = [setup()];
    h.state.answer = (name, input) => {
      if (name === 'connectors.directory')
        return input.after
          ? { ...h.directory, families: [], connections: example.connections, pending }
          : { ...h.directory, pending, next: 'o1' };
      if (name === 'discovery')
        return {
          items: input.after ? [first, DISCOVERED_2_9.airGradient] : [second, first],
          next: input.after ? null : first.id,
        };
    };
    const d = connectorDirectoryView(await readConnectorDirectory(h.session));
    expect(d.families).toHaveLength(1);
    expect(d.pending).toHaveLength(1);
    expect(d.connected).toHaveLength(1);
    expect(d.found.map((f) => f.item.id)).toEqual([first.id, DISCOVERED_2_9.airGradient.id]);
    expect(h.calls).toEqual([
      'connectors',
      'connectors.directory',
      'connectors.directory',
      'discovery',
      'discovery',
    ]);
  });

  it('rejects repeated cursors, contradictory rows and a guide replaced between pages', async () => {
    const h = home();
    h.directory.next = 'o1';
    await expect(readConnectorDirectory(h.session)).rejects.toThrow();
    expect(h.calls).toHaveLength(3);
    h.state.answer = (name, input) =>
      name === 'connectors.directory' && input.after
        ? {
            ...h.directory,
            next: null,
            families: h.directory.families.map((f) => ({ ...f, title: 'Other' })),
          }
        : undefined;
    await expect(readConnectorDirectory(h.session)).rejects.toThrow();
    h.state.answer = (name, input) =>
      name === 'connectors.directory' && input.after
        ? { ...h.directory, next: null, pending: [setup()] }
        : undefined;
    await expect(readConnectorDirectory(h.session)).rejects.toThrow();
  });

  it.each([5, 6, 8, 10, 46, 47])(
    'uses only available calls and forms on an older 2.%i box',
    async (minor) => {
      const h = home('admin', minor);
      if (minor === 47) delete h.connectors.setup;
      h.state.items = [DISCOVERED_2_9.airGradient];
      const d = connectorDirectoryView(await readConnectorDirectory(h.session));
      expect(h.calls).toEqual([...(minor >= 9 ? ['connectors'] : []), ...(minor >= 6 ? ['discovery'] : [])]);
      expect(d.legacy).toBe(true);
      expect(d.canScan).toBe(minor >= 6);
      expect(d.shortcuts.some((a) => a.kind === 'device')).toBe(minor >= 8);
      expect(d.shortcuts.some((a) => a.kind === 'learning')).toBe(minor >= 11);
      expect(d.found.some((f) => f.action?.kind === 'teach')).toBe(minor >= 11);
      expect(d.shortcuts.map((a) => a.kind)).not.toContain('hue');
      expect(d.shortcuts.map((a) => a.kind)).toContain('sources');
      expect(d.families).toEqual([]);
    },
  );

  it('does not make up per-bridge details on a box with only aggregate device counts', async () => {
    const h = home('owner', 47);
    h.connectors.setup = { knx: true };
    h.connectors.connectors.push({
      id: HUE_FAMILY,
      title: 'Philips Hue',
      brand: 'philips-hue',
      origin: 'built_in',
      state: 'stopped',
      devices: 2,
      runtime: 'built_in',
      actions: [],
      version: '1.0.0',
      since: '2026-01-01T00:00:00Z',
      shared: false,
      problem: null,
    });
    const d = connectorDirectoryView(await readConnectorDirectory(h.session));
    expect(d.connected).toEqual([]);
    expect(d.families[0]).toMatchObject({
      legacyDevices: 2,
      evidence: 'unknown',
      reads: null,
      requires: [],
      models: [],
    });
    expect(d.shortcuts.some((a) => a.kind === 'knx')).toBe(true);
    expect(h.calls).not.toContain('connectors.directory');
  });

  it('makes no request for members and ends access immediately on role change', async () => {
    const member = home('member');
    const denied = member.render();
    expect(denied.result.current.access).toBe('forbidden');
    await denied.result.current.scan();
    expect(member.calls).toEqual([]);
    denied.unmount();
    const h = home();
    const { result } = h.render();
    await waitFor(() => expect(result.current.access).toBe('ready'));
    const old = result.current;
    act(() => h.replace('member'));
    expect(result.current).toMatchObject({ access: 'forbidden', found: [], families: [], pending: [] });
    await old.scan();
    expect(h.calls).not.toContain('discovery.scan');
    expect(old.question(HUE_FAMILY, 'start')).toBeNull();
  });

  it('keeps browsing after discovery fails, recovers on an explicit scan and invalidates on a change', async () => {
    const h = home('admin');
    h.state.answer = (name) => {
      if (name === 'discovery') throw new Error('Offline');
    };
    const { result, qc } = h.render();
    await waitFor(() => expect(result.current.discoveryFailed).toBe(true));
    expect(result.current.browse[0]?.id).toBe(HUE_FAMILY);
    expect(h.calls).not.toContain('discovery.scan');
    h.state.answer = null;
    await act(async () => {
      await Promise.all([result.current.scan(), result.current.scan()]);
    });
    await waitFor(() => expect(result.current.found).toHaveLength(2));
    expect(result.current.lastScanAt).toBe(h.state.lastScanAt);
    h.state.items = [second];
    act(() => h.changed());
    await waitFor(() => expect(result.current.found).toHaveLength(1));
    h.state.items = [];
    await act(async () => {
      await invalidateConnectorDirectory(qc);
    });
    await waitFor(() => expect(result.current.found).toHaveLength(0));
    expect(h.calls.filter((c) => c === 'discovery.scan')).toHaveLength(1);
  });

  it.each([
    [62, { family: 'c-unifi-protect' }],
    [61, {}],
  ] as const)('looks for one connector where the box can (2.%i)', async (minor, asked) => {
    const h = home('owner', minor);
    const scans: unknown[] = [];
    h.state.answer = (name, input) => {
      if (name === 'discovery.scan') scans.push(input);
      return undefined;
    };
    const { result } = h.render();
    await waitFor(() => expect(result.current.access).toBe('ready'));
    await act(async () => {
      await result.current.scan('c-unifi-protect');
    });
    expect(scans).toEqual([asked]);
  });

  it('never narrows an ambiguous discovery page to a single setup choice', async () => {
    const h = home();
    h.state.items = [first, { ...first, hardwareId: second.hardwareId }];
    const d = connectorDirectoryView(await readConnectorDirectory(h.session));
    expect(d.discoveryFailed).toBe(true);
    expect(d.found).toEqual([]);
    const start = connectorDirectoryQuestion(h.connection, 'start', HUE_FAMILY);
    await expect(start.read(h.session)).rejects.toThrow();
  });

  it('discards a suggestion when its chosen bridge disappears after navigation', async () => {
    const h = home();
    const facts = await connectorDirectoryQuestion(h.connection, 'start', HUE_FAMILY).read(h.session);
    const draft = {
      ...ordinary,
      query: null,
      familyId: HUE_FAMILY,
      revision: facts.revision ?? null,
      equipment: facts.equipment?.find((e) => e.id === second.id) ?? null,
    };
    const { result } = h.render(draft);
    await waitFor(() =>
      expect(result.current.suggestion).toMatchObject({ kind: 'family', discovery: second.id }),
    );
    h.state.items = [first];
    act(() => h.changed());
    await waitFor(() => expect(result.current.staleDraft).toBe(true));
    expect(result.current.suggestion).toBeNull();
    expect(h.calls).not.toContain('connectors.guide');
  });

  it('keeps filters local to the active session, and drops a cancelled read before the next page', async () => {
    const h = home();
    let resolve: (page: ConnectorsDirectoryOutput) => void = () => {};
    const pending = new Promise<ConnectorsDirectoryOutput>((done) => {
      resolve = done;
    });
    h.state.answer = (name) => (name === 'connectors.directory' ? pending : undefined);
    const { result } = h.render();
    await waitFor(() => expect(h.calls).toContain('connectors.directory'));
    act(() => h.replace('member'));
    await act(async () => {
      resolve({ ...h.directory, next: 'o1' });
    });
    expect(h.calls).toEqual(['connectors', 'connectors.directory']);
    expect(result.current.access).toBe('forbidden');
    h.state.answer = null;
    act(() => h.replace());
    await waitFor(() => expect(result.current.access).toBe('ready'));
    act(() => result.current.setQuery('lampen'));
    act(() => result.current.setCategory('energy'));
    expect(result.current.browse).toHaveLength(0);
    act(() => h.replace());
    expect(result.current.query).toBe('');
    expect(result.current.category).toBe('all');
  });
});

describe('private connector questions', () => {
  it.each(['start', 'find'] as const)(
    'keeps two choices local for %s and checks the chosen item again',
    async (intent) => {
      const h = home();
      const start = connectorDirectoryQuestion(h.connection, intent, HUE_FAMILY);
      const snapshot = await connectorQuestionSnapshot(h.session, start);
      const scope = snapshot.connector;
      assert(scope);
      expect(scope.request).toMatchObject({
        family: 'Philips Hue',
        matches: 2,
        allowed: true,
        requires: ['bridge', 'button'],
      });
      const outgoing = JSON.stringify([snapshot.info, snapshot.extra, scope.request]);
      for (const item of h.state.items) {
        expect(outgoing).not.toContain(item.id);
        expect(outgoing).not.toContain(item.address);
        expect(outgoing).not.toContain(item.hardwareId);
      }
      const picker = scope.equipment.find((e) => e.id === second.id);
      assert(picker);
      const draft: HomeConnectorDraft = {
        ...ordinary,
        query: null,
        familyId: HUE_FAMILY,
        intent,
        revision: scope.revision,
        equipment: picker,
      };
      const result = await validateConnectorDirectoryDraft(h.connection, draft);
      expect(result).toMatchObject({
        kind: 'family',
        family: HUE_FAMILY,
        discovery: second.id,
        action: intent === 'start' ? { kind: 'hue', target: { discovery: second.id } } : null,
      });
      for (const invalid of [
        { box: 'elsewhere' },
        { person: 'another' },
        { revision: 'wrong' },
        { equipment: null },
        { equipment: { ...picker, name: 'New name' } },
        { equipment: { ...picker, id: 'unknown' } },
        { query: 'other' },
      ])
        expect(await validateConnectorDirectoryDraft(h.connection, { ...draft, ...invalid })).toBeNull();
      h.state.items = [first, { ...second, hardwareId: '001788fffe654322' }];
      await expect(freshConnectorSnapshot(h.session, scope)).rejects.toThrow();
      expect(await validateConnectorDirectoryDraft(h.connection, draft)).toBeNull();
      expect(new Set(h.calls)).toEqual(new Set(['me', 'connectors', 'connectors.directory', 'discovery']));
    },
  );

  it('offers manual setup with no match, then rejects the old choice after a new observation or session', async () => {
    const h = home();
    h.state.items = [];
    const start = connectorDirectoryQuestion(h.connection, 'start', HUE_FAMILY);
    const facts = await start.read(h.session);
    expect(facts).toMatchObject({ allowed: true, equipment: [] });
    const draft = { ...ordinary, query: null, familyId: HUE_FAMILY, revision: facts.revision ?? null };
    expect(await validateConnectorDirectoryDraft(h.connection, draft)).toMatchObject({
      kind: 'family',
      action: null,
    });
    h.state.items = [first];
    expect(await validateConnectorDirectoryDraft(h.connection, draft)).toBeNull();
    h.state.items = [];
    h.replace();
    expect(await validateConnectorDirectoryDraft(h.connection, draft)).toBeNull();
    await expect(start.read(h.session)).rejects.toThrow();
  });

  it('reports an unknown model and simulations honestly without sharing the query or offering setup', async () => {
    const h = home();
    for (const query of ['Hue BSB002', 'Philips Hue X999']) {
      const start = connectorDirectoryQuestion(h.connection, 'compatibility', HUE_FAMILY, query);
      const snapshot = await connectorQuestionSnapshot(h.session, start, 'nl');
      expect(snapshot.connector?.request).toMatchObject({ evidence: 'unverified', allowed: true });
      expect(snapshot.connector?.request.matches).toBeUndefined();
      expect(snapshot.info).not.toContain(query);
      const draft = { ...ordinary, query: null, familyId: HUE_FAMILY };
      expect(
        await validateConnectorDirectoryDraft(h.connection, {
          ...draft,
          intent: 'compatibility',
          revision: snapshot.connector?.revision ?? null,
        }),
      ).toEqual({ kind: 'family', family: HUE_FAMILY, discovery: null, action: null });
      const rejected = await connectorDirectoryQuestion(h.connection, 'start', HUE_FAMILY, query).read(
        h.session,
      );
      expect(rejected.allowed).toBe(false);
      expect(
        await validateConnectorDirectoryDraft(h.connection, {
          ...draft,
          revision: rejected.revision ?? null,
          equipment: rejected.equipment?.[0] ?? null,
        }),
      ).toBeNull();
    }
    h.directory.families = example.families.map((f) => ({ ...f, title: 'A private equipment name' }));
    expect(
      (await connectorDirectoryQuestion(h.connection, 'compatibility', HUE_FAMILY).read(h.session)).family,
    ).toBe('Philips Hue');
  });

  it('re-reads pending only, keeps a stable opaque resume revision and rejects a replaced or expired setup', async () => {
    const h = home();
    const a = setup(),
      b = setup('cs_review456', '10.100.20.98');
    h.directory.pending = [a, b];
    const start = connectorDirectoryQuestion(h.connection, 'resume', HUE_FAMILY);
    const facts = await start.read(h.session);
    expect(facts.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(facts.equipment).toHaveLength(2);
    h.directory.pending = [b, a];
    expect((await start.read(h.session)).revision).toBe(facts.revision);
    const draft: HomeConnectorDraft = {
      ...ordinary,
      query: null,
      familyId: HUE_FAMILY,
      intent: 'resume',
      revision: facts.revision ?? null,
      equipment: facts.equipment?.find((e) => e.id === a.setup) ?? null,
    };
    expect(await validateConnectorDirectoryDraft(h.connection, draft)).toMatchObject({
      action: { kind: 'resume', setup: a.setup },
    });
    h.directory.pending = [a, { ...b, address: '10.100.20.89' }];
    expect(await validateConnectorDirectoryDraft(h.connection, draft)).toBeNull();
    h.directory.pending = [{ ...a, expires: new Date(0).toISOString() }];
    expect((await start.read(h.session)).allowed).toBe(false);
    expect(h.calls).not.toContain('connectors.guide');
  });

  it('passes a place draft only to the same pending Hue review and never opens it on a read', async () => {
    const h = home();
    const bridge = example.connections[0];
    assert(bridge?.bridgeId && bridge.address);
    const p = { ...setup(), name: bridge.name, address: bridge.address };
    h.directory.pending = [p];
    h.directory.connections = [bridge];
    const lamp = { id: 'bedside-light', name: 'Lamp', room: null };
    h.state.answer = (name) => {
      if (name === 'overview') return { floors: [] };
      if (name === 'devices') return { rows: [{ ...lamp, maker: 'hue' }], next: null, total: 1 };
      if (name === 'assistant.choice') return { status: 'choice', revision: null, choice: { kind: 'unset' } };
    };
    const start = huePlaceQuestion(
      { box, role: 'owner', connection: h.connection },
      h.session,
      {
        setup: p.setup,
        family: HUE_FAMILY,
        state: 'connected',
        expires: p.expires,
        revision: 3,
        connection: bridge.id,
        devices: [lamp.id],
        target: { name: p.name, address: p.address, bridgeId: bridge.bridgeId },
      },
      { devices: [{ ...lamp, original: { name: lamp.name, room: lamp.room } }], rooms: [], suggested: false },
    );
    assert(start);
    const facts = await start.read(h.session);
    const draft: HomeConnectorDraft = {
      ...ordinary,
      intent: 'place',
      familyId: facts.familyId,
      query: null,
      revision: facts.revision ?? null,
      equipment: facts.equipment?.[0] ?? null,
      placements: [{ device: { id: lamp.id, name: lamp.name }, name: 'New name' }],
    };
    expect(await validateConnectorDirectoryDraft(h.connection, draft)).toMatchObject({
      action: { kind: 'resume', setup: p.setup },
    });
    expect(await validateConnectorDirectoryDraft(h.connection, { ...draft, revision: 'stale' })).toBeNull();
    h.directory.connections = [];
    expect(await validateConnectorDirectoryDraft(h.connection, draft)).toBeNull();
    h.directory.connections = [bridge];
    h.directory.pending = [];
    expect(await validateConnectorDirectoryDraft(h.connection, draft)).toBeNull();
    expect(h.calls).not.toContain('connectors.guide');
  });

  it('a search from ordinary Chat is only a local filter, including for start, resume or place', async () => {
    const h = home();
    for (const intent of ['start', 'resume', 'place', 'find', 'compatibility'] as const)
      expect(await validateConnectorDirectoryDraft(h.connection, { ...ordinary, intent })).toEqual({
        kind: 'search',
        query: 'Hue',
      });
    for (const invalid of [
      { equipment: { id: first.id, name: first.name } },
      { revision: 'anything' },
      { query: 'code 123456' },
    ])
      expect(await validateConnectorDirectoryDraft(h.connection, { ...ordinary, ...invalid })).toBeNull();
    expect(h.calls).toEqual([]);
    const { result, rerender } = h.render(ordinary);
    await waitFor(() => expect(result.current.query).toBe('Hue'));
    expect(result.current.found).toHaveLength(2);
    expect(result.current.suggestion).toEqual({ kind: 'search', query: 'Hue' });
    rerender(null);
    expect(result.current.suggestion).toBeNull();
    expect(result.current.query).toBe('');
  });

  it('allows setup questions only for the signed-in person and current role', async () => {
    const h = home('admin');
    const { result } = h.render();
    await waitFor(() => expect(result.current.access).toBe('ready'));
    const start = result.current.question(HUE_FAMILY, 'start');
    assert(start);
    const facts = await start.read(h.session);
    const draft = {
      ...ordinary,
      query: null,
      familyId: HUE_FAMILY,
      revision: facts.revision ?? null,
      equipment: facts.equipment?.[0] ?? null,
    };
    h.state.answer = (name) => (name === 'me' ? { person, role: 'member', name: 'Mara' } : undefined);
    expect(await validateConnectorDirectoryDraft(h.connection, draft)).toBeNull();
    act(() => h.replace('member'));
    expect(result.current.question(HUE_FAMILY, 'start')).toBeNull();
    await expect(start.read(h.session)).rejects.toThrow();
  });
});
