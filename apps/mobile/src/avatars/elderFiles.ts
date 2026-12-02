/**
 * The council's paintings, as the phone bundles them (app council-phone.md): each elder in each pose, each elder's face
 * and the burrow's wall. Metro reads `@3x` as a scale and bundles each painting's 2× and 3× files together, so a phone
 * shows the one for its screen. Metro needs each `require` literal.
 */
import type { ElderName, ElderPose } from '@whombat/avatars';
import type { ImageSourcePropType } from 'react-native';

export const ELDER_FILES: Record<ElderName, Record<ElderPose, ImageSourcePropType>> = {
  scholar: {
    waiting: require('@whombat/avatars/art/council/scholar-waiting@3x.webp') as ImageSourcePropType,
    thinking: require('@whombat/avatars/art/council/scholar-thinking@3x.webp') as ImageSourcePropType,
    answered: require('@whombat/avatars/art/council/scholar-answered@3x.webp') as ImageSourcePropType,
    agrees: require('@whombat/avatars/art/council/scholar-agrees@3x.webp') as ImageSourcePropType,
    doubts: require('@whombat/avatars/art/council/scholar-doubts@3x.webp') as ImageSourcePropType,
    resting: require('@whombat/avatars/art/council/scholar-resting@3x.webp') as ImageSourcePropType,
  },
  tinker: {
    waiting: require('@whombat/avatars/art/council/tinker-waiting@3x.webp') as ImageSourcePropType,
    thinking: require('@whombat/avatars/art/council/tinker-thinking@3x.webp') as ImageSourcePropType,
    answered: require('@whombat/avatars/art/council/tinker-answered@3x.webp') as ImageSourcePropType,
    agrees: require('@whombat/avatars/art/council/tinker-agrees@3x.webp') as ImageSourcePropType,
    doubts: require('@whombat/avatars/art/council/tinker-doubts@3x.webp') as ImageSourcePropType,
    resting: require('@whombat/avatars/art/council/tinker-resting@3x.webp') as ImageSourcePropType,
  },
  weaver: {
    waiting: require('@whombat/avatars/art/council/weaver-waiting@3x.webp') as ImageSourcePropType,
    thinking: require('@whombat/avatars/art/council/weaver-thinking@3x.webp') as ImageSourcePropType,
    answered: require('@whombat/avatars/art/council/weaver-answered@3x.webp') as ImageSourcePropType,
    agrees: require('@whombat/avatars/art/council/weaver-agrees@3x.webp') as ImageSourcePropType,
    doubts: require('@whombat/avatars/art/council/weaver-doubts@3x.webp') as ImageSourcePropType,
    resting: require('@whombat/avatars/art/council/weaver-resting@3x.webp') as ImageSourcePropType,
  },
  wanderer: {
    waiting: require('@whombat/avatars/art/council/wanderer-waiting@3x.webp') as ImageSourcePropType,
    thinking: require('@whombat/avatars/art/council/wanderer-thinking@3x.webp') as ImageSourcePropType,
    answered: require('@whombat/avatars/art/council/wanderer-answered@3x.webp') as ImageSourcePropType,
    agrees: require('@whombat/avatars/art/council/wanderer-agrees@3x.webp') as ImageSourcePropType,
    doubts: require('@whombat/avatars/art/council/wanderer-doubts@3x.webp') as ImageSourcePropType,
    resting: require('@whombat/avatars/art/council/wanderer-resting@3x.webp') as ImageSourcePropType,
  },
};

/** Each elder's smiling head, 96 × 96: the council's small round faces. */
export const ELDER_FACE_FILES: Record<ElderName, ImageSourcePropType> = {
  scholar: require('@whombat/avatars/art/council/scholar-face.webp') as ImageSourcePropType,
  tinker: require('@whombat/avatars/art/council/tinker-face.webp') as ImageSourcePropType,
  weaver: require('@whombat/avatars/art/council/weaver-face.webp') as ImageSourcePropType,
  wanderer: require('@whombat/avatars/art/council/wanderer-face.webp') as ImageSourcePropType,
};

/** The burrow's wall behind the elders, 1536 × 512 (3:1). */
export const COUNCIL_ROOM_FILE = require('@whombat/avatars/art/council/room.webp') as ImageSourcePropType;
