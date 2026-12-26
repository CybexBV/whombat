/**
 * The web app's catalogs for the repository's i18n checks and exports (`scripts/i18n/registry.ts`): the page's own words
 * and its parts, all together. Runtime code never imports this file: it would put every part and the Dutch words in
 * every English page. The app reads `en.ts` directly and loads the parts and the Dutch only when shown (`parts.ts`,
 * `provider.tsx`).
 */
import { EN_BOOT } from './en';
import { EN_FINANCE } from './en-finance';
import { EN_HOME_ROOM_MIC } from './en-home-room-mic';
import { EN_PIXEL } from './en-pixel';
import { EN_SERVERS } from './en-servers';
import { NL as NL_BOOT } from './nl';
import { NL_FINANCE } from './nl-finance';
import { NL_HOME_ROOM_MIC } from './nl-home-room-mic';
import { NL_PIXEL } from './nl-pixel';
import { NL_SERVERS } from './nl-servers';

export const EN = { ...EN_BOOT, ...EN_SERVERS, ...EN_FINANCE, ...EN_PIXEL, ...EN_HOME_ROOM_MIC } as const;
export const NL = { ...NL_BOOT, ...NL_SERVERS, ...NL_FINANCE, ...NL_PIXEL, ...NL_HOME_ROOM_MIC } as const;
