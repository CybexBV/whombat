/**
 * The pictures' URLs for the web. Vite turns each `new URL('../art/…', import.meta.url)` into a hashed asset
 * (`/assets/dusty-idle-480-1a2b3c4d.webp`) served immutable, so a new picture gets a new URL. The paths must stay
 * literal for Vite to see them.
 */
import { type AvatarCrop, avatarVariant, type FaceState } from './index';
import { type AvatarLook, friendOf } from './looks';
import { LOOK_SMALL_URLS, LOOK_STATE_URLS } from './lookUrls';

/** Each state's three files. The small head is one file for every state (`SMALL_AVATAR_URL`). */
export interface StateUrls {
  'bust-160': string;
  'bust-480': string;
  head: string;
}

export const AVATAR_URLS: Record<FaceState, StateUrls> = {
  idle: {
    'bust-160': new URL('../art/dusty-idle-160.webp', import.meta.url).href,
    'bust-480': new URL('../art/dusty-idle-480.webp', import.meta.url).href,
    head: new URL('../art/dusty-idle-head.webp', import.meta.url).href,
  },
  listening: {
    'bust-160': new URL('../art/dusty-listening-160.webp', import.meta.url).href,
    'bust-480': new URL('../art/dusty-listening-480.webp', import.meta.url).href,
    head: new URL('../art/dusty-listening-head.webp', import.meta.url).href,
  },
  thinking: {
    'bust-160': new URL('../art/dusty-thinking-160.webp', import.meta.url).href,
    'bust-480': new URL('../art/dusty-thinking-480.webp', import.meta.url).href,
    head: new URL('../art/dusty-thinking-head.webp', import.meta.url).href,
  },
  working: {
    'bust-160': new URL('../art/dusty-working-160.webp', import.meta.url).href,
    'bust-480': new URL('../art/dusty-working-480.webp', import.meta.url).href,
    head: new URL('../art/dusty-working-head.webp', import.meta.url).href,
  },
  speaking: {
    'bust-160': new URL('../art/dusty-speaking-160.webp', import.meta.url).href,
    'bust-480': new URL('../art/dusty-speaking-480.webp', import.meta.url).href,
    head: new URL('../art/dusty-speaking-head.webp', import.meta.url).href,
  },
  needs: {
    'bust-160': new URL('../art/dusty-needs-160.webp', import.meta.url).href,
    'bust-480': new URL('../art/dusty-needs-480.webp', import.meta.url).href,
    head: new URL('../art/dusty-needs-head.webp', import.meta.url).href,
  },
  done: {
    'bust-160': new URL('../art/dusty-done-160.webp', import.meta.url).href,
    'bust-480': new URL('../art/dusty-done-480.webp', import.meta.url).href,
    head: new URL('../art/dusty-done-head.webp', import.meta.url).href,
  },
  sorry: {
    'bust-160': new URL('../art/dusty-sorry-160.webp', import.meta.url).href,
    'bust-480': new URL('../art/dusty-sorry-480.webp', import.meta.url).href,
    head: new URL('../art/dusty-sorry-head.webp', import.meta.url).href,
  },
  asleep: {
    'bust-160': new URL('../art/dusty-asleep-160.webp', import.meta.url).href,
    'bust-480': new URL('../art/dusty-asleep-480.webp', import.meta.url).href,
    head: new URL('../art/dusty-asleep-head.webp', import.meta.url).href,
  },
  welcome: {
    'bust-160': new URL('../art/dusty-welcome-160.webp', import.meta.url).href,
    'bust-480': new URL('../art/dusty-welcome-480.webp', import.meta.url).href,
    head: new URL('../art/dusty-welcome-head.webp', import.meta.url).href,
  },
  celebrate: {
    'bust-160': new URL('../art/dusty-celebrate-160.webp', import.meta.url).href,
    'bust-480': new URL('../art/dusty-celebrate-480.webp', import.meta.url).href,
    head: new URL('../art/dusty-celebrate-head.webp', import.meta.url).href,
  },
};

/** The small head, for 24 px and below in every state. */
export const SMALL_AVATAR_URL: string = new URL('../art/dusty-small.webp', import.meta.url).href;

/**
 * The URL of the picture the agent shows in `state` at `size`, as `look` draws it (Dusty by default). A picture a friend
 * lacks is Dusty's.
 */
export function avatarUrl(
  state: FaceState,
  size: number,
  crop: AvatarCrop = 'auto',
  look?: AvatarLook | null,
): string {
  const variant = avatarVariant(size, crop);
  const friend = friendOf(look);
  if (variant === 'small') return (friend && LOOK_SMALL_URLS[friend]) || SMALL_AVATAR_URL;
  return (friend && LOOK_STATE_URLS[friend][state]?.[variant]) || AVATAR_URLS[state][variant];
}
