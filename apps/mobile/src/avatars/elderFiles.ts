/**
 * The elders' faces, as the phone bundles them (app archive/council-phone.md): the small round faces the job and hand-over
 * views show while T3 Code's own council reviews its work. Metro needs each `require` literal.
 */
import type { ElderName } from '@whombat/avatars';
import type { ImageSourcePropType } from 'react-native';

/** Each elder's smiling head, 96 × 96: the council's small round faces. */
export const ELDER_FACE_FILES: Record<ElderName, ImageSourcePropType> = {
  scholar: require('@whombat/avatars/art/council/scholar-face.webp') as ImageSourcePropType,
  tinker: require('@whombat/avatars/art/council/tinker-face.webp') as ImageSourcePropType,
  weaver: require('@whombat/avatars/art/council/weaver-face.webp') as ImageSourcePropType,
  wanderer: require('@whombat/avatars/art/council/wanderer-face.webp') as ImageSourcePropType,
};
