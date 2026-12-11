/**
 * A phone composer's voice typing (docs/decisions/dictation.md DT-01, DT-08): `useVoiceTyping` with the phone's
 * microphone (asked for on the first press), the Whombat's `VoiceApi` and the composer's text and cursor. Going to the
 * background stops a recording and drops it, as the microphone is the app's only while it shows.
 */
import type { VoiceApi } from '@whombat/client/voice';
import { useVoiceTyping, type VoiceTypingView } from '@whombat/client/voice/react';
import { useEffect, useMemo, useRef } from 'react';
import { AppState } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import { useI18n } from '../i18n';
import { localizedVoiceError } from './copy';
import { createVoiceLevelStore, type VoiceLevelStore, withLevelStore } from './levels';
import { nativeRecorder, requestMicrophone } from './nativeRecorder';
import { createPermissionPause } from './permissionPause';
import { useVoiceApi } from './useVoiceApi';

/** The app's one question for the microphone, whichever composer asked it. */
const permissionPause = createPermissionPause();
const askForMicrophone = () => permissionPause.ask(requestMicrophone);

/** Where a composer's recordings go: the Whombat's voice typing and the burrow. Null: no mic. */
export interface VoiceSource {
  api: VoiceApi | null;
  burrow: string;
}

/** This screen's voice typing, for the composers on it. */
export function useVoiceSource(): VoiceSource {
  const api = useVoiceApi();
  const { slug } = useBurrowBase();
  return { api, burrow: slug };
}

export interface ComposerVoiceOptions {
  /** Which draft the composer holds: a new one drops what goes on. */
  ownerKey: string;
  text: string;
  selection(): { start: number; end: number };
  commit(text: string, selection: { start: number; end: number }): void;
}

/** A composer's voice typing, with the waveform's loudnesses in a store of their own (`levels.ts`). */
export interface ComposerVoiceView extends VoiceTypingView {
  levelStore: VoiceLevelStore;
}

export function useComposerVoice(
  source: VoiceSource | null,
  options: ComposerVoiceOptions,
): ComposerVoiceView {
  const levelStore = useRef<VoiceLevelStore | null>(null);
  levelStore.current ??= createVoiceLevelStore();
  const store = levelStore.current;
  const native = source ? nativeRecorder() : null;
  const recorder = useMemo(() => (native ? withLevelStore(native, store) : null), [native, store]);
  const voice = useVoiceTyping({
    api: source?.api ?? null,
    burrow: source?.burrow ?? null,
    recorder,
    requestPermission: askForMicrophone,
    ...options,
  });
  const { rawLocale } = useI18n();
  // A new recording starts with a flat waveform, not the last one's.
  const phase = voice.state.phase;
  useEffect(() => {
    if (phase === 'preparing') store.reset();
  }, [phase, store]);
  const { interrupt } = voice;
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background' && permissionPause.interrupts()) interrupt();
    });
    return () => sub.remove();
  }, [interrupt]);
  return {
    ...voice,
    levelStore: store,
    error: voice.error ? localizedVoiceError(voice.error, rawLocale) : null,
  };
}
