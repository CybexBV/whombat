/**
 * The characters an agent can look like (Whombat docs/decisions/agent-looks.md): Dusty and his four friends. Someone
 * with several Whombats gives each one's agent its own look, so they can tell them apart. Each friend has the same set
 * of pictures as Dusty (every state, the small head, the ways of talking, the cards, the figures and the daily
 * paintings) in `art/looks/<look>/`, apart from the few that are Dusty's own story: the welcome figure (the first
 * screen, before a Whombat is known) and the burrow's figures (the installer). Those, and any picture a friend lacks,
 * show Dusty's.
 *
 * Pure and self-contained like `index.ts`: the looks are the contracts' (`AGENT_LOOKS`), pinned by `looks.test.ts`.
 */
import { FIGURE_MOMENTS, FIGURE_POSES, type FigureName } from './figures';

/** Every look, Dusty first (contracts `AGENT_LOOKS`, in their order). */
export const AVATAR_LOOKS = ['dusty', 'penny', 'clover', 'bram', 'romy'] as const;
export type AvatarLook = (typeof AVATAR_LOOKS)[number];

/** Dusty's friends: the looks with their own folder in `art/looks/`. */
export const FRIEND_LOOKS = ['penny', 'clover', 'bram', 'romy'] as const;
export type FriendLook = (typeof FRIEND_LOOKS)[number];

/** The look an agent has until someone picks another (contracts `DEFAULT_AGENT_LOOK`). */
export const DEFAULT_AVATAR_LOOK: AvatarLook = 'dusty';

export function isAvatarLook(value: unknown): value is AvatarLook {
  return typeof value === 'string' && (AVATAR_LOOKS as readonly string[]).includes(value);
}

/** A stored or sent look as the pictures take it: one this version doesn't know (or none) draws Dusty. */
export function avatarLookOf(value: unknown): AvatarLook {
  return isAvatarLook(value) ? value : DEFAULT_AVATAR_LOOK;
}

/** A friend's look, or null for Dusty: where the friends' own files are. */
export function friendOf(look: AvatarLook | null | undefined): FriendLook | null {
  return look && look !== 'dusty' && isAvatarLook(look) ? look : null;
}

/** The figures each friend has: every time of day and every quiet moment but the welcome. */
export const FRIEND_FIGURES: readonly FigureName[] = [
  ...FIGURE_POSES,
  ...FIGURE_MOMENTS.filter((moment) => moment !== 'welcome'),
];
