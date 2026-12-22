// @vitest-environment jsdom
/** What the guide keeps across a dropped session, and what the login's field does. */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, expect, it } from 'vitest';
import { homeAppApi } from './api';
import { type SourcesHere, useConnectionGuide, useLoginFields } from './connectionsSetupReact';
import { createFakeHomeApp } from './fake';
import { FAKE_SOURCE_SECRETS } from './fakeConnections';
import { makeHomeBoxQueryClient } from './reactBase';

afterEach(cleanup);

it('fills in again what isn’t secret after the session dropped', async () => {
  const fake = createFakeHomeApp();
  let session: typeof fake.session | null = fake.session;
  const connection = { ...fake.connection, session: () => session };
  const here = {
    box: fake.box,
    app: homeAppApi(() => fake.session),
    connection,
    state: fake.connection.state(),
    role: 'owner',
  } as SourcesHere;
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const open = () =>
    renderHook(() => useConnectionGuide(here, 'frigate', { kind: 'add' }, 'en'), { wrapper });
  const login = {
    kind: 'account',
    username: FAKE_SOURCE_SECRETS.username,
    password: FAKE_SOURCE_SECRETS.password,
  } as const;

  const first = open();
  const g = () => first.result.current;
  act(() => g().guide.setWhere({ ...g().where, address: '192.168.4.20' }));
  await act(() => g().guide.begin());
  await act(() => g().guide.accept());
  await act(() => g().guide.signIn(login));
  const camera = g().found.find((f) => f.kind === 'camera');
  if (camera?.kind !== 'camera') throw new Error('no camera');
  act(() => g().guide.tick(camera.item, true));
  // The session goes, and the page with it.
  session = null;
  first.unmount();
  session = fake.session;

  const second = open();
  expect(second.result.current).toMatchObject({ step: 'where', where: { address: '192.168.4.20' } });
  await act(() => second.result.current.guide.begin());
  await act(() => second.result.current.guide.accept());
  expect(second.result.current.step).toBe('signIn');
  await act(() => second.result.current.guide.signIn(login));
  await waitFor(() => expect(second.result.current.settings?.items).toMatchObject([{ name: camera.name }]));
  // Leaving on purpose keeps nothing.
  second.unmount();
  expect(open().result.current.where.address).toBe('');
  expect(
    JSON.stringify(
      qc
        .getQueryCache()
        .getAll()
        .map((q) => [q.queryKey, q.state]),
    ),
  ).not.toContain(FAKE_SOURCE_SECRETS.password);
});

it('hands the login over once and empties its field in the same step', () => {
  const { result } = renderHook(() => useLoginFields());
  act(() => {
    result.current.setUsername('home');
    result.current.setSecret('made-up');
    result.current.show(true);
  });
  let taken: unknown;
  act(() => {
    taken = result.current.take();
  });
  expect(taken).toEqual({ username: 'home', secret: 'made-up' });
  expect(result.current).toMatchObject({ username: 'home', secret: '', shown: false, cleared: false });
  act(() => result.current.setSecret('again'));
  act(() => result.current.hide());
  expect(result.current).toMatchObject({ secret: '', cleared: true });
});
