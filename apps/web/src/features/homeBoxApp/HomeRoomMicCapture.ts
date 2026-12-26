import { levelOf, VoiceCapture } from '@whombat/client/voice';
import { webRecorderSupported } from '../voice/webRecorder';

const WORKLET = new URL('../voice/captureWorklet.js', import.meta.url);

export function roomMicSupported() {
  return webRecorderSupported() && typeof AudioWorkletNode === 'function';
}

/** The wake phrase and request must start the same utterance. A name alone never arms the next one. */
export function roomRequest(transcript: string, language: 'en' | 'nl' = 'en'): string | null {
  // The box sometimes splits the name as “whom bat”. Keep signs and decimal separators on numbers.
  const match =
    /^(?:hey|hé|hee)[\s,]+(wh?om ?bat|home|computer)(?:[\s:;!?…]|[,.](?!\d)|[–—-](?!\s*[.,]?\d))+(.+)$/iu.exec(
      transcript.normalize('NFC').trim(),
    );
  const name = match?.[1]?.toLowerCase();
  if ((name === 'home' && language !== 'en') || (name === 'computer' && language !== 'nl')) return null;
  const request = match?.[2]?.trim();
  return request && /[\p{L}\p{N}]/u.test(request) ? request : null;
}

/**
 * Keep only a short lead-in while quiet, so the first syllable survives the loudness threshold.
 * Require sustained sound and an end pause. Never send a clipped sentence or a continuous noise.
 */
export function roomSpeechGate(rate: number) {
  const lead: Float32Array[] = [];
  let capture: VoiceCapture | null = null;
  let voiced = 0;
  let quiet = 0;
  return (frame: Float32Array): Uint8Array | 'long' | null => {
    const loud = levelOf(frame) >= 0.1; // roughly −39 dBFS
    const seconds = frame.length / rate;
    if (!capture) {
      if (!loud) {
        lead.push(frame);
        if (lead.length > Math.ceil(0.18 / seconds)) lead.shift();
        return null;
      }
      capture = new VoiceCapture({ rate, maxSeconds: 12 });
      for (const chunk of lead) capture.push(chunk);
      lead.length = 0;
    }
    if (!capture.push(frame)) return 'long';
    if (loud) voiced += seconds;
    quiet = loud ? 0 : quiet + seconds;
    if (quiet < 0.8) return null;
    const wav = voiced >= 0.3 ? capture.wav() : null;
    capture = null;
    voiced = quiet = 0;
    return wav;
  };
}

interface CaptureOptions {
  signal: AbortSignal;
  valid: () => boolean;
  ready: () => void;
  check: (wav: Uint8Array) => Promise<void>;
  stop: (reason: 'denied' | 'long' | 'failed') => void;
}

/** One stream per consent. The worklet supplies mono samples, never a browser speech service. */
export async function captureRoomSpeech({ signal, valid, ready, check, stop }: CaptureOptions) {
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  let pending: Uint8Array | null = null;
  const release = () => {
    for (const track of stream?.getTracks() ?? []) track.stop();
    pending?.fill(0);
    if (node) {
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    }
    source?.disconnect();
    void context?.close().catch(() => {});
  };
  signal.addEventListener('abort', release, { once: true });
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    // The browser's permission prompt can outlast the dialog or the whole listening period.
    if (signal.aborted) return release();
    if (!valid()) return;
    const [track] = stream.getAudioTracks();
    if (track?.readyState !== 'live') return stop('denied');
    track.addEventListener('ended', () => stop('denied'), { signal });
    context = new AudioContext();
    if (context.state === 'suspended') await context.resume();
    if (!valid()) return;
    await context.audioWorklet.addModule(WORKLET.href);
    if (!valid()) return;
    const take = roomSpeechGate(context.sampleRate);
    source = context.createMediaStreamSource(stream);
    node = new AudioWorkletNode(context, 'whombat-capture');
    node.addEventListener('processorerror', () => stop('denied'), { signal });
    node.port.onmessage = async ({ data }: MessageEvent<Float32Array>) => {
      if (pending || !valid()) return;
      const wav = take(data);
      if (!wav) return;
      if (wav === 'long') return stop('long');
      pending = wav;
      track.enabled = false;
      try {
        await check(wav);
      } catch {
        if (!signal.aborted) stop('failed');
      } finally {
        wav.fill(0);
        pending = null;
        if (!signal.aborted) track.enabled = true;
      }
    };
    source.connect(node);
    // The shared worklet writes silence to its output. Connecting it keeps browsers pulling frames.
    node.connect(context.destination);
    ready();
  } catch {
    if (!signal.aborted) stop('denied');
  }
}
