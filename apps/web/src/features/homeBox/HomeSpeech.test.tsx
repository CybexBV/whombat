/** The browser's Link session must never receive voice calls, even if a separate local session drops. */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  EVERYDAY_AWAY_START,
  type HomeConnection,
  homeBoxPath,
  homeBoxStatus,
  homeConnectionApi,
  homeSessionApi,
  homeSpeechWords,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { encodeWav } from '@whombat/client/voice';
import { afterEach, expect, it, vi } from 'vitest';
import { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { EN_HOME_SETTINGS } from '../../i18n/en-home-settings';
import { WebI18nProvider } from '../../i18n/provider';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { HomeSpeech } from './HomeSpeech';

const mic = vi.hoisted(() => ({
  start: vi.fn(async () => {}),
  cancel: vi.fn(async () => {}),
  stop: vi.fn(async () => encodeWav(Int16Array.of(1, 2, 3))),
}));

vi.mock('../voice/webRecorder', () => ({
  createWebRecorder: () => mic,
  webRecorderSupported: () => true,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const w = homeSpeechWords('en');
const button = (name: string) => screen.queryByRole('button', { name });
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};

async function sheet(open?: () => Promise<HomeConnection | null>) {
  vi.useFakeTimers();
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('Worker', class {});
  const hub = fixtureHomeBoxHub({ as: 'owner', whombatName: 'Test', open: vi.fn(), openWhombat: vi.fn() });
  const local = createFakeHomeApp({ route: 'home_network', room: 'ordinary', clock: 'trusted' });
  const connect = vi.fn(open ?? (async () => local.connection));
  const remote = vi.spyOn(hub.app.session, 'call');
  const sent = vi.spyOn(local.session, 'call');
  const close = vi.spyOn(local.connection, 'close');
  const { connection, box } = hub.app;
  const entry = hub.app.entry();
  const app = homeConnectionApi(connection);
  const state = connection.state();
  if (state.phase !== 'open') throw Error('missing Link');
  const here: HomeBoxHere = {
    box,
    entry,
    hub: { ...hub, connectLocal: connect },
    connection,
    state,
    app,
    api: homeSessionApi({ app, status: () => homeBoxStatus(entry, state, { openedAt: null }) }),
    role: state.you.role,
    away: EVERYDAY_AWAY_START,
    version: state.api,
    hydrated: false,
    savedStart: null,
    base: homeBoxPath(box),
  };
  const page = render(
    <WebI18nProvider initialLocale="en">
      <QueryClientProvider client={makeHomeBoxQueryClient()}>
        <HomeSpeech here={here} onClose={vi.fn()} />
      </QueryClientProvider>
    </WebI18nProvider>,
  );
  expect(button(w.speak)).toBeNull();
  expect(connect).not.toHaveBeenCalled();
  await press(EN_HOME_SETTINGS['homeLan.title']);
  const field = screen.getByRole('textbox', { name: EN_HOME_SETTINGS['homeLan.address'] });
  fireEvent.change(field, { target: { value: '192.168.10.11' } });
  await press(EN_HOME_SETTINGS['homeLan.connect']);
  expect(connect).toHaveBeenCalledWith(box, '192.168.10.11', 'speech', expect.any(AbortSignal));
  return { page, local, remote, sent, close };
}

it('records and transcribes only on the chosen LAN connection, then discards the question on disconnect', async () => {
  const { local, remote, sent, close } = await sheet();
  expect(mic.start).not.toHaveBeenCalled();
  await press(w.speak);
  await press(w.stop);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(screen.getByDisplayValue(w.example)).toBeTruthy();
  expect(sent.mock.calls.map(([name]) => name)).toEqual(Array(5).fill('voice.listen'));
  act(() => local.setReachable(false));
  expect(close).toHaveBeenCalledOnce();
  expect(screen.queryByDisplayValue(w.example)).toBeNull();
  expect(screen.getByRole('textbox', { name: w.question })).toBeTruthy();
  expect(button(w.speak)).toBeNull();
  expect(remote).not.toHaveBeenCalled();
});

it('stops capturing as soon as the secondary session is lost', async () => {
  const { local, remote, sent } = await sheet();
  await press(w.speak);
  expect(mic.start).toHaveBeenCalledOnce();
  act(() => local.setReachable(false));
  expect(mic.cancel).toHaveBeenCalledOnce();
  expect(mic.stop).not.toHaveBeenCalled();
  expect(sent.mock.calls).toEqual([['voice.listen', { op: 'status' }]]);
  expect(button(w.speak)).toBeNull();
  expect(remote).not.toHaveBeenCalled();
});

it('cancels a slow connection when the resident starts typing and keeps the draft', async () => {
  let finish!: (value: HomeConnection) => void;
  const { local, remote, close } = await sheet(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.change(screen.getByRole('textbox', { name: w.question }), { target: { value: w.example } });
  await act(async () => finish(local.connection));
  expect(close).toHaveBeenCalledOnce();
  expect(screen.getByDisplayValue(w.example)).toBeTruthy();
  expect(button(w.speak)).toBeNull();
  expect(remote).not.toHaveBeenCalled();
});
