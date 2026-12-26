// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MicrophoneError, type VoiceRecorder } from '../voice/controller';
import { encodeWav } from '../voice/wav';
import { homeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import { useLocalSpeech } from './localSpeechReact';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './reactBase';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function open(route: 'home_network' | 'own_link' = 'home_network') {
  vi.useFakeTimers();
  const fake = createFakeHomeApp({ room: 'ordinary', clock: 'trusted', route });
  const call = vi.spyOn(fake.session, 'call');
  const app = homeAppApi(() => fake.session);
  const qc = makeHomeBoxQueryClient();
  const recorder = {
    start: vi.fn<VoiceRecorder['start']>().mockResolvedValue(undefined),
    stop: vi.fn(async () => encodeWav(Int16Array.of(3, 5, 6, 9))),
    cancel: vi.fn(async () => {}),
  };
  const hook = renderHook(({ state }) => useLocalSpeech({ app, state, locale: 'en', recorder }), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
    initialProps: { state: fake.connection.state() },
  });
  const view = () => hook.result.current;
  const ask = async (text: string) => {
    act(() => view().edit(text));
    await act(() => view().ask());
  };
  const review = () => {
    const reply = view().reply;
    if (reply?.kind !== 'preview') throw Error(reply?.text ?? 'no preview');
    return reply;
  };
  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  const writes = () => call.mock.calls.filter(([name]) => name === 'targets.choose');
  return { ...hook, view, call, fake, recorder, qc, ask, review, advance, writes };
}

describe('Asking Home on this device', () => {
  it('lets a resident choose a misheard name by typing without sending a command or caching the dialogue', async () => {
    const { view, call, ask, review, writes, qc } = open();
    act(() => view().transcript('Zet de leeslampp uit'));
    expect(view().draft).toBe('Zet de leeslampp uit');
    expect(call).not.toHaveBeenCalled();
    await act(() => view().ask());
    expect(view().reply?.kind).toBe('clarify');
    expect(view().reply?.choices[0]).toContain('Reading lamp');
    expect(call.mock.calls.some(([name]) => name === 'targets.review')).toBe(false);
    await ask('I meant the reading lamp');
    const preview = review();
    expect(preview.lines[0]).toMatch(/reading lamp.*off/i);
    expect(writes()).toHaveLength(0);
    expect(qc.getQueryCache().getAll()).toHaveLength(0);
    act(() => view().cancel());
    await act(() => view().confirm(preview));
    await ask('Zet hem aan');
    expect(view().reply?.kind).toBe('problem');
    expect(writes()).toHaveLength(0);
  });

  it('discards an overlong wake transcript rather than cutting off a qualification', async () => {
    const { view, call } = open();
    act(() => view().transcript(`${'Turn off the reading lamp'.padEnd(512)}only when it gets dark`));
    expect(view()).toMatchObject({ problem: 'invalid', draft: '', reply: null });
    await act(() => view().ask());
    expect(call).not.toHaveBeenCalled();
  });

  it('only transcribes on request, accepts corrections and sends a reviewed follow-up just once', async () => {
    const { view, call, recorder, qc, ask, review, advance, writes } = open();
    expect(call).not.toHaveBeenCalled();
    expect(recorder.start).not.toHaveBeenCalled();
    await act(() => view().start());
    expect(view().phase).toBe('recording');
    const capture = recorder.start.mock.calls[0]?.[0];
    expect(capture?.maxSeconds).toBe(15);
    capture?.onLevel?.(0.7);
    await advance(1000);
    expect(view()).toMatchObject({ level: 0.7, seconds: 14 });
    await act(async () => {
      void view().stop();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(view()).toMatchObject({ draft: 'Which lights are on?', heard: true, reply: null, phase: 'idle' });
    expect(call.mock.calls.every(([name]) => name === 'voice.listen')).toBe(true);
    expect(qc.getQueryCache().getAll()).toHaveLength(0);
    await ask('Is the reading lamp on?');
    expect(view().reply?.kind).toBe('answer');
    await ask('Turn it off');
    const reply = review();
    expect(reply.lines.join(' ')).toMatch(/reading lamp.*off/i);
    expect(writes()).toHaveLength(0);
    const key = homeAppQueryKey('targets', {});
    qc.setQueryData(key, {});
    await act(async () => {
      await Promise.all([view().confirm(reply), view().confirm(reply)]);
    });
    expect(view().reply?.kind).toBe('done');
    expect(writes()).toHaveLength(1);
    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('requires a new review after resolving an ambiguous question by button', async () => {
    const { view, ask, review, writes } = open();
    await ask('Turn off the light');
    const question = view().reply;
    if (question?.kind !== 'clarify') throw Error(question?.text ?? 'no choices');
    expect(question.choices.length).toBeGreaterThan(1);
    const lamp = question.choices.findIndex((choice) => choice.includes('Reading lamp'));
    expect(lamp).toBeGreaterThanOrEqual(0);
    await act(() => view().choose(question, lamp));
    const reply = review();
    expect(reply.lines.join(' ')).toMatch(/reading lamp.*off/i);
    await act(() => view().choose(question, lamp));
    expect(view().reply).toBe(reply);
    act(() => view().revise());
    expect(view()).toMatchObject({ draft: 'Turn off the light', reply: null, question: '' });
    await act(() => view().confirm(reply));
    expect(writes()).toHaveLength(0);
  });

  it('only lets the wake listener fill an empty draft, never replace typing or confirm', async () => {
    const { view, review, writes, call } = open();
    act(() => view().transcript('Turn off the reading lamp'));
    act(() => view().transcript('yes'));
    expect(view().draft).toBe('Turn off the reading lamp');
    expect(call).not.toHaveBeenCalled();
    await act(() => view().ask());
    const reply = review();
    act(() => view().transcript('yes'));
    expect(view().reply).toBe(reply);
    act(() => view().edit('No, on instead'));
    expect(view().reply).toBeNull();
    await act(() => view().confirm(reply));
    expect(writes()).toHaveLength(0);
  });

  it('discards an expired review or unattended transcript', async () => {
    const { view, review, ask, advance, writes } = open();
    await ask('Turn off the reading lamp');
    const reply = review();
    await advance(reply.expiresAt - Date.now());
    expect(view()).toMatchObject({ reply: null, question: '', problem: 'expired' });
    await act(() => view().confirm(reply));
    expect(writes()).toHaveLength(0);
    act(() => view().transcript('Which lights are on?'));
    await advance(120_000);
    expect(view().draft).toBe('');
  });

  it('keeps the microphone closed if Home is already busy and allows typing', async () => {
    const { view, fake, recorder, ask } = open();
    await fake.session.call('voice.listen', { op: 'begin', language: 'en' });
    await act(() => view().start());
    expect(view().problem).toBe('busy');
    expect(recorder.start).not.toHaveBeenCalled();
    await ask('Is the reading lamp on?');
    expect(view().reply?.kind).toBe('answer');
  });

  it('handles a refused microphone and lets the person retry or type', async () => {
    const { view, recorder, call } = open();
    recorder.start.mockRejectedValueOnce(new MicrophoneError(false));
    await act(() => view().start());
    expect(view()).toMatchObject({ phase: 'idle', problem: 'microphone' });
    expect(call.mock.calls).toEqual([['voice.listen', { op: 'status' }]]);
    act(() => view().edit('Lights'));
    expect(view().problem).toBeNull();
  });

  it('abandons a late permission response, even if the screen is still open', async () => {
    const { view, recorder, advance } = open();
    let granted!: () => void;
    recorder.start.mockReturnValueOnce(
      new Promise((resolve) => {
        granted = resolve;
      }),
    );
    await act(async () => {
      void view().start();
    });
    expect(view().phase).toBe('preparing');
    await advance(30_000);
    expect(recorder.cancel).toHaveBeenCalledOnce();
    await act(async () => granted());
    expect(view()).toMatchObject({ phase: 'idle', problem: 'timeout', draft: '' });
    expect(recorder.stop).not.toHaveBeenCalled();
  });

  it('stops at the recording limit, and cancelling a pending transcription discards the reply', async () => {
    const { view, recorder, call, advance } = open();
    await act(() => view().start());
    await advance(15_000);
    expect(view().phase).toBe('transcribing');
    expect(recorder.stop).toHaveBeenCalledOnce();
    act(() => view().cancel());
    await advance(500);
    expect(call.mock.calls.at(-1)?.[1]).toMatchObject({ op: 'cancel' });
    expect(view()).toMatchObject({ phase: 'idle', draft: '', reply: null });
  });

  it.each(['leave', 'disconnect'])('releases the live mic on %s without uploading', async (exit) => {
    const { view, recorder, fake, call, rerender, unmount } = open();
    await act(() => view().start());
    if (exit === 'leave') unmount();
    else {
      fake.setReachable(false);
      rerender({ state: fake.connection.state() });
      expect(view().microphone).toBe(false);
    }
    expect(recorder.cancel).toHaveBeenCalledOnce();
    expect(call.mock.calls).toEqual([['voice.listen', { op: 'status' }]]);
  });

  it('uses the personal Link session for typing only', async () => {
    const { view, call, recorder, ask } = open('own_link');
    await act(() => view().start());
    act(() => view().transcript('Turn the lights off'));
    expect(view()).toMatchObject({ microphone: false, draft: '' });
    expect(recorder.start).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    await ask('Is the reading lamp on?');
    expect(view().reply?.kind).toBe('answer');
  });
});
