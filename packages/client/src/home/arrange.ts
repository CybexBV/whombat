/**
 * The words for what a tile shows and its size, which the screen editor's widgets use (`desk/screens.ts`).
 */
import type { OverviewTileSize } from '@whombat/core';
import { clientTranslator, EN } from '../i18n/catalog';

export const ARRANGE_WORDS = {
  shows: EN['arrange.shows'],
  reading: EN['arrange.reading'],
  couldntRead: EN['arrange.couldntRead'],
  sizes: { s: EN['arrange.sizes.s'], w: EN['arrange.sizes.w'], l: EN['arrange.sizes.l'] } satisfies Record<
    OverviewTileSize,
    string
  >,
} as const;

export function arrangeWords(locale?: string | null) {
  const tr = clientTranslator(locale);
  if (tr.language === 'en') return ARRANGE_WORDS;
  return {
    shows: tr.t('arrange.shows'),
    reading: tr.t('arrange.reading'),
    couldntRead: tr.t('arrange.couldntRead'),
    sizes: {
      s: tr.t('arrange.sizes.s'),
      w: tr.t('arrange.sizes.w'),
      l: tr.t('arrange.sizes.l'),
    },
  };
}
