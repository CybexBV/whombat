/**
 * Every part's words at once (`parts.ts`), for tests, which draw a screen on its own without the route that would fetch
 * its words. Every page Vite serves or builds gets `null` instead (`vite.config.ts`, `lazyWordParts`), so a page
 * fetches each part with the screens that show it.
 */
import { EN_FINANCE } from './en-finance';
import { EN_PIXEL } from './en-pixel';
import { EN_SERVERS } from './en-servers';
import { NL_FINANCE } from './nl-finance';
import { NL_PIXEL } from './nl-pixel';
import { NL_SERVERS } from './nl-servers';

export const EAGER_PARTS = {
  en: { finance: EN_FINANCE, servers: EN_SERVERS, pixel: EN_PIXEL },
  nl: { finance: NL_FINANCE, servers: NL_SERVERS, pixel: NL_PIXEL },
} as const;
