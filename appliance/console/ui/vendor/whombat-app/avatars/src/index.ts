/**
 * @whombat/avatars: the agent's pictures, people's initials and the council's elders' names.
 *
 * The agent is the painted Dusty (Whombat docs/decisions/painted-dusty.md) or one of his four friends (its look,
 * agent-looks.md), shown as still pictures: one per state, exported into `art/` (the friends' into `art/looks/<look>/`)
 * by `scripts/export-art.sh` from the approved masters in `docs/design-handoff/dusty/approved/`. Nothing moves. This module is pure (no asset imports) so the web, the phones,
 * the box's console and tests share the file choice. React DOM: `@whombat/avatars/react`; the web's hashed file URLs:
 * `@whombat/avatars/urls`; the phones `require()` the files themselves.
 *
 * Self-contained (no `@whombat/core`), so the appliance console can vendor `src/` and `art/` as they are: the faces
 * and looks are the contracts' (`AGENT_FACES`, `AGENT_LOOKS`), pinned by the tests.
 */

import { type AvatarLook, DEFAULT_AVATAR_LOOK, friendOf } from './looks';

export {
  HUMAN_INITIALS_COLOR,
  HUMAN_TONES,
  type HumanTone,
  initialsFontSize,
  initialsFor,
  normalizeInitials,
  toneFor,
} from './human';

/**
 * The five faces an agent may have stored (contracts `AGENT_FACES`), in the contracts' order. The face only chooses
 * the way the agent talks; which character is drawn is its look (`AVATAR_LOOKS`).
 */
export const AVATAR_FACES = ['dusty', 'banjo', 'neo', 'skipper', 'hazel'] as const;
export type AvatarFace = (typeof AVATAR_FACES)[number];

/** The face a new agent gets (contracts `DEFAULT_AGENT_FACE`). */
export const DEFAULT_AVATAR_FACE: AvatarFace = 'dusty';

export function isAvatarFace(value: unknown): value is AvatarFace {
  return typeof value === 'string' && (AVATAR_FACES as readonly string[]).includes(value);
}

/** What the agent is doing, as its picture shows it. Each state is its own picture. */
export const FACE_STATES = [
  'idle',
  'listening',
  'thinking',
  'working',
  'speaking',
  'needs',
  'done',
  'sorry',
  'asleep',
  'welcome',
  'celebrate',
] as const;
export type FaceState = (typeof FACE_STATES)[number];

export function isFaceState(value: unknown): value is FaceState {
  return typeof value === 'string' && (FACE_STATES as readonly string[]).includes(value);
}

/** `auto` picks the framing from the size. */
export type AvatarCrop = 'auto' | 'bust' | 'head';
/**
 * The files: the bust in two sizes, the state's head crop, and the small head (one picture for every state, simplified
 * so it still reads at 16 px).
 */
export const AVATAR_VARIANTS = ['bust-160', 'bust-480', 'head', 'small'] as const;
export type AvatarVariant = (typeof AVATAR_VARIANTS)[number];

/** The smallest size that shows the bust (`auto`). */
export const BUST_MIN_SIZE = 40;
/** From here the bust comes from the 480 px file; below it the 160 px file is sharp enough on a 3× screen. */
export const BUST_LARGE_MIN_SIZE = 54;
/** The largest size that shows the small head, whatever the crop. */
export const HEAD_SMALL_MAX_SIZE = 24;
/** The default rendered size, px. */
export const DEFAULT_AVATAR_SIZE = 40;

/** ≥ 40 → the bust; 25–39 → the head; ≤ 24 → the small head. A forced crop still takes the small head at 24 px and below. */
export function avatarVariant(size: number, crop: AvatarCrop = 'auto'): AvatarVariant {
  if (size <= HEAD_SMALL_MAX_SIZE) return 'small';
  const framing = crop === 'auto' ? (size >= BUST_MIN_SIZE ? 'bust' : 'head') : crop;
  if (framing === 'head') return 'head';
  return size >= BUST_LARGE_MIN_SIZE ? 'bust-480' : 'bust-160';
}

/**
 * A state's file for one variant, e.g. `dusty-thinking-head.webp`; the small head is `dusty-small.webp`. A friend's are
 * in its folder: `looks/penny/penny-thinking-head.webp`.
 */
export function avatarFileOf(
  state: FaceState,
  variant: AvatarVariant,
  look: AvatarLook = DEFAULT_AVATAR_LOOK,
): string {
  const friend = friendOf(look);
  const name = friend ?? 'dusty';
  const folder = friend ? `looks/${friend}/` : '';
  if (variant === 'small') return `${folder}${name}-small.webp`;
  const suffix = variant === 'head' ? 'head' : variant.slice('bust-'.length);
  return `${folder}${name}-${state}-${suffix}.webp`;
}

export {
  councilElders,
  ELDER_MARK_VIEWBOX,
  ELDER_OF_MAKER,
  ELDER_POSES,
  ELDER_RATIO,
  ELDERS,
  type ElderMaker,
  type ElderName,
  type ElderPose,
  elderAt,
  elderMakerOf,
  elderMarkSvg,
} from './elders';
export {
  AVATAR_LOOKS,
  type AvatarLook,
  avatarLookOf,
  DEFAULT_AVATAR_LOOK,
  FRIEND_FIGURES,
  FRIEND_LOOKS,
  type FriendLook,
  friendOf,
  isAvatarLook,
} from './looks';
