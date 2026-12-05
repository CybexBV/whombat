/**
 * Dusty's friends as the phone bundles them, as `files.ts` and its neighbours have Dusty. Metro reads `@3x` as a scale and bundles a figure's or a card's 2× and 3× files together; it needs each `require` literal.
 * Written by `scripts/look-maps.mjs` from what `art/looks/` holds (export-art.sh runs it): don't edit it by hand. A
 * picture a friend lacks isn't here, and the apps show Dusty's in its place.
 */
import type { FaceState } from '@whombat/avatars';
import type { DustyCardId } from '@whombat/avatars/cards';
import type { DailyFigure } from '@whombat/avatars/daily';
import type { FigureName } from '@whombat/avatars/figures';
import type { FriendLook } from '@whombat/avatars/looks';
import type { VoiceFace } from '@whombat/avatars/voice-urls';
import type { ImageSourcePropType } from 'react-native';

type StateFiles = Record<'bust-160' | 'bust-480' | 'head', ImageSourcePropType>;

export const LOOK_STATE_FILES: Readonly<Record<FriendLook, Partial<Record<FaceState, StateFiles>>>> = {
  penny: {
    idle: {
      'bust-160': require('@whombat/avatars/art/looks/penny/penny-idle-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/penny/penny-idle-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/penny/penny-idle-head.webp') as ImageSourcePropType,
    },
    listening: {
      'bust-160': require('@whombat/avatars/art/looks/penny/penny-listening-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/penny/penny-listening-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/penny/penny-listening-head.webp') as ImageSourcePropType,
    },
    thinking: {
      'bust-160': require('@whombat/avatars/art/looks/penny/penny-thinking-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/penny/penny-thinking-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/penny/penny-thinking-head.webp') as ImageSourcePropType,
    },
    working: {
      'bust-160': require('@whombat/avatars/art/looks/penny/penny-working-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/penny/penny-working-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/penny/penny-working-head.webp') as ImageSourcePropType,
    },
    speaking: {
      'bust-160': require('@whombat/avatars/art/looks/penny/penny-speaking-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/penny/penny-speaking-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/penny/penny-speaking-head.webp') as ImageSourcePropType,
    },
    needs: {
      'bust-160': require('@whombat/avatars/art/looks/penny/penny-needs-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/penny/penny-needs-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/penny/penny-needs-head.webp') as ImageSourcePropType,
    },
    done: {
      'bust-160': require('@whombat/avatars/art/looks/penny/penny-done-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/penny/penny-done-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/penny/penny-done-head.webp') as ImageSourcePropType,
    },
    sorry: {
      'bust-160': require('@whombat/avatars/art/looks/penny/penny-sorry-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/penny/penny-sorry-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/penny/penny-sorry-head.webp') as ImageSourcePropType,
    },
    asleep: {
      'bust-160': require('@whombat/avatars/art/looks/penny/penny-asleep-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/penny/penny-asleep-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/penny/penny-asleep-head.webp') as ImageSourcePropType,
    },
    welcome: {
      'bust-160': require('@whombat/avatars/art/looks/penny/penny-welcome-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/penny/penny-welcome-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/penny/penny-welcome-head.webp') as ImageSourcePropType,
    },
    celebrate: {
      'bust-160': require('@whombat/avatars/art/looks/penny/penny-celebrate-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/penny/penny-celebrate-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/penny/penny-celebrate-head.webp') as ImageSourcePropType,
    },
  },
  clover: {
    idle: {
      'bust-160': require('@whombat/avatars/art/looks/clover/clover-idle-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/clover/clover-idle-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/clover/clover-idle-head.webp') as ImageSourcePropType,
    },
    listening: {
      'bust-160':
        require('@whombat/avatars/art/looks/clover/clover-listening-160.webp') as ImageSourcePropType,
      'bust-480':
        require('@whombat/avatars/art/looks/clover/clover-listening-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/clover/clover-listening-head.webp') as ImageSourcePropType,
    },
    thinking: {
      'bust-160':
        require('@whombat/avatars/art/looks/clover/clover-thinking-160.webp') as ImageSourcePropType,
      'bust-480':
        require('@whombat/avatars/art/looks/clover/clover-thinking-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/clover/clover-thinking-head.webp') as ImageSourcePropType,
    },
    working: {
      'bust-160': require('@whombat/avatars/art/looks/clover/clover-working-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/clover/clover-working-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/clover/clover-working-head.webp') as ImageSourcePropType,
    },
    speaking: {
      'bust-160':
        require('@whombat/avatars/art/looks/clover/clover-speaking-160.webp') as ImageSourcePropType,
      'bust-480':
        require('@whombat/avatars/art/looks/clover/clover-speaking-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/clover/clover-speaking-head.webp') as ImageSourcePropType,
    },
    needs: {
      'bust-160': require('@whombat/avatars/art/looks/clover/clover-needs-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/clover/clover-needs-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/clover/clover-needs-head.webp') as ImageSourcePropType,
    },
    done: {
      'bust-160': require('@whombat/avatars/art/looks/clover/clover-done-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/clover/clover-done-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/clover/clover-done-head.webp') as ImageSourcePropType,
    },
    sorry: {
      'bust-160': require('@whombat/avatars/art/looks/clover/clover-sorry-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/clover/clover-sorry-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/clover/clover-sorry-head.webp') as ImageSourcePropType,
    },
    asleep: {
      'bust-160': require('@whombat/avatars/art/looks/clover/clover-asleep-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/clover/clover-asleep-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/clover/clover-asleep-head.webp') as ImageSourcePropType,
    },
    welcome: {
      'bust-160': require('@whombat/avatars/art/looks/clover/clover-welcome-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/clover/clover-welcome-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/clover/clover-welcome-head.webp') as ImageSourcePropType,
    },
    celebrate: {
      'bust-160':
        require('@whombat/avatars/art/looks/clover/clover-celebrate-160.webp') as ImageSourcePropType,
      'bust-480':
        require('@whombat/avatars/art/looks/clover/clover-celebrate-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/clover/clover-celebrate-head.webp') as ImageSourcePropType,
    },
  },
  bram: {
    idle: {
      'bust-160': require('@whombat/avatars/art/looks/bram/bram-idle-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/bram/bram-idle-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/bram/bram-idle-head.webp') as ImageSourcePropType,
    },
    listening: {
      'bust-160': require('@whombat/avatars/art/looks/bram/bram-listening-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/bram/bram-listening-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/bram/bram-listening-head.webp') as ImageSourcePropType,
    },
    thinking: {
      'bust-160': require('@whombat/avatars/art/looks/bram/bram-thinking-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/bram/bram-thinking-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/bram/bram-thinking-head.webp') as ImageSourcePropType,
    },
    working: {
      'bust-160': require('@whombat/avatars/art/looks/bram/bram-working-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/bram/bram-working-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/bram/bram-working-head.webp') as ImageSourcePropType,
    },
    speaking: {
      'bust-160': require('@whombat/avatars/art/looks/bram/bram-speaking-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/bram/bram-speaking-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/bram/bram-speaking-head.webp') as ImageSourcePropType,
    },
    needs: {
      'bust-160': require('@whombat/avatars/art/looks/bram/bram-needs-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/bram/bram-needs-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/bram/bram-needs-head.webp') as ImageSourcePropType,
    },
    done: {
      'bust-160': require('@whombat/avatars/art/looks/bram/bram-done-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/bram/bram-done-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/bram/bram-done-head.webp') as ImageSourcePropType,
    },
    sorry: {
      'bust-160': require('@whombat/avatars/art/looks/bram/bram-sorry-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/bram/bram-sorry-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/bram/bram-sorry-head.webp') as ImageSourcePropType,
    },
    asleep: {
      'bust-160': require('@whombat/avatars/art/looks/bram/bram-asleep-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/bram/bram-asleep-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/bram/bram-asleep-head.webp') as ImageSourcePropType,
    },
    welcome: {
      'bust-160': require('@whombat/avatars/art/looks/bram/bram-welcome-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/bram/bram-welcome-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/bram/bram-welcome-head.webp') as ImageSourcePropType,
    },
    celebrate: {
      'bust-160': require('@whombat/avatars/art/looks/bram/bram-celebrate-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/bram/bram-celebrate-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/bram/bram-celebrate-head.webp') as ImageSourcePropType,
    },
  },
  romy: {
    idle: {
      'bust-160': require('@whombat/avatars/art/looks/romy/romy-idle-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/romy/romy-idle-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/romy/romy-idle-head.webp') as ImageSourcePropType,
    },
    listening: {
      'bust-160': require('@whombat/avatars/art/looks/romy/romy-listening-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/romy/romy-listening-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/romy/romy-listening-head.webp') as ImageSourcePropType,
    },
    thinking: {
      'bust-160': require('@whombat/avatars/art/looks/romy/romy-thinking-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/romy/romy-thinking-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/romy/romy-thinking-head.webp') as ImageSourcePropType,
    },
    working: {
      'bust-160': require('@whombat/avatars/art/looks/romy/romy-working-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/romy/romy-working-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/romy/romy-working-head.webp') as ImageSourcePropType,
    },
    speaking: {
      'bust-160': require('@whombat/avatars/art/looks/romy/romy-speaking-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/romy/romy-speaking-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/romy/romy-speaking-head.webp') as ImageSourcePropType,
    },
    needs: {
      'bust-160': require('@whombat/avatars/art/looks/romy/romy-needs-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/romy/romy-needs-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/romy/romy-needs-head.webp') as ImageSourcePropType,
    },
    done: {
      'bust-160': require('@whombat/avatars/art/looks/romy/romy-done-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/romy/romy-done-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/romy/romy-done-head.webp') as ImageSourcePropType,
    },
    sorry: {
      'bust-160': require('@whombat/avatars/art/looks/romy/romy-sorry-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/romy/romy-sorry-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/romy/romy-sorry-head.webp') as ImageSourcePropType,
    },
    asleep: {
      'bust-160': require('@whombat/avatars/art/looks/romy/romy-asleep-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/romy/romy-asleep-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/romy/romy-asleep-head.webp') as ImageSourcePropType,
    },
    welcome: {
      'bust-160': require('@whombat/avatars/art/looks/romy/romy-welcome-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/romy/romy-welcome-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/romy/romy-welcome-head.webp') as ImageSourcePropType,
    },
    celebrate: {
      'bust-160': require('@whombat/avatars/art/looks/romy/romy-celebrate-160.webp') as ImageSourcePropType,
      'bust-480': require('@whombat/avatars/art/looks/romy/romy-celebrate-480.webp') as ImageSourcePropType,
      head: require('@whombat/avatars/art/looks/romy/romy-celebrate-head.webp') as ImageSourcePropType,
    },
  },
};

export const LOOK_SMALL_FILES: Readonly<Partial<Record<FriendLook, ImageSourcePropType>>> = {
  penny: require('@whombat/avatars/art/looks/penny/penny-small.webp') as ImageSourcePropType,
  clover: require('@whombat/avatars/art/looks/clover/clover-small.webp') as ImageSourcePropType,
  bram: require('@whombat/avatars/art/looks/bram/bram-small.webp') as ImageSourcePropType,
  romy: require('@whombat/avatars/art/looks/romy/romy-small.webp') as ImageSourcePropType,
};

export const LOOK_FIGURE_FILES: Readonly<
  Record<FriendLook, Partial<Record<FigureName, ImageSourcePropType>>>
> = {
  penny: {
    cheering: require('@whombat/avatars/art/looks/penny/figures/cheering@3x.webp') as ImageSourcePropType,
    crate: require('@whombat/avatars/art/looks/penny/figures/crate@3x.webp') as ImageSourcePropType,
    day: require('@whombat/avatars/art/looks/penny/figures/day@3x.webp') as ImageSourcePropType,
    evening: require('@whombat/avatars/art/looks/penny/figures/evening@3x.webp') as ImageSourcePropType,
    morning: require('@whombat/avatars/art/looks/penny/figures/morning@3x.webp') as ImageSourcePropType,
    night: require('@whombat/avatars/art/looks/penny/figures/night@3x.webp') as ImageSourcePropType,
    planning: require('@whombat/avatars/art/looks/penny/figures/planning@3x.webp') as ImageSourcePropType,
    puzzled: require('@whombat/avatars/art/looks/penny/figures/puzzled@3x.webp') as ImageSourcePropType,
    resting: require('@whombat/avatars/art/looks/penny/figures/resting@3x.webp') as ImageSourcePropType,
    searching: require('@whombat/avatars/art/looks/penny/figures/searching@3x.webp') as ImageSourcePropType,
    toolbox: require('@whombat/avatars/art/looks/penny/figures/toolbox@3x.webp') as ImageSourcePropType,
    unplugged: require('@whombat/avatars/art/looks/penny/figures/unplugged@3x.webp') as ImageSourcePropType,
  },
  clover: {
    cheering: require('@whombat/avatars/art/looks/clover/figures/cheering@3x.webp') as ImageSourcePropType,
    crate: require('@whombat/avatars/art/looks/clover/figures/crate@3x.webp') as ImageSourcePropType,
    day: require('@whombat/avatars/art/looks/clover/figures/day@3x.webp') as ImageSourcePropType,
    evening: require('@whombat/avatars/art/looks/clover/figures/evening@3x.webp') as ImageSourcePropType,
    morning: require('@whombat/avatars/art/looks/clover/figures/morning@3x.webp') as ImageSourcePropType,
    night: require('@whombat/avatars/art/looks/clover/figures/night@3x.webp') as ImageSourcePropType,
    planning: require('@whombat/avatars/art/looks/clover/figures/planning@3x.webp') as ImageSourcePropType,
    puzzled: require('@whombat/avatars/art/looks/clover/figures/puzzled@3x.webp') as ImageSourcePropType,
    resting: require('@whombat/avatars/art/looks/clover/figures/resting@3x.webp') as ImageSourcePropType,
    searching: require('@whombat/avatars/art/looks/clover/figures/searching@3x.webp') as ImageSourcePropType,
    toolbox: require('@whombat/avatars/art/looks/clover/figures/toolbox@3x.webp') as ImageSourcePropType,
    unplugged: require('@whombat/avatars/art/looks/clover/figures/unplugged@3x.webp') as ImageSourcePropType,
  },
  bram: {
    cheering: require('@whombat/avatars/art/looks/bram/figures/cheering@3x.webp') as ImageSourcePropType,
    crate: require('@whombat/avatars/art/looks/bram/figures/crate@3x.webp') as ImageSourcePropType,
    day: require('@whombat/avatars/art/looks/bram/figures/day@3x.webp') as ImageSourcePropType,
    evening: require('@whombat/avatars/art/looks/bram/figures/evening@3x.webp') as ImageSourcePropType,
    morning: require('@whombat/avatars/art/looks/bram/figures/morning@3x.webp') as ImageSourcePropType,
    night: require('@whombat/avatars/art/looks/bram/figures/night@3x.webp') as ImageSourcePropType,
    planning: require('@whombat/avatars/art/looks/bram/figures/planning@3x.webp') as ImageSourcePropType,
    puzzled: require('@whombat/avatars/art/looks/bram/figures/puzzled@3x.webp') as ImageSourcePropType,
    resting: require('@whombat/avatars/art/looks/bram/figures/resting@3x.webp') as ImageSourcePropType,
    searching: require('@whombat/avatars/art/looks/bram/figures/searching@3x.webp') as ImageSourcePropType,
    toolbox: require('@whombat/avatars/art/looks/bram/figures/toolbox@3x.webp') as ImageSourcePropType,
    unplugged: require('@whombat/avatars/art/looks/bram/figures/unplugged@3x.webp') as ImageSourcePropType,
  },
  romy: {
    cheering: require('@whombat/avatars/art/looks/romy/figures/cheering@3x.webp') as ImageSourcePropType,
    crate: require('@whombat/avatars/art/looks/romy/figures/crate@3x.webp') as ImageSourcePropType,
    day: require('@whombat/avatars/art/looks/romy/figures/day@3x.webp') as ImageSourcePropType,
    evening: require('@whombat/avatars/art/looks/romy/figures/evening@3x.webp') as ImageSourcePropType,
    morning: require('@whombat/avatars/art/looks/romy/figures/morning@3x.webp') as ImageSourcePropType,
    night: require('@whombat/avatars/art/looks/romy/figures/night@3x.webp') as ImageSourcePropType,
    planning: require('@whombat/avatars/art/looks/romy/figures/planning@3x.webp') as ImageSourcePropType,
    puzzled: require('@whombat/avatars/art/looks/romy/figures/puzzled@3x.webp') as ImageSourcePropType,
    resting: require('@whombat/avatars/art/looks/romy/figures/resting@3x.webp') as ImageSourcePropType,
    searching: require('@whombat/avatars/art/looks/romy/figures/searching@3x.webp') as ImageSourcePropType,
    toolbox: require('@whombat/avatars/art/looks/romy/figures/toolbox@3x.webp') as ImageSourcePropType,
    unplugged: require('@whombat/avatars/art/looks/romy/figures/unplugged@3x.webp') as ImageSourcePropType,
  },
};

export const LOOK_DAILY_FILES: Readonly<
  Record<FriendLook, Partial<Record<DailyFigure, ImageSourcePropType>>>
> = {
  penny: {
    baking: require('@whombat/avatars/art/looks/penny/daily/baking@3x.webp') as ImageSourcePropType,
    banjo: require('@whombat/avatars/art/looks/penny/daily/banjo@3x.webp') as ImageSourcePropType,
    birdhouse: require('@whombat/avatars/art/looks/penny/daily/birdhouse@3x.webp') as ImageSourcePropType,
    birdie: require('@whombat/avatars/art/looks/penny/daily/birdie@3x.webp') as ImageSourcePropType,
    bubbles: require('@whombat/avatars/art/looks/penny/daily/bubbles@3x.webp') as ImageSourcePropType,
    campfire: require('@whombat/avatars/art/looks/penny/daily/campfire@3x.webp') as ImageSourcePropType,
    carrot: require('@whombat/avatars/art/looks/penny/daily/carrot@3x.webp') as ImageSourcePropType,
    dancing: require('@whombat/avatars/art/looks/penny/daily/dancing@3x.webp') as ImageSourcePropType,
    deckchair: require('@whombat/avatars/art/looks/penny/daily/deckchair@3x.webp') as ImageSourcePropType,
    easel: require('@whombat/avatars/art/looks/penny/daily/easel@3x.webp') as ImageSourcePropType,
    fishing: require('@whombat/avatars/art/looks/penny/daily/fishing@3x.webp') as ImageSourcePropType,
    hoop: require('@whombat/avatars/art/looks/penny/daily/hoop@3x.webp') as ImageSourcePropType,
    juggling: require('@whombat/avatars/art/looks/penny/daily/juggling@3x.webp') as ImageSourcePropType,
    kite: require('@whombat/avatars/art/looks/penny/daily/kite@3x.webp') as ImageSourcePropType,
    knitting: require('@whombat/avatars/art/looks/penny/daily/knitting@3x.webp') as ImageSourcePropType,
    leaves: require('@whombat/avatars/art/looks/penny/daily/leaves@3x.webp') as ImageSourcePropType,
    plane: require('@whombat/avatars/art/looks/penny/daily/plane@3x.webp') as ImageSourcePropType,
    pumpkin: require('@whombat/avatars/art/looks/penny/daily/pumpkin@3x.webp') as ImageSourcePropType,
    sandcastle: require('@whombat/avatars/art/looks/penny/daily/sandcastle@3x.webp') as ImageSourcePropType,
    skateboard: require('@whombat/avatars/art/looks/penny/daily/skateboard@3x.webp') as ImageSourcePropType,
    snowman: require('@whombat/avatars/art/looks/penny/daily/snowman@3x.webp') as ImageSourcePropType,
    telescope: require('@whombat/avatars/art/looks/penny/daily/telescope@3x.webp') as ImageSourcePropType,
    unicycle: require('@whombat/avatars/art/looks/penny/daily/unicycle@3x.webp') as ImageSourcePropType,
    yoga: require('@whombat/avatars/art/looks/penny/daily/yoga@3x.webp') as ImageSourcePropType,
  },
  clover: {
    baking: require('@whombat/avatars/art/looks/clover/daily/baking@3x.webp') as ImageSourcePropType,
    banjo: require('@whombat/avatars/art/looks/clover/daily/banjo@3x.webp') as ImageSourcePropType,
    birdhouse: require('@whombat/avatars/art/looks/clover/daily/birdhouse@3x.webp') as ImageSourcePropType,
    birdie: require('@whombat/avatars/art/looks/clover/daily/birdie@3x.webp') as ImageSourcePropType,
    bubbles: require('@whombat/avatars/art/looks/clover/daily/bubbles@3x.webp') as ImageSourcePropType,
    campfire: require('@whombat/avatars/art/looks/clover/daily/campfire@3x.webp') as ImageSourcePropType,
    carrot: require('@whombat/avatars/art/looks/clover/daily/carrot@3x.webp') as ImageSourcePropType,
    dancing: require('@whombat/avatars/art/looks/clover/daily/dancing@3x.webp') as ImageSourcePropType,
    deckchair: require('@whombat/avatars/art/looks/clover/daily/deckchair@3x.webp') as ImageSourcePropType,
    easel: require('@whombat/avatars/art/looks/clover/daily/easel@3x.webp') as ImageSourcePropType,
    fishing: require('@whombat/avatars/art/looks/clover/daily/fishing@3x.webp') as ImageSourcePropType,
    hoop: require('@whombat/avatars/art/looks/clover/daily/hoop@3x.webp') as ImageSourcePropType,
    juggling: require('@whombat/avatars/art/looks/clover/daily/juggling@3x.webp') as ImageSourcePropType,
    kite: require('@whombat/avatars/art/looks/clover/daily/kite@3x.webp') as ImageSourcePropType,
    knitting: require('@whombat/avatars/art/looks/clover/daily/knitting@3x.webp') as ImageSourcePropType,
    leaves: require('@whombat/avatars/art/looks/clover/daily/leaves@3x.webp') as ImageSourcePropType,
    plane: require('@whombat/avatars/art/looks/clover/daily/plane@3x.webp') as ImageSourcePropType,
    pumpkin: require('@whombat/avatars/art/looks/clover/daily/pumpkin@3x.webp') as ImageSourcePropType,
    sandcastle: require('@whombat/avatars/art/looks/clover/daily/sandcastle@3x.webp') as ImageSourcePropType,
    skateboard: require('@whombat/avatars/art/looks/clover/daily/skateboard@3x.webp') as ImageSourcePropType,
    snowman: require('@whombat/avatars/art/looks/clover/daily/snowman@3x.webp') as ImageSourcePropType,
    telescope: require('@whombat/avatars/art/looks/clover/daily/telescope@3x.webp') as ImageSourcePropType,
    unicycle: require('@whombat/avatars/art/looks/clover/daily/unicycle@3x.webp') as ImageSourcePropType,
    yoga: require('@whombat/avatars/art/looks/clover/daily/yoga@3x.webp') as ImageSourcePropType,
  },
  bram: {
    baking: require('@whombat/avatars/art/looks/bram/daily/baking@3x.webp') as ImageSourcePropType,
    banjo: require('@whombat/avatars/art/looks/bram/daily/banjo@3x.webp') as ImageSourcePropType,
    birdhouse: require('@whombat/avatars/art/looks/bram/daily/birdhouse@3x.webp') as ImageSourcePropType,
    birdie: require('@whombat/avatars/art/looks/bram/daily/birdie@3x.webp') as ImageSourcePropType,
    bubbles: require('@whombat/avatars/art/looks/bram/daily/bubbles@3x.webp') as ImageSourcePropType,
    campfire: require('@whombat/avatars/art/looks/bram/daily/campfire@3x.webp') as ImageSourcePropType,
    carrot: require('@whombat/avatars/art/looks/bram/daily/carrot@3x.webp') as ImageSourcePropType,
    dancing: require('@whombat/avatars/art/looks/bram/daily/dancing@3x.webp') as ImageSourcePropType,
    deckchair: require('@whombat/avatars/art/looks/bram/daily/deckchair@3x.webp') as ImageSourcePropType,
    easel: require('@whombat/avatars/art/looks/bram/daily/easel@3x.webp') as ImageSourcePropType,
    fishing: require('@whombat/avatars/art/looks/bram/daily/fishing@3x.webp') as ImageSourcePropType,
    hoop: require('@whombat/avatars/art/looks/bram/daily/hoop@3x.webp') as ImageSourcePropType,
    juggling: require('@whombat/avatars/art/looks/bram/daily/juggling@3x.webp') as ImageSourcePropType,
    kite: require('@whombat/avatars/art/looks/bram/daily/kite@3x.webp') as ImageSourcePropType,
    knitting: require('@whombat/avatars/art/looks/bram/daily/knitting@3x.webp') as ImageSourcePropType,
    leaves: require('@whombat/avatars/art/looks/bram/daily/leaves@3x.webp') as ImageSourcePropType,
    plane: require('@whombat/avatars/art/looks/bram/daily/plane@3x.webp') as ImageSourcePropType,
    pumpkin: require('@whombat/avatars/art/looks/bram/daily/pumpkin@3x.webp') as ImageSourcePropType,
    sandcastle: require('@whombat/avatars/art/looks/bram/daily/sandcastle@3x.webp') as ImageSourcePropType,
    skateboard: require('@whombat/avatars/art/looks/bram/daily/skateboard@3x.webp') as ImageSourcePropType,
    snowman: require('@whombat/avatars/art/looks/bram/daily/snowman@3x.webp') as ImageSourcePropType,
    telescope: require('@whombat/avatars/art/looks/bram/daily/telescope@3x.webp') as ImageSourcePropType,
    unicycle: require('@whombat/avatars/art/looks/bram/daily/unicycle@3x.webp') as ImageSourcePropType,
    yoga: require('@whombat/avatars/art/looks/bram/daily/yoga@3x.webp') as ImageSourcePropType,
  },
  romy: {
    baking: require('@whombat/avatars/art/looks/romy/daily/baking@3x.webp') as ImageSourcePropType,
    banjo: require('@whombat/avatars/art/looks/romy/daily/banjo@3x.webp') as ImageSourcePropType,
    birdhouse: require('@whombat/avatars/art/looks/romy/daily/birdhouse@3x.webp') as ImageSourcePropType,
    birdie: require('@whombat/avatars/art/looks/romy/daily/birdie@3x.webp') as ImageSourcePropType,
    bubbles: require('@whombat/avatars/art/looks/romy/daily/bubbles@3x.webp') as ImageSourcePropType,
    campfire: require('@whombat/avatars/art/looks/romy/daily/campfire@3x.webp') as ImageSourcePropType,
    carrot: require('@whombat/avatars/art/looks/romy/daily/carrot@3x.webp') as ImageSourcePropType,
    dancing: require('@whombat/avatars/art/looks/romy/daily/dancing@3x.webp') as ImageSourcePropType,
    deckchair: require('@whombat/avatars/art/looks/romy/daily/deckchair@3x.webp') as ImageSourcePropType,
    easel: require('@whombat/avatars/art/looks/romy/daily/easel@3x.webp') as ImageSourcePropType,
    fishing: require('@whombat/avatars/art/looks/romy/daily/fishing@3x.webp') as ImageSourcePropType,
    hoop: require('@whombat/avatars/art/looks/romy/daily/hoop@3x.webp') as ImageSourcePropType,
    juggling: require('@whombat/avatars/art/looks/romy/daily/juggling@3x.webp') as ImageSourcePropType,
    kite: require('@whombat/avatars/art/looks/romy/daily/kite@3x.webp') as ImageSourcePropType,
    knitting: require('@whombat/avatars/art/looks/romy/daily/knitting@3x.webp') as ImageSourcePropType,
    leaves: require('@whombat/avatars/art/looks/romy/daily/leaves@3x.webp') as ImageSourcePropType,
    plane: require('@whombat/avatars/art/looks/romy/daily/plane@3x.webp') as ImageSourcePropType,
    pumpkin: require('@whombat/avatars/art/looks/romy/daily/pumpkin@3x.webp') as ImageSourcePropType,
    sandcastle: require('@whombat/avatars/art/looks/romy/daily/sandcastle@3x.webp') as ImageSourcePropType,
    skateboard: require('@whombat/avatars/art/looks/romy/daily/skateboard@3x.webp') as ImageSourcePropType,
    snowman: require('@whombat/avatars/art/looks/romy/daily/snowman@3x.webp') as ImageSourcePropType,
    telescope: require('@whombat/avatars/art/looks/romy/daily/telescope@3x.webp') as ImageSourcePropType,
    unicycle: require('@whombat/avatars/art/looks/romy/daily/unicycle@3x.webp') as ImageSourcePropType,
    yoga: require('@whombat/avatars/art/looks/romy/daily/yoga@3x.webp') as ImageSourcePropType,
  },
};

export const LOOK_CARD_FILES: Readonly<
  Record<FriendLook, Partial<Record<DustyCardId, ImageSourcePropType>>>
> = {
  penny: {
    asking: require('@whombat/avatars/art/looks/penny/cards/asking@3x.webp') as ImageSourcePropType,
    mac: require('@whombat/avatars/art/looks/penny/cards/mac@3x.webp') as ImageSourcePropType,
    minipc: require('@whombat/avatars/art/looks/penny/cards/minipc@3x.webp') as ImageSourcePropType,
    nas: require('@whombat/avatars/art/looks/penny/cards/nas@3x.webp') as ImageSourcePropType,
    rack: require('@whombat/avatars/art/looks/penny/cards/rack@3x.webp') as ImageSourcePropType,
    screen: require('@whombat/avatars/art/looks/penny/cards/screen@3x.webp') as ImageSourcePropType,
    tower: require('@whombat/avatars/art/looks/penny/cards/tower@3x.webp') as ImageSourcePropType,
  },
  clover: {
    asking: require('@whombat/avatars/art/looks/clover/cards/asking@3x.webp') as ImageSourcePropType,
    mac: require('@whombat/avatars/art/looks/clover/cards/mac@3x.webp') as ImageSourcePropType,
    minipc: require('@whombat/avatars/art/looks/clover/cards/minipc@3x.webp') as ImageSourcePropType,
    nas: require('@whombat/avatars/art/looks/clover/cards/nas@3x.webp') as ImageSourcePropType,
    rack: require('@whombat/avatars/art/looks/clover/cards/rack@3x.webp') as ImageSourcePropType,
    screen: require('@whombat/avatars/art/looks/clover/cards/screen@3x.webp') as ImageSourcePropType,
    tower: require('@whombat/avatars/art/looks/clover/cards/tower@3x.webp') as ImageSourcePropType,
  },
  bram: {
    asking: require('@whombat/avatars/art/looks/bram/cards/asking@3x.webp') as ImageSourcePropType,
    mac: require('@whombat/avatars/art/looks/bram/cards/mac@3x.webp') as ImageSourcePropType,
    minipc: require('@whombat/avatars/art/looks/bram/cards/minipc@3x.webp') as ImageSourcePropType,
    nas: require('@whombat/avatars/art/looks/bram/cards/nas@3x.webp') as ImageSourcePropType,
    rack: require('@whombat/avatars/art/looks/bram/cards/rack@3x.webp') as ImageSourcePropType,
    screen: require('@whombat/avatars/art/looks/bram/cards/screen@3x.webp') as ImageSourcePropType,
    tower: require('@whombat/avatars/art/looks/bram/cards/tower@3x.webp') as ImageSourcePropType,
  },
  romy: {
    asking: require('@whombat/avatars/art/looks/romy/cards/asking@3x.webp') as ImageSourcePropType,
    mac: require('@whombat/avatars/art/looks/romy/cards/mac@3x.webp') as ImageSourcePropType,
    minipc: require('@whombat/avatars/art/looks/romy/cards/minipc@3x.webp') as ImageSourcePropType,
    nas: require('@whombat/avatars/art/looks/romy/cards/nas@3x.webp') as ImageSourcePropType,
    rack: require('@whombat/avatars/art/looks/romy/cards/rack@3x.webp') as ImageSourcePropType,
    screen: require('@whombat/avatars/art/looks/romy/cards/screen@3x.webp') as ImageSourcePropType,
    tower: require('@whombat/avatars/art/looks/romy/cards/tower@3x.webp') as ImageSourcePropType,
  },
};

export const LOOK_VOICE_FILES: Readonly<Record<FriendLook, Partial<Record<VoiceFace, ImageSourcePropType>>>> =
  {
    penny: {
      banjo: require('@whombat/avatars/art/looks/penny/voices/banjo.webp') as ImageSourcePropType,
      dusty: require('@whombat/avatars/art/looks/penny/voices/dusty.webp') as ImageSourcePropType,
      hazel: require('@whombat/avatars/art/looks/penny/voices/hazel.webp') as ImageSourcePropType,
      neo: require('@whombat/avatars/art/looks/penny/voices/neo.webp') as ImageSourcePropType,
    },
    clover: {
      banjo: require('@whombat/avatars/art/looks/clover/voices/banjo.webp') as ImageSourcePropType,
      dusty: require('@whombat/avatars/art/looks/clover/voices/dusty.webp') as ImageSourcePropType,
      hazel: require('@whombat/avatars/art/looks/clover/voices/hazel.webp') as ImageSourcePropType,
      neo: require('@whombat/avatars/art/looks/clover/voices/neo.webp') as ImageSourcePropType,
    },
    bram: {
      banjo: require('@whombat/avatars/art/looks/bram/voices/banjo.webp') as ImageSourcePropType,
      dusty: require('@whombat/avatars/art/looks/bram/voices/dusty.webp') as ImageSourcePropType,
      hazel: require('@whombat/avatars/art/looks/bram/voices/hazel.webp') as ImageSourcePropType,
      neo: require('@whombat/avatars/art/looks/bram/voices/neo.webp') as ImageSourcePropType,
    },
    romy: {
      banjo: require('@whombat/avatars/art/looks/romy/voices/banjo.webp') as ImageSourcePropType,
      dusty: require('@whombat/avatars/art/looks/romy/voices/dusty.webp') as ImageSourcePropType,
      hazel: require('@whombat/avatars/art/looks/romy/voices/hazel.webp') as ImageSourcePropType,
      neo: require('@whombat/avatars/art/looks/romy/voices/neo.webp') as ImageSourcePropType,
    },
  };
