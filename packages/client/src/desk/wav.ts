import { DESK_VOICE_SAMPLE_WAV_MAX_BYTES, type DeskVoiceSample } from '@whombat/protocol/session';
import { fromBase64 } from '../svg';

/** Decodes a desk voice sample's WAV bytes, checking the header and size bound. */
export function deskSampleWav(sample: DeskVoiceSample): Uint8Array {
  const bytes = fromBase64(sample.audioWav);
  const tag = (at: number) => String.fromCharCode(...(bytes?.subarray(at, at + 4) ?? []));
  if (!bytes || bytes.byteLength > DESK_VOICE_SAMPLE_WAV_MAX_BYTES || tag(0) !== 'RIFF' || tag(8) !== 'WAVE')
    throw new Error('The voice sample isn’t a WAV.');
  return bytes;
}
