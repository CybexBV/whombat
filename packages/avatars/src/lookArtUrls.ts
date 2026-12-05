/**
 * Dusty's friends' figures, daily paintings, cards and ways of talking for the web.
 * Written by `scripts/look-maps.mjs` from what `art/looks/` holds (export-art.sh runs it): don't edit it by hand. A
 * picture a friend lacks isn't here, and the apps show Dusty's in its place.
 */

import type { DustyCardId } from './cards';
import type { CardFiles } from './cardUrls';
import type { DailyFigure } from './daily';
import type { FigureName } from './figures';
import type { FigureFiles } from './figureUrls';
import type { FriendLook } from './looks';
import type { VoiceFace } from './voiceUrls';

export const LOOK_FIGURE_URLS: Readonly<Record<FriendLook, Partial<Record<FigureName, FigureFiles>>>> = {
  penny: {
    cheering: {
      x2: new URL('../art/looks/penny/figures/cheering@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/figures/cheering@3x.webp', import.meta.url).href,
    },
    crate: {
      x2: new URL('../art/looks/penny/figures/crate@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/figures/crate@3x.webp', import.meta.url).href,
    },
    day: {
      x2: new URL('../art/looks/penny/figures/day@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/figures/day@3x.webp', import.meta.url).href,
    },
    evening: {
      x2: new URL('../art/looks/penny/figures/evening@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/figures/evening@3x.webp', import.meta.url).href,
    },
    morning: {
      x2: new URL('../art/looks/penny/figures/morning@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/figures/morning@3x.webp', import.meta.url).href,
    },
    night: {
      x2: new URL('../art/looks/penny/figures/night@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/figures/night@3x.webp', import.meta.url).href,
    },
    planning: {
      x2: new URL('../art/looks/penny/figures/planning@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/figures/planning@3x.webp', import.meta.url).href,
    },
    puzzled: {
      x2: new URL('../art/looks/penny/figures/puzzled@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/figures/puzzled@3x.webp', import.meta.url).href,
    },
    resting: {
      x2: new URL('../art/looks/penny/figures/resting@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/figures/resting@3x.webp', import.meta.url).href,
    },
    searching: {
      x2: new URL('../art/looks/penny/figures/searching@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/figures/searching@3x.webp', import.meta.url).href,
    },
    toolbox: {
      x2: new URL('../art/looks/penny/figures/toolbox@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/figures/toolbox@3x.webp', import.meta.url).href,
    },
    unplugged: {
      x2: new URL('../art/looks/penny/figures/unplugged@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/figures/unplugged@3x.webp', import.meta.url).href,
    },
  },
  clover: {
    cheering: {
      x2: new URL('../art/looks/clover/figures/cheering@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/figures/cheering@3x.webp', import.meta.url).href,
    },
    crate: {
      x2: new URL('../art/looks/clover/figures/crate@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/figures/crate@3x.webp', import.meta.url).href,
    },
    day: {
      x2: new URL('../art/looks/clover/figures/day@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/figures/day@3x.webp', import.meta.url).href,
    },
    evening: {
      x2: new URL('../art/looks/clover/figures/evening@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/figures/evening@3x.webp', import.meta.url).href,
    },
    morning: {
      x2: new URL('../art/looks/clover/figures/morning@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/figures/morning@3x.webp', import.meta.url).href,
    },
    night: {
      x2: new URL('../art/looks/clover/figures/night@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/figures/night@3x.webp', import.meta.url).href,
    },
    planning: {
      x2: new URL('../art/looks/clover/figures/planning@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/figures/planning@3x.webp', import.meta.url).href,
    },
    puzzled: {
      x2: new URL('../art/looks/clover/figures/puzzled@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/figures/puzzled@3x.webp', import.meta.url).href,
    },
    resting: {
      x2: new URL('../art/looks/clover/figures/resting@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/figures/resting@3x.webp', import.meta.url).href,
    },
    searching: {
      x2: new URL('../art/looks/clover/figures/searching@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/figures/searching@3x.webp', import.meta.url).href,
    },
    toolbox: {
      x2: new URL('../art/looks/clover/figures/toolbox@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/figures/toolbox@3x.webp', import.meta.url).href,
    },
    unplugged: {
      x2: new URL('../art/looks/clover/figures/unplugged@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/figures/unplugged@3x.webp', import.meta.url).href,
    },
  },
  bram: {
    cheering: {
      x2: new URL('../art/looks/bram/figures/cheering@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/figures/cheering@3x.webp', import.meta.url).href,
    },
    crate: {
      x2: new URL('../art/looks/bram/figures/crate@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/figures/crate@3x.webp', import.meta.url).href,
    },
    day: {
      x2: new URL('../art/looks/bram/figures/day@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/figures/day@3x.webp', import.meta.url).href,
    },
    evening: {
      x2: new URL('../art/looks/bram/figures/evening@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/figures/evening@3x.webp', import.meta.url).href,
    },
    morning: {
      x2: new URL('../art/looks/bram/figures/morning@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/figures/morning@3x.webp', import.meta.url).href,
    },
    night: {
      x2: new URL('../art/looks/bram/figures/night@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/figures/night@3x.webp', import.meta.url).href,
    },
    planning: {
      x2: new URL('../art/looks/bram/figures/planning@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/figures/planning@3x.webp', import.meta.url).href,
    },
    puzzled: {
      x2: new URL('../art/looks/bram/figures/puzzled@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/figures/puzzled@3x.webp', import.meta.url).href,
    },
    resting: {
      x2: new URL('../art/looks/bram/figures/resting@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/figures/resting@3x.webp', import.meta.url).href,
    },
    searching: {
      x2: new URL('../art/looks/bram/figures/searching@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/figures/searching@3x.webp', import.meta.url).href,
    },
    toolbox: {
      x2: new URL('../art/looks/bram/figures/toolbox@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/figures/toolbox@3x.webp', import.meta.url).href,
    },
    unplugged: {
      x2: new URL('../art/looks/bram/figures/unplugged@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/figures/unplugged@3x.webp', import.meta.url).href,
    },
  },
  romy: {
    cheering: {
      x2: new URL('../art/looks/romy/figures/cheering@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/figures/cheering@3x.webp', import.meta.url).href,
    },
    crate: {
      x2: new URL('../art/looks/romy/figures/crate@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/figures/crate@3x.webp', import.meta.url).href,
    },
    day: {
      x2: new URL('../art/looks/romy/figures/day@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/figures/day@3x.webp', import.meta.url).href,
    },
    evening: {
      x2: new URL('../art/looks/romy/figures/evening@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/figures/evening@3x.webp', import.meta.url).href,
    },
    morning: {
      x2: new URL('../art/looks/romy/figures/morning@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/figures/morning@3x.webp', import.meta.url).href,
    },
    night: {
      x2: new URL('../art/looks/romy/figures/night@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/figures/night@3x.webp', import.meta.url).href,
    },
    planning: {
      x2: new URL('../art/looks/romy/figures/planning@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/figures/planning@3x.webp', import.meta.url).href,
    },
    puzzled: {
      x2: new URL('../art/looks/romy/figures/puzzled@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/figures/puzzled@3x.webp', import.meta.url).href,
    },
    resting: {
      x2: new URL('../art/looks/romy/figures/resting@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/figures/resting@3x.webp', import.meta.url).href,
    },
    searching: {
      x2: new URL('../art/looks/romy/figures/searching@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/figures/searching@3x.webp', import.meta.url).href,
    },
    toolbox: {
      x2: new URL('../art/looks/romy/figures/toolbox@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/figures/toolbox@3x.webp', import.meta.url).href,
    },
    unplugged: {
      x2: new URL('../art/looks/romy/figures/unplugged@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/figures/unplugged@3x.webp', import.meta.url).href,
    },
  },
};

export const LOOK_DAILY_URLS: Readonly<Record<FriendLook, Partial<Record<DailyFigure, FigureFiles>>>> = {
  penny: {
    baking: {
      x2: new URL('../art/looks/penny/daily/baking@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/baking@3x.webp', import.meta.url).href,
    },
    banjo: {
      x2: new URL('../art/looks/penny/daily/banjo@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/banjo@3x.webp', import.meta.url).href,
    },
    birdhouse: {
      x2: new URL('../art/looks/penny/daily/birdhouse@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/birdhouse@3x.webp', import.meta.url).href,
    },
    birdie: {
      x2: new URL('../art/looks/penny/daily/birdie@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/birdie@3x.webp', import.meta.url).href,
    },
    bubbles: {
      x2: new URL('../art/looks/penny/daily/bubbles@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/bubbles@3x.webp', import.meta.url).href,
    },
    campfire: {
      x2: new URL('../art/looks/penny/daily/campfire@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/campfire@3x.webp', import.meta.url).href,
    },
    carrot: {
      x2: new URL('../art/looks/penny/daily/carrot@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/carrot@3x.webp', import.meta.url).href,
    },
    dancing: {
      x2: new URL('../art/looks/penny/daily/dancing@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/dancing@3x.webp', import.meta.url).href,
    },
    deckchair: {
      x2: new URL('../art/looks/penny/daily/deckchair@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/deckchair@3x.webp', import.meta.url).href,
    },
    easel: {
      x2: new URL('../art/looks/penny/daily/easel@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/easel@3x.webp', import.meta.url).href,
    },
    fishing: {
      x2: new URL('../art/looks/penny/daily/fishing@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/fishing@3x.webp', import.meta.url).href,
    },
    hoop: {
      x2: new URL('../art/looks/penny/daily/hoop@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/hoop@3x.webp', import.meta.url).href,
    },
    juggling: {
      x2: new URL('../art/looks/penny/daily/juggling@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/juggling@3x.webp', import.meta.url).href,
    },
    kite: {
      x2: new URL('../art/looks/penny/daily/kite@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/kite@3x.webp', import.meta.url).href,
    },
    knitting: {
      x2: new URL('../art/looks/penny/daily/knitting@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/knitting@3x.webp', import.meta.url).href,
    },
    leaves: {
      x2: new URL('../art/looks/penny/daily/leaves@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/leaves@3x.webp', import.meta.url).href,
    },
    plane: {
      x2: new URL('../art/looks/penny/daily/plane@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/plane@3x.webp', import.meta.url).href,
    },
    pumpkin: {
      x2: new URL('../art/looks/penny/daily/pumpkin@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/pumpkin@3x.webp', import.meta.url).href,
    },
    sandcastle: {
      x2: new URL('../art/looks/penny/daily/sandcastle@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/sandcastle@3x.webp', import.meta.url).href,
    },
    skateboard: {
      x2: new URL('../art/looks/penny/daily/skateboard@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/skateboard@3x.webp', import.meta.url).href,
    },
    snowman: {
      x2: new URL('../art/looks/penny/daily/snowman@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/snowman@3x.webp', import.meta.url).href,
    },
    telescope: {
      x2: new URL('../art/looks/penny/daily/telescope@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/telescope@3x.webp', import.meta.url).href,
    },
    unicycle: {
      x2: new URL('../art/looks/penny/daily/unicycle@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/unicycle@3x.webp', import.meta.url).href,
    },
    yoga: {
      x2: new URL('../art/looks/penny/daily/yoga@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/daily/yoga@3x.webp', import.meta.url).href,
    },
  },
  clover: {
    baking: {
      x2: new URL('../art/looks/clover/daily/baking@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/baking@3x.webp', import.meta.url).href,
    },
    banjo: {
      x2: new URL('../art/looks/clover/daily/banjo@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/banjo@3x.webp', import.meta.url).href,
    },
    birdhouse: {
      x2: new URL('../art/looks/clover/daily/birdhouse@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/birdhouse@3x.webp', import.meta.url).href,
    },
    birdie: {
      x2: new URL('../art/looks/clover/daily/birdie@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/birdie@3x.webp', import.meta.url).href,
    },
    bubbles: {
      x2: new URL('../art/looks/clover/daily/bubbles@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/bubbles@3x.webp', import.meta.url).href,
    },
    campfire: {
      x2: new URL('../art/looks/clover/daily/campfire@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/campfire@3x.webp', import.meta.url).href,
    },
    carrot: {
      x2: new URL('../art/looks/clover/daily/carrot@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/carrot@3x.webp', import.meta.url).href,
    },
    dancing: {
      x2: new URL('../art/looks/clover/daily/dancing@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/dancing@3x.webp', import.meta.url).href,
    },
    deckchair: {
      x2: new URL('../art/looks/clover/daily/deckchair@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/deckchair@3x.webp', import.meta.url).href,
    },
    easel: {
      x2: new URL('../art/looks/clover/daily/easel@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/easel@3x.webp', import.meta.url).href,
    },
    fishing: {
      x2: new URL('../art/looks/clover/daily/fishing@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/fishing@3x.webp', import.meta.url).href,
    },
    hoop: {
      x2: new URL('../art/looks/clover/daily/hoop@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/hoop@3x.webp', import.meta.url).href,
    },
    juggling: {
      x2: new URL('../art/looks/clover/daily/juggling@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/juggling@3x.webp', import.meta.url).href,
    },
    kite: {
      x2: new URL('../art/looks/clover/daily/kite@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/kite@3x.webp', import.meta.url).href,
    },
    knitting: {
      x2: new URL('../art/looks/clover/daily/knitting@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/knitting@3x.webp', import.meta.url).href,
    },
    leaves: {
      x2: new URL('../art/looks/clover/daily/leaves@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/leaves@3x.webp', import.meta.url).href,
    },
    plane: {
      x2: new URL('../art/looks/clover/daily/plane@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/plane@3x.webp', import.meta.url).href,
    },
    pumpkin: {
      x2: new URL('../art/looks/clover/daily/pumpkin@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/pumpkin@3x.webp', import.meta.url).href,
    },
    sandcastle: {
      x2: new URL('../art/looks/clover/daily/sandcastle@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/sandcastle@3x.webp', import.meta.url).href,
    },
    skateboard: {
      x2: new URL('../art/looks/clover/daily/skateboard@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/skateboard@3x.webp', import.meta.url).href,
    },
    snowman: {
      x2: new URL('../art/looks/clover/daily/snowman@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/snowman@3x.webp', import.meta.url).href,
    },
    telescope: {
      x2: new URL('../art/looks/clover/daily/telescope@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/telescope@3x.webp', import.meta.url).href,
    },
    unicycle: {
      x2: new URL('../art/looks/clover/daily/unicycle@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/unicycle@3x.webp', import.meta.url).href,
    },
    yoga: {
      x2: new URL('../art/looks/clover/daily/yoga@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/daily/yoga@3x.webp', import.meta.url).href,
    },
  },
  bram: {
    baking: {
      x2: new URL('../art/looks/bram/daily/baking@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/baking@3x.webp', import.meta.url).href,
    },
    banjo: {
      x2: new URL('../art/looks/bram/daily/banjo@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/banjo@3x.webp', import.meta.url).href,
    },
    birdhouse: {
      x2: new URL('../art/looks/bram/daily/birdhouse@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/birdhouse@3x.webp', import.meta.url).href,
    },
    birdie: {
      x2: new URL('../art/looks/bram/daily/birdie@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/birdie@3x.webp', import.meta.url).href,
    },
    bubbles: {
      x2: new URL('../art/looks/bram/daily/bubbles@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/bubbles@3x.webp', import.meta.url).href,
    },
    campfire: {
      x2: new URL('../art/looks/bram/daily/campfire@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/campfire@3x.webp', import.meta.url).href,
    },
    carrot: {
      x2: new URL('../art/looks/bram/daily/carrot@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/carrot@3x.webp', import.meta.url).href,
    },
    dancing: {
      x2: new URL('../art/looks/bram/daily/dancing@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/dancing@3x.webp', import.meta.url).href,
    },
    deckchair: {
      x2: new URL('../art/looks/bram/daily/deckchair@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/deckchair@3x.webp', import.meta.url).href,
    },
    easel: {
      x2: new URL('../art/looks/bram/daily/easel@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/easel@3x.webp', import.meta.url).href,
    },
    fishing: {
      x2: new URL('../art/looks/bram/daily/fishing@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/fishing@3x.webp', import.meta.url).href,
    },
    hoop: {
      x2: new URL('../art/looks/bram/daily/hoop@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/hoop@3x.webp', import.meta.url).href,
    },
    juggling: {
      x2: new URL('../art/looks/bram/daily/juggling@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/juggling@3x.webp', import.meta.url).href,
    },
    kite: {
      x2: new URL('../art/looks/bram/daily/kite@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/kite@3x.webp', import.meta.url).href,
    },
    knitting: {
      x2: new URL('../art/looks/bram/daily/knitting@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/knitting@3x.webp', import.meta.url).href,
    },
    leaves: {
      x2: new URL('../art/looks/bram/daily/leaves@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/leaves@3x.webp', import.meta.url).href,
    },
    plane: {
      x2: new URL('../art/looks/bram/daily/plane@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/plane@3x.webp', import.meta.url).href,
    },
    pumpkin: {
      x2: new URL('../art/looks/bram/daily/pumpkin@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/pumpkin@3x.webp', import.meta.url).href,
    },
    sandcastle: {
      x2: new URL('../art/looks/bram/daily/sandcastle@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/sandcastle@3x.webp', import.meta.url).href,
    },
    skateboard: {
      x2: new URL('../art/looks/bram/daily/skateboard@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/skateboard@3x.webp', import.meta.url).href,
    },
    snowman: {
      x2: new URL('../art/looks/bram/daily/snowman@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/snowman@3x.webp', import.meta.url).href,
    },
    telescope: {
      x2: new URL('../art/looks/bram/daily/telescope@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/telescope@3x.webp', import.meta.url).href,
    },
    unicycle: {
      x2: new URL('../art/looks/bram/daily/unicycle@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/unicycle@3x.webp', import.meta.url).href,
    },
    yoga: {
      x2: new URL('../art/looks/bram/daily/yoga@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/daily/yoga@3x.webp', import.meta.url).href,
    },
  },
  romy: {
    baking: {
      x2: new URL('../art/looks/romy/daily/baking@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/baking@3x.webp', import.meta.url).href,
    },
    banjo: {
      x2: new URL('../art/looks/romy/daily/banjo@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/banjo@3x.webp', import.meta.url).href,
    },
    birdhouse: {
      x2: new URL('../art/looks/romy/daily/birdhouse@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/birdhouse@3x.webp', import.meta.url).href,
    },
    birdie: {
      x2: new URL('../art/looks/romy/daily/birdie@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/birdie@3x.webp', import.meta.url).href,
    },
    bubbles: {
      x2: new URL('../art/looks/romy/daily/bubbles@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/bubbles@3x.webp', import.meta.url).href,
    },
    campfire: {
      x2: new URL('../art/looks/romy/daily/campfire@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/campfire@3x.webp', import.meta.url).href,
    },
    carrot: {
      x2: new URL('../art/looks/romy/daily/carrot@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/carrot@3x.webp', import.meta.url).href,
    },
    dancing: {
      x2: new URL('../art/looks/romy/daily/dancing@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/dancing@3x.webp', import.meta.url).href,
    },
    deckchair: {
      x2: new URL('../art/looks/romy/daily/deckchair@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/deckchair@3x.webp', import.meta.url).href,
    },
    easel: {
      x2: new URL('../art/looks/romy/daily/easel@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/easel@3x.webp', import.meta.url).href,
    },
    fishing: {
      x2: new URL('../art/looks/romy/daily/fishing@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/fishing@3x.webp', import.meta.url).href,
    },
    hoop: {
      x2: new URL('../art/looks/romy/daily/hoop@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/hoop@3x.webp', import.meta.url).href,
    },
    juggling: {
      x2: new URL('../art/looks/romy/daily/juggling@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/juggling@3x.webp', import.meta.url).href,
    },
    kite: {
      x2: new URL('../art/looks/romy/daily/kite@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/kite@3x.webp', import.meta.url).href,
    },
    knitting: {
      x2: new URL('../art/looks/romy/daily/knitting@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/knitting@3x.webp', import.meta.url).href,
    },
    leaves: {
      x2: new URL('../art/looks/romy/daily/leaves@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/leaves@3x.webp', import.meta.url).href,
    },
    plane: {
      x2: new URL('../art/looks/romy/daily/plane@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/plane@3x.webp', import.meta.url).href,
    },
    pumpkin: {
      x2: new URL('../art/looks/romy/daily/pumpkin@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/pumpkin@3x.webp', import.meta.url).href,
    },
    sandcastle: {
      x2: new URL('../art/looks/romy/daily/sandcastle@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/sandcastle@3x.webp', import.meta.url).href,
    },
    skateboard: {
      x2: new URL('../art/looks/romy/daily/skateboard@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/skateboard@3x.webp', import.meta.url).href,
    },
    snowman: {
      x2: new URL('../art/looks/romy/daily/snowman@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/snowman@3x.webp', import.meta.url).href,
    },
    telescope: {
      x2: new URL('../art/looks/romy/daily/telescope@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/telescope@3x.webp', import.meta.url).href,
    },
    unicycle: {
      x2: new URL('../art/looks/romy/daily/unicycle@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/unicycle@3x.webp', import.meta.url).href,
    },
    yoga: {
      x2: new URL('../art/looks/romy/daily/yoga@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/daily/yoga@3x.webp', import.meta.url).href,
    },
  },
};

export const LOOK_CARD_URLS: Readonly<Record<FriendLook, Partial<Record<DustyCardId, CardFiles>>>> = {
  penny: {
    asking: {
      x2: new URL('../art/looks/penny/cards/asking@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/cards/asking@3x.webp', import.meta.url).href,
    },
    mac: {
      x2: new URL('../art/looks/penny/cards/mac@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/cards/mac@3x.webp', import.meta.url).href,
    },
    minipc: {
      x2: new URL('../art/looks/penny/cards/minipc@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/cards/minipc@3x.webp', import.meta.url).href,
    },
    nas: {
      x2: new URL('../art/looks/penny/cards/nas@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/cards/nas@3x.webp', import.meta.url).href,
    },
    rack: {
      x2: new URL('../art/looks/penny/cards/rack@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/cards/rack@3x.webp', import.meta.url).href,
    },
    screen: {
      x2: new URL('../art/looks/penny/cards/screen@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/cards/screen@3x.webp', import.meta.url).href,
    },
    tower: {
      x2: new URL('../art/looks/penny/cards/tower@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/penny/cards/tower@3x.webp', import.meta.url).href,
    },
  },
  clover: {
    asking: {
      x2: new URL('../art/looks/clover/cards/asking@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/cards/asking@3x.webp', import.meta.url).href,
    },
    mac: {
      x2: new URL('../art/looks/clover/cards/mac@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/cards/mac@3x.webp', import.meta.url).href,
    },
    minipc: {
      x2: new URL('../art/looks/clover/cards/minipc@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/cards/minipc@3x.webp', import.meta.url).href,
    },
    nas: {
      x2: new URL('../art/looks/clover/cards/nas@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/cards/nas@3x.webp', import.meta.url).href,
    },
    rack: {
      x2: new URL('../art/looks/clover/cards/rack@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/cards/rack@3x.webp', import.meta.url).href,
    },
    screen: {
      x2: new URL('../art/looks/clover/cards/screen@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/cards/screen@3x.webp', import.meta.url).href,
    },
    tower: {
      x2: new URL('../art/looks/clover/cards/tower@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/clover/cards/tower@3x.webp', import.meta.url).href,
    },
  },
  bram: {
    asking: {
      x2: new URL('../art/looks/bram/cards/asking@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/cards/asking@3x.webp', import.meta.url).href,
    },
    mac: {
      x2: new URL('../art/looks/bram/cards/mac@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/cards/mac@3x.webp', import.meta.url).href,
    },
    minipc: {
      x2: new URL('../art/looks/bram/cards/minipc@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/cards/minipc@3x.webp', import.meta.url).href,
    },
    nas: {
      x2: new URL('../art/looks/bram/cards/nas@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/cards/nas@3x.webp', import.meta.url).href,
    },
    rack: {
      x2: new URL('../art/looks/bram/cards/rack@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/cards/rack@3x.webp', import.meta.url).href,
    },
    screen: {
      x2: new URL('../art/looks/bram/cards/screen@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/cards/screen@3x.webp', import.meta.url).href,
    },
    tower: {
      x2: new URL('../art/looks/bram/cards/tower@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/bram/cards/tower@3x.webp', import.meta.url).href,
    },
  },
  romy: {
    asking: {
      x2: new URL('../art/looks/romy/cards/asking@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/cards/asking@3x.webp', import.meta.url).href,
    },
    mac: {
      x2: new URL('../art/looks/romy/cards/mac@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/cards/mac@3x.webp', import.meta.url).href,
    },
    minipc: {
      x2: new URL('../art/looks/romy/cards/minipc@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/cards/minipc@3x.webp', import.meta.url).href,
    },
    nas: {
      x2: new URL('../art/looks/romy/cards/nas@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/cards/nas@3x.webp', import.meta.url).href,
    },
    rack: {
      x2: new URL('../art/looks/romy/cards/rack@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/cards/rack@3x.webp', import.meta.url).href,
    },
    screen: {
      x2: new URL('../art/looks/romy/cards/screen@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/cards/screen@3x.webp', import.meta.url).href,
    },
    tower: {
      x2: new URL('../art/looks/romy/cards/tower@2x.webp', import.meta.url).href,
      x3: new URL('../art/looks/romy/cards/tower@3x.webp', import.meta.url).href,
    },
  },
};

export const LOOK_VOICE_URLS: Readonly<Record<FriendLook, Partial<Record<VoiceFace, string>>>> = {
  penny: {
    banjo: new URL('../art/looks/penny/voices/banjo.webp', import.meta.url).href,
    dusty: new URL('../art/looks/penny/voices/dusty.webp', import.meta.url).href,
    hazel: new URL('../art/looks/penny/voices/hazel.webp', import.meta.url).href,
    neo: new URL('../art/looks/penny/voices/neo.webp', import.meta.url).href,
  },
  clover: {
    banjo: new URL('../art/looks/clover/voices/banjo.webp', import.meta.url).href,
    dusty: new URL('../art/looks/clover/voices/dusty.webp', import.meta.url).href,
    hazel: new URL('../art/looks/clover/voices/hazel.webp', import.meta.url).href,
    neo: new URL('../art/looks/clover/voices/neo.webp', import.meta.url).href,
  },
  bram: {
    banjo: new URL('../art/looks/bram/voices/banjo.webp', import.meta.url).href,
    dusty: new URL('../art/looks/bram/voices/dusty.webp', import.meta.url).href,
    hazel: new URL('../art/looks/bram/voices/hazel.webp', import.meta.url).href,
    neo: new URL('../art/looks/bram/voices/neo.webp', import.meta.url).href,
  },
  romy: {
    banjo: new URL('../art/looks/romy/voices/banjo.webp', import.meta.url).href,
    dusty: new URL('../art/looks/romy/voices/dusty.webp', import.meta.url).href,
    hazel: new URL('../art/looks/romy/voices/hazel.webp', import.meta.url).href,
    neo: new URL('../art/looks/romy/voices/neo.webp', import.meta.url).href,
  },
};
