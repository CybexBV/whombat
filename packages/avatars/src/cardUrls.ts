/**
 * The cards' files for the web. Vite turns each `new URL('../art/cards/…', import.meta.url)` into a hashed asset served
 * immutable, so a new picture gets a new URL. The paths must stay literal for Vite to see them.
 */
import type { DustyCardId } from './cards';

export interface CardFiles {
  /** 720 × 340: crisp on both 2× and 3× screens without upscaling the 828 × 391 master. */
  x2: string;
}

export const CARD_URLS: Record<DustyCardId, CardFiles> = {
  nas: {
    x2: new URL('../art/cards/nas@2x.webp', import.meta.url).href,
  },
  rack: {
    x2: new URL('../art/cards/rack@2x.webp', import.meta.url).href,
  },
  minipc: {
    x2: new URL('../art/cards/minipc@2x.webp', import.meta.url).href,
  },
  tower: {
    x2: new URL('../art/cards/tower@2x.webp', import.meta.url).href,
  },
  mac: {
    x2: new URL('../art/cards/mac@2x.webp', import.meta.url).href,
  },
  screen: {
    x2: new URL('../art/cards/screen@2x.webp', import.meta.url).href,
  },
  asking: {
    x2: new URL('../art/cards/asking@2x.webp', import.meta.url).href,
  },
};

/** A card's `srcSet`: the 720 px file. */
export function cardSrcSet(card: DustyCardId): string {
  return `${CARD_URLS[card].x2} 2x`;
}
