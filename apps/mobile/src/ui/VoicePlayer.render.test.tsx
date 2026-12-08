/** The voice player settles every sample it started: replaced, left or ended by the system. */
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VOICE_PLAYER_START_MS } from '../data/voicePlayer';
import { useVoicePlayer, type VoicePlayer } from './VoicePlayer';

vi.mock('react-native-webview', () => ({
  WebView: (props: Record<string, unknown>) => createElement('WebView', props),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let player: VoicePlayer;
function Host() {
  player = useVoicePlayer();
  return player.element;
}

const WAV = new Uint8Array([82, 73, 70, 70]);

describe('the voice player', () => {
  let root: ReactTestRenderer;
  beforeEach(async () => {
    vi.useFakeTimers();
    await act(async () => {
      root = create(createElement(Host));
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a new sample settles the one before it, with no timer left to fail it later', async () => {
    let first: Promise<void> | undefined;
    await act(async () => {
      first = player.play(WAV, new AbortController().signal);
    });
    const firstOutcome = vi.fn();
    first?.then(
      () => firstOutcome('ended'),
      () => firstOutcome('failed'),
    );
    await act(async () => {
      void player.play(WAV, new AbortController().signal).catch(() => {});
    });
    await act(async () => {
      vi.advanceTimersByTime(VOICE_PLAYER_START_MS + 1);
    });
    expect(firstOutcome).toHaveBeenCalledTimes(1);
    expect(firstOutcome).toHaveBeenCalledWith('ended');
  });

  it('leaving the page settles the sample', async () => {
    let playing: Promise<void> | undefined;
    await act(async () => {
      playing = player.play(WAV, new AbortController().signal);
    });
    await act(async () => root.unmount());
    await expect(playing).resolves.toBeUndefined();
  });

  it('a WebView the system ended is an error', async () => {
    let playing: Promise<void> | undefined;
    await act(async () => {
      playing = player.play(WAV, new AbortController().signal);
    });
    const outcome = playing?.then(
      () => 'ended',
      () => 'failed',
    );
    const view = root.root.find((n) => (n.type as unknown) === 'WebView');
    await act(async () => (view.props.onRenderProcessGone as () => void)());
    expect(await outcome).toBe('failed');
  });
});
