/**
 * Dusty dressed for each way of talking, as the phone bundles him (Settings → Agent → Way of talking); his friends' are
 * in `lookFiles.ts`. Metro needs each `require` literal.
 */
import { type AvatarLook, friendOf } from '@whombat/avatars/looks';
import type { VoiceFace } from '@whombat/avatars/voice-urls';
import type { ImageSourcePropType } from 'react-native';
import { LOOK_VOICE_FILES } from './lookFiles';

export const VOICE_FILES: Record<VoiceFace, ImageSourcePropType> = {
  dusty: require('@whombat/avatars/art/voices/dusty.webp') as ImageSourcePropType,
  banjo: require('@whombat/avatars/art/voices/banjo.webp') as ImageSourcePropType,
  neo: require('@whombat/avatars/art/voices/neo.webp') as ImageSourcePropType,
  hazel: require('@whombat/avatars/art/voices/hazel.webp') as ImageSourcePropType,
};

/** The agent's `look` dressed for a way of talking: the friend's own, or Dusty's where the friend has none yet. */
export function voiceFileFor(face: VoiceFace, look?: AvatarLook | null): ImageSourcePropType {
  const friend = friendOf(look);
  return (friend ? LOOK_VOICE_FILES[friend][face] : undefined) ?? VOICE_FILES[face];
}
