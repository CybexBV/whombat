/**
 * The figures' files for the web. Vite turns each `new URL('../art/figures/…', import.meta.url)` into a hashed asset
 * served immutable, so a new picture gets a new URL. The paths must stay literal for Vite to see them.
 */
import type { AnyFigure } from './figures';

export interface FigureFiles {
  /** 400 × 600: a figure up to 300 px tall on a 2× screen. */
  x2: string;
  /** 600 × 900, for 3× screens. */
  x3: string;
}

export const FIGURE_URLS: Record<AnyFigure, FigureFiles> = {
  morning: {
    x2: new URL('../art/figures/morning@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/morning@3x.webp', import.meta.url).href,
  },
  day: {
    x2: new URL('../art/figures/day@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/day@3x.webp', import.meta.url).href,
  },
  evening: {
    x2: new URL('../art/figures/evening@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/evening@3x.webp', import.meta.url).href,
  },
  night: {
    x2: new URL('../art/figures/night@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/night@3x.webp', import.meta.url).href,
  },
  resting: {
    x2: new URL('../art/figures/resting@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/resting@3x.webp', import.meta.url).href,
  },
  searching: {
    x2: new URL('../art/figures/searching@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/searching@3x.webp', import.meta.url).href,
  },
  planning: {
    x2: new URL('../art/figures/planning@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/planning@3x.webp', import.meta.url).href,
  },
  toolbox: {
    x2: new URL('../art/figures/toolbox@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/toolbox@3x.webp', import.meta.url).href,
  },
  crate: {
    x2: new URL('../art/figures/crate@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/crate@3x.webp', import.meta.url).href,
  },
  unplugged: {
    x2: new URL('../art/figures/unplugged@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/unplugged@3x.webp', import.meta.url).href,
  },
  puzzled: {
    x2: new URL('../art/figures/puzzled@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/puzzled@3x.webp', import.meta.url).href,
  },
  cheering: {
    x2: new URL('../art/figures/cheering@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/cheering@3x.webp', import.meta.url).href,
  },
  welcome: {
    x2: new URL('../art/figures/welcome@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/welcome@3x.webp', import.meta.url).href,
  },
  spade: {
    x2: new URL('../art/figures/spade@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/spade@3x.webp', import.meta.url).href,
  },
  digging: {
    x2: new URL('../art/figures/digging@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/digging@3x.webp', import.meta.url).href,
  },
  dug: {
    x2: new URL('../art/figures/dug@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/dug@3x.webp', import.meta.url).href,
  },
  presenting: {
    x2: new URL('../art/figures/presenting@2x.webp', import.meta.url).href,
    x3: new URL('../art/figures/presenting@3x.webp', import.meta.url).href,
  },
};

/** A figure's `srcSet`: the 600 px tall file for 2× and the 900 px one for 3×. */
export function figureSrcSet(figure: AnyFigure): string {
  const f = FIGURE_URLS[figure];
  return `${f.x2} 2x, ${f.x3} 3x`;
}
