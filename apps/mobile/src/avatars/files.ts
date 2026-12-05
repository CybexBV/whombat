/**
 * Dusty's pictures on the phone: Metro bundles each WebP file of `@whombat/avatars/art` as an image asset, so they
 * ship inside the app and draw with no network, the same files the web serves. Which file shows is
 * `@whombat/avatars`' `avatarVariant`; a friend's own file when the agent looks like one (`lookFiles.ts`), else Dusty's.
 */
import { type AvatarCrop, type AvatarLook, avatarVariant, type FaceState, friendOf } from '@whombat/avatars';
import asleep_160 from '@whombat/avatars/art/dusty-asleep-160.webp';
import asleep_480 from '@whombat/avatars/art/dusty-asleep-480.webp';
import asleep_head from '@whombat/avatars/art/dusty-asleep-head.webp';
import celebrate_160 from '@whombat/avatars/art/dusty-celebrate-160.webp';
import celebrate_480 from '@whombat/avatars/art/dusty-celebrate-480.webp';
import celebrate_head from '@whombat/avatars/art/dusty-celebrate-head.webp';
import done_160 from '@whombat/avatars/art/dusty-done-160.webp';
import done_480 from '@whombat/avatars/art/dusty-done-480.webp';
import done_head from '@whombat/avatars/art/dusty-done-head.webp';
import idle_160 from '@whombat/avatars/art/dusty-idle-160.webp';
import idle_480 from '@whombat/avatars/art/dusty-idle-480.webp';
import idle_head from '@whombat/avatars/art/dusty-idle-head.webp';
import listening_160 from '@whombat/avatars/art/dusty-listening-160.webp';
import listening_480 from '@whombat/avatars/art/dusty-listening-480.webp';
import listening_head from '@whombat/avatars/art/dusty-listening-head.webp';
import needs_160 from '@whombat/avatars/art/dusty-needs-160.webp';
import needs_480 from '@whombat/avatars/art/dusty-needs-480.webp';
import needs_head from '@whombat/avatars/art/dusty-needs-head.webp';
import small from '@whombat/avatars/art/dusty-small.webp';
import sorry_160 from '@whombat/avatars/art/dusty-sorry-160.webp';
import sorry_480 from '@whombat/avatars/art/dusty-sorry-480.webp';
import sorry_head from '@whombat/avatars/art/dusty-sorry-head.webp';
import speaking_160 from '@whombat/avatars/art/dusty-speaking-160.webp';
import speaking_480 from '@whombat/avatars/art/dusty-speaking-480.webp';
import speaking_head from '@whombat/avatars/art/dusty-speaking-head.webp';
import thinking_160 from '@whombat/avatars/art/dusty-thinking-160.webp';
import thinking_480 from '@whombat/avatars/art/dusty-thinking-480.webp';
import thinking_head from '@whombat/avatars/art/dusty-thinking-head.webp';
import welcome_160 from '@whombat/avatars/art/dusty-welcome-160.webp';
import welcome_480 from '@whombat/avatars/art/dusty-welcome-480.webp';
import welcome_head from '@whombat/avatars/art/dusty-welcome-head.webp';
import working_160 from '@whombat/avatars/art/dusty-working-160.webp';
import working_480 from '@whombat/avatars/art/dusty-working-480.webp';
import working_head from '@whombat/avatars/art/dusty-working-head.webp';
import type { ImageSourcePropType } from 'react-native';
import { LOOK_SMALL_FILES, LOOK_STATE_FILES } from './lookFiles';

/** Each state's three files; the small head is one file for every state. */
export const AVATAR_FILES: Record<
  FaceState,
  Record<'bust-160' | 'bust-480' | 'head', ImageSourcePropType>
> = {
  idle: { 'bust-160': idle_160, 'bust-480': idle_480, head: idle_head },
  listening: { 'bust-160': listening_160, 'bust-480': listening_480, head: listening_head },
  thinking: { 'bust-160': thinking_160, 'bust-480': thinking_480, head: thinking_head },
  working: { 'bust-160': working_160, 'bust-480': working_480, head: working_head },
  speaking: { 'bust-160': speaking_160, 'bust-480': speaking_480, head: speaking_head },
  needs: { 'bust-160': needs_160, 'bust-480': needs_480, head: needs_head },
  done: { 'bust-160': done_160, 'bust-480': done_480, head: done_head },
  sorry: { 'bust-160': sorry_160, 'bust-480': sorry_480, head: sorry_head },
  asleep: { 'bust-160': asleep_160, 'bust-480': asleep_480, head: asleep_head },
  welcome: { 'bust-160': welcome_160, 'bust-480': welcome_480, head: welcome_head },
  celebrate: { 'bust-160': celebrate_160, 'bust-480': celebrate_480, head: celebrate_head },
};

export const SMALL_AVATAR_FILE: ImageSourcePropType = small;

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
