/**
 * The daily paintings' files for the web, as `FIGURE_URLS` (the same canvas, 2:3). Vite turns each literal
 * `new URL('../art/daily/…', import.meta.url)` into a hashed asset, fetched only on the day it shows.
 */
import type { DailyFigure } from './daily';
import type { FigureFiles } from './figureUrls';

export const DAILY_URLS: Record<DailyFigure, FigureFiles> = {
  fishing: {
    x2: new URL('../art/daily/fishing@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/fishing@3x.webp', import.meta.url).href,
  },
  juggling: {
    x2: new URL('../art/daily/juggling@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/juggling@3x.webp', import.meta.url).href,
  },
  banjo: {
    x2: new URL('../art/daily/banjo@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/banjo@3x.webp', import.meta.url).href,
  },
  kite: {
    x2: new URL('../art/daily/kite@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/kite@3x.webp', import.meta.url).href,
  },
  campfire: {
    x2: new URL('../art/daily/campfire@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/campfire@3x.webp', import.meta.url).href,
  },
  telescope: {
    x2: new URL('../art/daily/telescope@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/telescope@3x.webp', import.meta.url).href,
  },
  easel: {
    x2: new URL('../art/daily/easel@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/easel@3x.webp', import.meta.url).href,
  },
  knitting: {
    x2: new URL('../art/daily/knitting@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/knitting@3x.webp', import.meta.url).href,
  },
  skateboard: {
    x2: new URL('../art/daily/skateboard@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/skateboard@3x.webp', import.meta.url).href,
  },
  carrot: {
    x2: new URL('../art/daily/carrot@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/carrot@3x.webp', import.meta.url).href,
  },
  baking: {
    x2: new URL('../art/daily/baking@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/baking@3x.webp', import.meta.url).href,
  },
  yoga: {
    x2: new URL('../art/daily/yoga@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/yoga@3x.webp', import.meta.url).href,
  },
  dancing: {
    x2: new URL('../art/daily/dancing@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/dancing@3x.webp', import.meta.url).href,
  },
  deckchair: {
    x2: new URL('../art/daily/deckchair@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/deckchair@3x.webp', import.meta.url).href,
  },
  bubbles: {
    x2: new URL('../art/daily/bubbles@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/bubbles@3x.webp', import.meta.url).href,
  },
  plane: {
    x2: new URL('../art/daily/plane@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/plane@3x.webp', import.meta.url).href,
  },
  unicycle: {
    x2: new URL('../art/daily/unicycle@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/unicycle@3x.webp', import.meta.url).href,
  },
  birdhouse: {
    x2: new URL('../art/daily/birdhouse@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/birdhouse@3x.webp', import.meta.url).href,
  },
  birdie: {
    x2: new URL('../art/daily/birdie@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/birdie@3x.webp', import.meta.url).href,
  },
  hoop: {
    x2: new URL('../art/daily/hoop@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/hoop@3x.webp', import.meta.url).href,
  },
  snowman: {
    x2: new URL('../art/daily/snowman@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/snowman@3x.webp', import.meta.url).href,
  },
  sandcastle: {
    x2: new URL('../art/daily/sandcastle@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/sandcastle@3x.webp', import.meta.url).href,
  },
  leaves: {
    x2: new URL('../art/daily/leaves@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/leaves@3x.webp', import.meta.url).href,
  },
  pumpkin: {
    x2: new URL('../art/daily/pumpkin@2x.webp', import.meta.url).href,
    x3: new URL('../art/daily/pumpkin@3x.webp', import.meta.url).href,
  },
};
