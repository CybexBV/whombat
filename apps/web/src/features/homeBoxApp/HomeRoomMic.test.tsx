import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { loadDutch, WebI18nProvider } from '../../i18n/provider';
import type { HomeBoxHere } from './context';
import { HomeRoomMic } from './HomeRoomMic';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type Options = {
  locale?: string;
  route?: string;
  ready?: boolean;
  hear?: () => string | Promise<string>;
  permission?: Promise<void>;
};

/** Simulate the microphone frames and the box. Exercise the real consent, audio gate and voice.listen upload. */
function setup({ locale = 'en', route = 'home_network', ready = true, hear, permission }: Options = {}) {
  vi.useFakeTimers();
  const track = Object.assign(new EventTarget(), { readyState: 'live', enabled: true, stop: vi.fn() });
  const open = vi.fn(async () => {
    await permission;
    return { getTracks: () => [track], getAudioTracks: () => [track] };
  });
  vi.stubGlobal('navigator', Object.create(navigator, { mediaDevices: { value: { getUserMedia: open } } }));
  const close = vi.fn(async () => {});
  const port = { onmessage: null as null | ((event: { data: Float32Array }) => void), close: vi.fn() };
  class Node extends EventTarget {
    port = port;
    connect() {}
    disconnect() {}
  }
  vi.stubGlobal('AudioWorkletNode', Node);
  vi.stubGlobal(
    'AudioContext',
    class {
      audioWorklet = { addModule: async () => {} };
      sampleRate = 48_000;
      createMediaStreamSource = () => new Node();
      close = close;
    },
  );
  const id = 'a'.repeat(22);
  const ops: string[] = [];
  const call = vi.fn(async (name: string, input: { op: string; index: number }) => {
    ops.push(input.op);
    if (name !== 'voice.listen') throw new Error('Unexpected call');
    switch (input.op) {
      case 'status':
        return { state: ready ? 'ready' : 'unavailable' };
      case 'begin':
        return { state: 'recording', id, next: 0 };
      case 'chunk':
        return { state: 'recording', id, next: input.index + 1 };
      case 'finish':
        return { state: 'heard', text: await hear?.() };
      case 'cancel':
        return { state: 'cancelled' };
      default:
        throw new Error('Unexpected operation');
    }
  });
  const state = {
    phase: 'open',
    route,
    reach: { route, address: '10.100.0.5', handle: 'linden' },
    api: { major: 2, minor: 63 },
    you: { role: 'member', person: 'mara' },
  };
  let current = true;
  const listeners = new Set<() => void>();
  const here = {
    box: 'linden',
    state,
    app: { reviewSession: () => () => current, call },
    connection: {
      state: () => state,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  } as unknown as HomeBoxHere;
  const onText = vi.fn();
  const active = vi.fn();
  const view = (disabled: boolean) => (
    <WebI18nProvider initialLocale={locale}>
      <HomeRoomMic here={here} onActiveChange={active} onText={onText} disabled={disabled} />
    </WebI18nProvider>
  );
  const ui = render(view(false));
  const expand = () =>
    fireEvent.click(screen.getByRole('button', { name: /Room microphone|Kamermicrofoon/ }));
  const start = () =>
    act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Listen for 1 minute|1 minuut luisteren/ }));
    });
  const speak = () =>
    act(async () => {
      for (let i = 0; i < 30; i++) port.onmessage?.({ data: new Float32Array(2_048).fill(i < 10 ? 0.1 : 0) });
    });
  const disconnect = () => {
    current = false;
    for (const listener of listeners) listener();
  };
  return {
    track,
    close,
    open,
    onText,
    active,
    expand,
    start,
    speak,
    ops,
    call,
    disconnect,
    disable: () => ui.rerender(view(true)),
    unmount: ui.unmount,
  };
}

it('asks for consent before microphone access and gives the editable input only the Dutch request', async () => {
  await loadDutch();
  const mic = setup({ locale: 'nl-NL', hear: () => 'Hé Wombat, Welke lampen staan aan?' });
  mic.expand();
  expect(screen.getByText(/geen opnames/).textContent).toContain('Home-box');
  expect(mic.open).not.toHaveBeenCalled();
  expect(mic.ops).toEqual([]);
  await mic.start();
  expect(screen.getByRole('timer').textContent).toBe('1:00');
  expect(mic.ops).toEqual(['status']);
  await mic.speak();
  expect(mic.call).toHaveBeenCalledWith('voice.listen', { op: 'begin', language: 'nl' });
  expect(mic.ops).toEqual(['status', 'begin', 'chunk', 'chunk', 'finish']);
  expect(mic.onText.mock.calls).toEqual([['Welke lampen staan aan?']]);
  expect(mic.track.stop).toHaveBeenCalledOnce();
  expect(mic.active.mock.calls).toEqual([[true], [false]]);
});

it('ignores normal room speech, pauses between clips and never asks for an answer', async () => {
  const words = ['Who is home?', 'Hey Whombat, dim the lights.'];
  const mic = setup({ hear: () => words.shift() ?? '' });
  mic.expand();
  await mic.start();
  await mic.speak();
  expect(mic.track.enabled).toBe(false);
  await mic.speak();
  expect(mic.onText).not.toHaveBeenCalled();
  expect(mic.ops.filter((op) => op === 'finish')).toHaveLength(1);
  await act(() => vi.advanceTimersByTimeAsync(6_000));
  expect(mic.track.enabled).toBe(true);
  await mic.speak();
  expect(mic.onText.mock.calls).toEqual([['dim the lights.']]);
  expect(mic.call.mock.calls.every(([name]) => name === 'voice.listen')).toBe(true);
});

it.each(['hide', 'pagehide', 'blur', 'session', 'disabled', 'cancel', 'close', 'timeout'] as const)(
  'stops immediately on %s and ignores a late transcript',
  async (event) => {
    const answer = pending<string>();
    const mic = setup({ hear: () => answer.promise });
    mic.expand();
    await mic.start();
    if (event === 'timeout') await act(() => vi.advanceTimersByTimeAsync(59_000));
    await mic.speak();
    expect(mic.ops.at(-1)).toBe('finish');
    await act(async () => {
      switch (event) {
        case 'hide':
          vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
          document.dispatchEvent(new Event('visibilitychange'));
          break;
        case 'timeout':
          await vi.advanceTimersByTimeAsync(1_000);
          break;
        case 'blur':
        case 'pagehide':
          window.dispatchEvent(new Event(event));
          break;
        case 'session':
          mic.disconnect();
          break;
        case 'disabled':
          mic.disable();
          break;
        case 'cancel':
          fireEvent.click(screen.getByRole('button', { name: 'Stop listening' }));
          break;
        case 'close':
          mic.unmount();
          break;
      }
    });
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(mic.close).toHaveBeenCalledOnce();
    expect(mic.active).toHaveBeenLastCalledWith(false);
    if (event !== 'session') expect(mic.ops.at(-1)).toBe('cancel');
    await act(async () => answer.resolve('Hey Whombat, who is home?'));
    expect(mic.onText).not.toHaveBeenCalled();
  },
);

it('expires during silence and never sends quiet audio', async () => {
  const mic = setup();
  mic.expand();
  await mic.start();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(mic.track.stop).toHaveBeenCalledOnce();
  expect(mic.ops).toEqual(['status']);
  expect(screen.queryByRole('timer')).toBeNull();
});

it('releases a microphone granted after cancellation without listening', async () => {
  const grant = pending<void>();
  const mic = setup({ permission: grant.promise });
  mic.expand();
  await mic.start();
  expect(mic.open).toHaveBeenCalledOnce();
  mic.unmount();
  await act(async () => grant.resolve());
  expect(mic.track.stop).toHaveBeenCalledOnce();
  expect(mic.ops).toEqual(['status']);
});

it('stops without retrying when the box cannot transcribe a clip', async () => {
  const mic = setup({
    hear: () => {
      throw new Error('Offline');
    },
  });
  mic.expand();
  await mic.start();
  await mic.speak();
  expect(mic.track.stop).toHaveBeenCalledOnce();
  expect(mic.onText).not.toHaveBeenCalled();
  expect(mic.ops).toEqual(['status', 'begin', 'chunk', 'chunk', 'finish', 'cancel']);
});

it('never offers the room microphone through a remote connection', () => {
  const mic = setup({ route: 'own_link' });
  expect(screen.queryByRole('button')).toBeNull();
  expect(mic.open).not.toHaveBeenCalled();
});

it('fails closed before capture when the Home box cannot listen', async () => {
  const mic = setup({ ready: false });
  mic.expand();
  await mic.start();
  expect(mic.ops).toEqual(['status']);
  expect(mic.open).not.toHaveBeenCalled();
  expect(mic.active).toHaveBeenLastCalledWith(false);
});
