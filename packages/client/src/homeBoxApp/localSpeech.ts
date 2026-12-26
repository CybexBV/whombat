/** A single utterance over the resident's existing local Home session. No query cache, retries or saved audio. */
import {
  HOME_INSIGHTS_MINOR,
  HOME_VOICE_CHUNK_BYTES,
  HOME_VOICE_MAX_BYTES,
  HOME_VOICE_MAX_SECONDS,
  type HomeVoiceListenInput,
  type HomeVoiceListenResult,
  voiceListenRouteAllowed,
} from '@whombat/home-api/v2';
import { encodeBase64 } from '../homeBox/v2/tunnel-pipe';
import { homeV2Lang } from '../homeBox/v2/whombat';
import { clientTree } from '../i18n/catalog';
import { HOME_SPEECH_WORDS } from '../i18n/messages/homeSpeech';
import { readWavHeader, WAV_HEADER_BYTES } from '../voice/wav';
import type { HomeAppApi } from './api';
import type { HomeConnectionState } from './connection';

export { HOME_VOICE_MAX_SECONDS };
export const HOME_SPEECH_TEXT_LIMIT = 512;

export function homeSpeechWords(locale?: string | null) {
  return clientTree(locale, HOME_SPEECH_WORDS);
}

/** A resident can still type over their own Link. A shared display or linked assistant has no dialogue. */
export function localDialogueAllowed(
  state: HomeConnectionState,
): state is Extract<HomeConnectionState, { phase: 'open' }> {
  return (
    state.phase === 'open' &&
    state.api.major === 2 &&
    state.api.minor >= HOME_INSIGHTS_MINOR &&
    (state.route === 'home_network' || state.route === 'own_link') &&
    !!state.you?.person &&
    ['owner', 'admin', 'member'].includes(state.you.role)
  );
}

export function localSpeechAllowed(state: HomeConnectionState): boolean {
  return (
    localDialogueAllowed(state) &&
    state.reach?.route === 'home_network' &&
    voiceListenRouteAllowed(state.route)
  );
}

export type LocalSpeechProblem = keyof ReturnType<typeof homeSpeechWords>['problem'];

export class LocalSpeechError extends Error {
  constructor(readonly problem: LocalSpeechProblem) {
    super(problem);
  }
}

export interface LocalSpeechSession {
  api: HomeAppApi;
  state: HomeConnectionState;
  /** Captured before opening the microphone, never re-acquired for a later chunk. */
  current: () => boolean;
}

function check({ state, current }: LocalSpeechSession) {
  if (!localSpeechAllowed(state)) throw new LocalSpeechError('remote');
  if (!current()) throw new LocalSpeechError('offline');
}

function refusal(answer: HomeVoiceListenResult): LocalSpeechError {
  switch (answer.state) {
    case 'busy':
    case 'unavailable':
    case 'expired':
    case 'cancelled':
    case 'invalid':
    case 'failed':
      return new LocalSpeechError(answer.state);
    default:
      return new LocalSpeechError('invalid');
  }
}

/** Don't request the microphone if the Home box cannot listen. */
export async function checkLocalSpeech(session: LocalSpeechSession): Promise<void> {
  check(session);
  const answer = await session.api.call('voice.listen', { op: 'status' });
  check(session);
  if (answer.state !== 'ready') throw refusal(answer);
}

/** Both recorders return a canonical WAV in memory. Refuse compressed, truncated and oversized input. */
function samples(wav: Uint8Array): Uint8Array {
  const header = readWavHeader(wav);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const bytes = wav.length - WAV_HEADER_BYTES;
  if (
    header?.rate !== 16_000 ||
    header.bits !== 16 ||
    header.channels !== 1 ||
    view.getUint16(20, true) !== 1 ||
    view.getUint32(16, true) !== 16 ||
    view.getUint16(32, true) !== 2 ||
    view.getUint32(28, true) !== 32_000 ||
    view.getUint32(4, true) !== wav.length - 8 ||
    view.getUint32(40, true) !== bytes ||
    bytes % 2 !== 0 ||
    bytes > HOME_VOICE_MAX_BYTES
  ) {
    throw new LocalSpeechError('invalid');
  }
  if (!bytes) throw new LocalSpeechError('nothing');
  return wav.subarray(WAV_HEADER_BYTES);
}

/**
 * Takes ownership of the recording. Only samples leave the device, once, in order, and only while this same
 * session is open. If a cancelled begin answers late, release its slot without sending any samples.
 */
export async function transcribeLocalSpeech(
  options: LocalSpeechSession & {
    wav: Uint8Array;
    locale?: string | null | undefined;
    signal: AbortSignal;
  },
): Promise<string> {
  const { api, signal, wav, current } = options;
  let id: string | null = null;
  let stopped = false;
  let nextPoll: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (!id || !current()) return;
    const active = id;
    id = null;
    void api.call('voice.listen', { op: 'cancel', id: active }).catch(() => {});
  };
  const guard = () => {
    if (stopped || signal.aborted) throw new LocalSpeechError('cancelled');
    check(options);
  };
  const send = async (input: HomeVoiceListenInput) => {
    guard();
    const answer = await api.call('voice.listen', input);
    if (input.op === 'begin' && answer.state === 'recording') {
      id = answer.id;
      if (stopped) cancel();
    }
    guard();
    return answer;
  };
  const upload = async () => {
    const pcm = samples(wav);
    const start = await send({ op: 'begin', language: homeV2Lang(options.locale) });
    if (start.state !== 'recording' || start.next !== 0) throw refusal(start);
    const key = start.id;
    for (let offset = 0, index = 0; offset < pcm.length; offset += HOME_VOICE_CHUNK_BYTES, index++) {
      const data = encodeBase64(pcm.subarray(offset, offset + HOME_VOICE_CHUNK_BYTES));
      const ack = await send({ op: 'chunk', id: key, index, data });
      if (ack.state !== 'recording' || ack.id !== key || ack.next !== index + 1) throw refusal(ack);
    }
    wav.fill(0);
    let response = await send({ op: 'finish', id: key });
    // The box starts a fresh working window when it has received the whole clip.
    clearTimeout(timer);
    timer = setTimeout(timeout, 30_000);
    while (response.state === 'working') {
      if (response.id !== key) throw refusal(response);
      await new Promise<void>((resolve) => {
        nextPoll = setTimeout(resolve, 500);
      });
      response = await send({ op: 'poll', id: key });
    }
    if (response.state !== 'heard') throw refusal(response);
    id = null;
    if (response.text.length > HOME_SPEECH_TEXT_LIMIT) throw new LocalSpeechError('invalid');
    const text = response.text.trim();
    if (!text) throw new LocalSpeechError('nothing');
    return text;
  };

  let interrupt!: (reason: LocalSpeechError) => void;
  const interrupted = new Promise<never>((_, reject) => {
    interrupt = reject;
  });
  const abort = () => interrupt(new LocalSpeechError('cancelled'));
  signal.addEventListener('abort', abort);
  const timeout = () => interrupt(new LocalSpeechError('timeout'));
  let timer = setTimeout(timeout, 30_000);
  try {
    return await Promise.race([upload(), interrupted]);
  } catch (error) {
    throw error instanceof LocalSpeechError ? error : new LocalSpeechError('offline');
  } finally {
    stopped = true;
    signal.removeEventListener('abort', abort);
    clearTimeout(timer);
    clearTimeout(nextPoll);
    wav.fill(0);
    cancel();
  }
}
