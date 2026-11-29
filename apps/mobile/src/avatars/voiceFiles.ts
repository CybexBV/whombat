/**
 * Dusty dressed for each way of talking, as the phone bundles him (Settings → Agent → Way of talking). Metro needs each
 * `require` literal.
 */
import type { VoiceFace } from '@whombat/avatars/voice-urls';
import type { ImageSourcePropType } from 'react-native';

export const VOICE_FILES: Record<VoiceFace, ImageSourcePropType> = {
  dusty: require('@whombat/avatars/art/voices/dusty.webp') as ImageSourcePropType,
  banjo: require('@whombat/avatars/art/voices/banjo.webp') as ImageSourcePropType,
  neo: require('@whombat/avatars/art/voices/neo.webp') as ImageSourcePropType,
  hazel: require('@whombat/avatars/art/voices/hazel.webp') as ImageSourcePropType,
};
