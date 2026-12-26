/** Home keeps one short utterance in memory, even while waiting for the person to finish. */
import { HOME_VOICE_MAX_SECONDS, LocalSpeechError } from '@whombat/client/home-box-app';
import type { VoiceRecorder } from '@whombat/client/voice';
import { AppState, Platform } from 'react-native';
import { WhombatVoice } from '../../modules/whombat-voice';
import { createPermissionPause } from './permissionPause';

const permission = createPermissionPause();

/** Android briefly backgrounds the app for the permission dialog itself. */
export function homeVoiceInterrupted(): boolean {
  return Platform.OS !== 'android' || permission.interrupts();
}

interface Capture {
  id: number;
  phase: 'asking' | 'starting' | 'recording' | 'stopping';
  remove: (() => void)[];
}

let recorder: VoiceRecorder | undefined;
const inBackground = () => AppState.currentState === 'background';

/** Checking availability never asks for permission. Only a deliberate start can open the microphone. */
export function homeRecorder(): VoiceRecorder | null {
  if (recorder !== undefined) return recorder;
  const native = WhombatVoice.memoryRecorder();
  if (!native) return null;

  let next = 0;
  let active: Capture | undefined;
  const release = (capture: Capture) => {
    if (active === capture) active = undefined;
    for (const remove of capture.remove.splice(0)) remove();
  };
  const cancel = async () => {
    const capture = active;
    if (!capture) return;
    release(capture);
    if (capture.phase !== 'asking') await native.cancelInMemory(capture.id);
  };
  recorder = {
    async start({ maxSeconds, onLevel, onEnd }) {
      if (active || !permission.interrupts()) throw new LocalSpeechError('busy');
      if (!Number.isFinite(maxSeconds) || maxSeconds < 1 || AppState.currentState !== 'active')
        throw new LocalSpeechError('microphone');
      const seconds = Math.min(HOME_VOICE_MAX_SECONDS, Math.floor(maxSeconds));
      const capture: Capture = { id: ++next, phase: 'asking', remove: [] };
      active = capture;
      const interrupt = () => {
        if (active !== capture) return;
        void cancel().catch(() => {});
        onEnd?.('error');
      };
      try {
        const app = AppState.addEventListener('change', (state) => {
          if (state === 'background' && homeVoiceInterrupted()) interrupt();
        });
        capture.remove.push(() => app.remove());
        const { granted } = await permission.ask(WhombatVoice.requestPermission);
        if (active !== capture) throw new LocalSpeechError('cancelled');
        if (!granted || inBackground()) throw new LocalSpeechError('microphone');
        capture.remove.push(
          WhombatVoice.onLevel((db, id) => {
            if (active === capture && id === capture.id) onLevel?.(Math.min(1, Math.max(0, (db + 60) / 60)));
          }),
        );
        capture.remove.push(
          WhombatVoice.onEnd((reason, id) => {
            if (active !== capture || id !== capture.id) return;
            if (reason === 'error') interrupt();
            else if (capture.phase === 'recording') onEnd?.('limit');
          }),
        );
        capture.phase = 'starting';
        await native.startInMemory(seconds, capture.id);
        if (active !== capture) {
          await native.cancelInMemory(capture.id);
          throw new LocalSpeechError('cancelled');
        }
        capture.phase = 'recording';
      } catch (error) {
        release(capture);
        throw error instanceof LocalSpeechError ? error : new LocalSpeechError('microphone');
      }
    },
    async stop() {
      const capture = active;
      if (capture?.phase !== 'recording') throw new LocalSpeechError('cancelled');
      capture.phase = 'stopping';
      try {
        const wav = await native.stopInMemory(capture.id);
        if (active !== capture || inBackground()) {
          wav.fill(0);
          throw new LocalSpeechError('cancelled');
        }
        return wav;
      } finally {
        release(capture);
      }
    },
    cancel,
  };
  return recorder;
}
