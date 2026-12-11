/**
 * The microphone's loudness reaches only the waveform: the composer around the recording bar doesn't draw again for
 * each of the ~20 readings a second, and the recorder's readings go to the store, not to the caller.
 */
import type { VoiceRecorder } from '@whombat/client/voice';
import type { VoiceTypingView } from '@whombat/client/voice/react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { createVoiceLevelStore, withLevelStore } from './levels';
import { VoiceBar } from './VoiceBar';

function recordingVoice(): VoiceTypingView {
  return {
    mic: 'ready',
    state: { phase: 'recording', problem: null, since: Date.now() },
    seconds: 3,
    levels: [],
    error: null,
    active: true,
    start: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
    interrupt: vi.fn(),
  } as unknown as VoiceTypingView;
}

describe('the recording bar', () => {
  it('draws only the waveform again for each loudness', async () => {
    const store = createVoiceLevelStore();
    const voice = { ...recordingVoice(), levelStore: store };
    let composerDraws = 0;
    function Composer() {
      composerDraws++;
      return <VoiceBar voice={voice} />;
    }
    const phone = await renderOnPhone(<Composer />);
    const before = composerDraws;
    const heights = () =>
      phone
        .all('View')
        .map((v) => (v.props.style as { height?: number; width?: number } | undefined) ?? {})
        .filter((s) => s.width === 2)
        .map((s) => s.height ?? 0);
    expect(Math.max(...heights())).toBe(2);
    await act(async () => {
      for (let i = 0; i < 20; i++) store.push(1);
    });
    expect(composerDraws).toBe(before);
    expect(Math.max(...heights())).toBe(22);
  });

  it('sends the recorder’s loudness to the store, fresh for each recording', async () => {
    let onLevel: ((level: number) => void) | undefined;
    const inner: VoiceRecorder = {
      start: async (o) => {
        onLevel = o.onLevel;
      },
      stop: async () => new Uint8Array(),
      cancel: async () => {},
    };
    const store = createVoiceLevelStore();
    const caller = vi.fn();
    const recorder = withLevelStore(inner, store);
    await recorder.start({ maxSeconds: 60, onLevel: caller });
    onLevel?.(0.5);
    expect(store.get()).toEqual([0.5]);
    expect(caller).not.toHaveBeenCalled();
    await recorder.start({ maxSeconds: 60, onLevel: caller });
    expect(store.get()).toEqual([]);
  });
});
