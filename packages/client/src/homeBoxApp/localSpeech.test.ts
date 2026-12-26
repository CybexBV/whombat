import {
  HOME_API,
  HOME_VOICE_CHUNK_BYTES,
  HOME_VOICE_MAX_BYTES,
  HomeVoiceListenInput,
  type HomeVoiceListenResult,
} from '@whombat/home-api/v2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from '../homeBox/v2/tunnel-pipe';
import { encodeWav, WAV_HEADER_BYTES } from '../voice/wav';
import type { HomeAppApi } from './api';
import type { HomeConnectionState } from './connection';
import {
  checkLocalSpeech,
  localDialogueAllowed,
  localSpeechAllowed,
  transcribeLocalSpeech,
} from './localSpeech';

const id = 'aBcDeFgHiJkLmNoPqRsTuV';
const state = {
  phase: 'open',
  api: HOME_API,
  route: 'home_network',
  you: { person: 'resident', role: 'member', name: 'Teo' },
  reach: { route: 'home_network', address: '10.100.0.2', handle: 'nhzrp4zb' },
} as const satisfies HomeConnectionState;
const wav = () => encodeWav(Int16Array.of(0x1234, -1, 0x7654));
const recording = { state: 'recording', id, next: 0 } as const;

function session(
  answer?: (
    input: HomeVoiceListenInput,
  ) => HomeVoiceListenResult | Promise<HomeVoiceListenResult> | undefined,
) {
  const calls: HomeVoiceListenInput[] = [];
  let open = true;
  const controller = new AbortController();
  const api: HomeAppApi = {
    call: (async (name: string, body: unknown) => {
      expect(name).toBe('voice.listen');
      const input = HomeVoiceListenInput.parse(body);
      calls.push(input);
      const replacement = answer?.(input);
      if (replacement) return replacement;
      switch (input.op) {
        case 'status':
          return { state: 'ready' };
        case 'begin':
          return recording;
        case 'chunk':
          return { ...recording, next: input.index + 1 };
        case 'finish':
          return { state: 'working', id };
        case 'poll':
          return { state: 'heard', text: 'Welke lampen staan aan?' };
        case 'cancel':
          return { state: 'cancelled' };
      }
    }) as HomeAppApi['call'],
  };
  return {
    api,
    state,
    calls,
    signal: controller.signal,
    locale: 'nl-NL',
    current: () => open,
    drop: () => {
      open = false;
    },
    cancel: () => controller.abort(),
    ops: () => calls.map((c) => c.op),
  };
}
afterEach(() => vi.useRealTimers());

describe('One utterance in the resident’s current Home session', () => {
  it('refuses an overlong transcript without returning a partial command', async () => {
    const local = session((input) =>
      input.op === 'finish' ? { state: 'heard', text: `${'Dim the lamp'.padEnd(512)}later` } : undefined,
    );
    const bytes = wav();
    await expect(transcribeLocalSpeech({ ...local, wav: bytes })).rejects.toMatchObject({
      problem: 'invalid',
    });
    expect(bytes.every((byte) => byte === 0)).toBe(true);
  });

  it('strips the WAV and sends each piece once in order, then polls without retaining samples', async () => {
    vi.useFakeTimers();
    const local = session();
    await checkLocalSpeech(local);
    const bytes = encodeWav(Int16Array.from({ length: HOME_VOICE_MAX_BYTES / 2 }, (_, i) => i - 123));
    const expected = bytes.slice(WAV_HEADER_BYTES);
    const promise = transcribeLocalSpeech({ ...local, wav: bytes });
    await vi.advanceTimersByTimeAsync(499);
    expect(local.ops().at(-1)).toBe('finish');
    expect(local.calls[1]).toEqual({ op: 'begin', language: 'nl' });
    const chunks = local.calls.filter((c) => c.op === 'chunk');
    expect(chunks.map((c) => c.index)).toEqual(Array.from({ length: 15 }, (_, i) => i));
    expect(chunks.every((c) => c.id === id && decodeBase64(c.data).length <= HOME_VOICE_CHUNK_BYTES)).toBe(
      true,
    );
    const sent = new Uint8Array(expected.length);
    for (const chunk of chunks) sent.set(decodeBase64(chunk.data), chunk.index * HOME_VOICE_CHUNK_BYTES);
    expect(sent.every((byte, i) => byte === expected[i])).toBe(true);
    expect(bytes.some(Boolean)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await promise).toContain('lampen');
    expect(local.ops().at(-1)).toBe('poll');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps typing available over Link, never the microphone, even for a mislabeled path', async () => {
    const local = session();
    const link = { ...state, route: 'own_link', reach: { route: 'own_link' } } as const;
    expect(localDialogueAllowed(link)).toBe(true);
    expect(localSpeechAllowed(state)).toBe(true);
    const denied: HomeConnectionState[] = [
      link,
      { ...link, route: 'home_network' },
      { ...state, route: 'whombat' },
      { ...state, reach: null },
      { ...state, api: { major: 2, minor: 62 } },
      { phase: 'connecting' },
    ];
    for (const blocked of denied) {
      expect(localSpeechAllowed(blocked)).toBe(false);
      await expect(checkLocalSpeech({ ...local, state: blocked })).rejects.toMatchObject({
        problem: 'remote',
      });
      await expect(transcribeLocalSpeech({ ...local, state: blocked, wav: wav() })).rejects.toMatchObject({
        problem: 'remote',
      });
    }
    expect(local.ops()).toEqual([]);
  });

  it('refuses non-PCM, wrong rates, truncated or too much data before beginning', async () => {
    const local = session();
    const compressed = wav();
    compressed[20] = 3;
    const tooBig = encodeWav(new Int16Array(HOME_VOICE_MAX_BYTES / 2 + 1));
    for (const bytes of [
      compressed,
      encodeWav(Int16Array.of(1), 44100),
      wav().slice(0, -2),
      tooBig,
      new Uint8Array(4),
    ]) {
      await expect(transcribeLocalSpeech({ ...local, wav: bytes })).rejects.toMatchObject({
        problem: 'invalid',
      });
      expect(bytes.some(Boolean)).toBe(false);
    }
    await expect(transcribeLocalSpeech({ ...local, wav: encodeWav(new Int16Array()) })).rejects.toMatchObject(
      { problem: 'nothing' },
    );
    expect(local.ops()).toEqual([]);
  });

  it('does not continue on a different session, including to cancel', async () => {
    const local = session((input) => {
      if (input.op === 'chunk') local.drop();
      return undefined;
    });
    await expect(transcribeLocalSpeech({ ...local, wav: wav() })).rejects.toMatchObject({
      problem: 'offline',
    });
    expect(local.ops()).toEqual(['begin', 'chunk']);
  });

  it.each(['missing', 'other', 'reordered'] as const)(
    'rejects a %s acknowledgement and never retries',
    async (kind) => {
      const local = session((input) => {
        if (input.op !== 'chunk') return;
        if (kind === 'missing') throw Error();
        return { ...recording, id: kind === 'other' ? 'b'.repeat(22) : id, next: 2 };
      });
      await expect(transcribeLocalSpeech({ ...local, wav: wav() })).rejects.toMatchObject({
        problem: kind === 'missing' ? 'offline' : 'invalid',
      });
      expect(local.ops()).toEqual(['begin', 'chunk', 'cancel']);
      expect(local.calls.at(-1)).toEqual({ op: 'cancel', id });
    },
  );

  it('cancels a late begin without sending even one chunk', async () => {
    vi.useFakeTimers();
    let release!: (result: HomeVoiceListenResult) => void;
    const local = session((input) =>
      input.op === 'begin'
        ? new Promise((resolve) => {
            release = resolve;
          })
        : undefined,
    );
    const bytes = wav();
    const promise = transcribeLocalSpeech({ ...local, wav: bytes });
    local.cancel();
    await expect(promise).rejects.toMatchObject({ problem: 'cancelled' });
    expect(bytes.some(Boolean)).toBe(false);
    release(recording);
    await vi.advanceTimersByTimeAsync(0);
    expect(local.ops()).toEqual(['begin', 'cancel']);
  });

  it('bounds time even when the box stops answering mid-upload', async () => {
    vi.useFakeTimers();
    const local = session((input) => (input.op === 'chunk' ? new Promise(() => {}) : undefined));
    const bytes = wav();
    const rejected = expect(transcribeLocalSpeech({ ...local, wav: bytes })).rejects.toMatchObject({
      problem: 'timeout',
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    expect(local.ops()).toEqual(['begin', 'chunk', 'cancel']);
    expect(bytes.some(Boolean)).toBe(false);
  });

  it('allows the box a full working window after a slow upload, then releases the slot', async () => {
    vi.useFakeTimers();
    const local = session((input) => {
      if (input.op === 'chunk')
        return new Promise((resolve) => {
          setTimeout(() => resolve({ ...recording, next: 1 }), 5_000);
        });
      if (input.op === 'poll') return { state: 'working', id };
      return undefined;
    });
    const rejected = expect(transcribeLocalSpeech({ ...local, wav: wav() })).rejects.toMatchObject({
      problem: 'timeout',
    });
    await vi.advanceTimersByTimeAsync(34_999);
    expect(local.ops().at(-1)).toBe('poll');
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(local.ops().at(-1)).toBe('cancel');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels while Home works and never sends another poll', async () => {
    vi.useFakeTimers();
    const local = session();
    const promise = transcribeLocalSpeech({ ...local, wav: wav() });
    await vi.advanceTimersByTimeAsync(1);
    local.cancel();
    await expect(promise).rejects.toMatchObject({ problem: 'cancelled' });
    await vi.runAllTimersAsync();
    expect(local.ops()).toEqual(['begin', 'chunk', 'finish', 'cancel']);
  });
});
