/**
 * The Dutch of `en-home-move.ts` (docs/decisions/i18n.md): empty like it, since the move's words are the client's.
 * Part of `NL` (`nl.ts`), so it loads with the Dutch chunk only.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_HOME_MOVE } from './en-home-move';

export const NL_HOME_MOVE = {} as const satisfies Record<keyof typeof EN_HOME_MOVE, MessageEntry>;
