/**
 * The waveform's loudnesses, kept outside React state: the microphone reports them about 20 times a second, and as the
 * composer's state each one drew the whole composer (its field, its buttons, the sheet around it) again. Only the
 * waveform listens to this store, so only its bars change.
 */
import { pushVoiceLevel, type VoiceRecorder } from '@whombat/client/voice';
import { useSyncExternalStore } from 'react';

export interface VoiceLevelStore {
  get(): readonly number[];
  subscribe(listener: () => void): () => void;
  push(level: number): void;
  reset(): void;
}

const NONE: readonly number[] = [];

export function createVoiceLevelStore(): VoiceLevelStore {
  let levels = NONE;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  return {
    get: () => levels,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    push(level) {
      levels = pushVoiceLevel(levels, level);
      changed();
    },
    reset() {
      if (levels === NONE) return;
      levels = NONE;
      changed();
    },
  };
}

/** The recorder with its loudnesses going to `store` instead of to the caller's state. */
export function withLevelStore(recorder: VoiceRecorder, store: VoiceLevelStore): VoiceRecorder {
  return {
    start: ({ maxSeconds, onEnd }) => {
      store.reset();
      return recorder.start({
        maxSeconds,
        onLevel: (level) => store.push(level),
        ...(onEnd ? { onEnd } : {}),
      });
    },
    stop: () => recorder.stop(),
    cancel: () => recorder.cancel(),
  };
}

/** The loudnesses now; the caller draws again with each one. */
export function useVoiceLevels(store: VoiceLevelStore): readonly number[] {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
