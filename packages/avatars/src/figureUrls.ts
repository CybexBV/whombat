/**
 * The figures' files for the web. Vite turns each `new URL('../art/figures/…', import.meta.url)` into a hashed asset
 * served immutable, so a new picture gets a new URL. The paths must stay literal for Vite to see them.
 */
import type { FigurePose } from './figures';

export interface FigureFiles {
  /** 400 × 600: a figure up to 300 px tall on a 2× screen. */
  x2: string;
  /** 600 × 900, for 3× screens. */
  x3: string;
}

export const FIGURE_URLS: Record<FigurePose, FigureFiles> = {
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
};

/** A figure's `srcSet`: the 600 px tall file for 2× and the 900 px one for 3×. */
export function figureSrcSet(pose: FigurePose): string {
  const f = FIGURE_URLS[pose];
  return `${f.x2} 2x, ${f.x3} 3x`;
}
