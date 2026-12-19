/**
 * The app's standing figures for the web, leaving out the installer-only burrow poses (`spade`, `digging`, `dug`,
 * `presenting`) so the web app never bundles artwork used only on the box's console screen.
 */
import type { FigureName } from './figures';
import type { FigureFiles } from './figureUrls';

export const APP_FIGURE_URLS: Record<FigureName, FigureFiles> = {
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
};
