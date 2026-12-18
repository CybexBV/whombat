/**
 * Agent pictures across all looks on the phone (Whombat): a friend's own file when the agent looks like one
 * (`lookFiles.ts`), else Dusty's (`dustyFiles.ts`).
 */
import { type AvatarCrop, type AvatarLook, avatarVariant, type FaceState, friendOf } from '@whombat/avatars';
import type { ImageSourcePropType } from 'react-native';
import { AVATAR_FILES, SMALL_AVATAR_FILE } from './dustyFiles';
import { LOOK_SMALL_FILES, LOOK_STATE_FILES } from './lookFiles';

export { AVATAR_FILES, SMALL_AVATAR_FILE };

/**
 * The picture the agent shows in `state` at `size`, in its `look`: the friend's own file, or Dusty's where the friend
 * has none yet (and for Dusty).
 */
export function avatarSource(
  state: FaceState,
  size: number,
  crop: AvatarCrop = 'auto',
  look?: AvatarLook | null,
): ImageSourcePropType {
  const variant = avatarVariant(size, crop);
  const friend = friendOf(look);
  if (variant === 'small') return (friend ? LOOK_SMALL_FILES[friend] : undefined) ?? SMALL_AVATAR_FILE;
  return (friend ? LOOK_STATE_FILES[friend][state]?.[variant] : undefined) ?? AVATAR_FILES[state][variant];
}
