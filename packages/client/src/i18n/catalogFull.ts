/**
 * Full merged `@whombat/client` EN/NL catalogs (flat messages + all `./messages/` word trees).
 * Only imported by i18n checks/tests; runtime code uses `clientTree` and `catalogFlat` so bundlers
 * tree-shake unused word trees out of the boot bundle.
 */
import type { MessageValue } from '@whombat/core/i18n';
import { CLIENT_EN, CLIENT_NL, type ClientMessageKey } from './catalogFlat';
import { WORD_TREES } from './messages';

export const EN = { ...CLIENT_EN, ...WORD_TREES.en } as typeof CLIENT_EN;
export const NL: Record<ClientMessageKey, MessageValue> = { ...CLIENT_NL, ...WORD_TREES.nl };
