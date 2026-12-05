/**
 * Dusty's friends' avatars for the web, as `urls.ts` has Dusty's: each state's three files and the small head.
 * Written by `scripts/look-maps.mjs` from what `art/looks/` holds (export-art.sh runs it): don't edit it by hand. A
 * picture a friend lacks isn't here, and the apps show Dusty's in its place.
 */
import type { FaceState } from './index';
import type { FriendLook } from './looks';
import type { StateUrls } from './urls';

export const LOOK_STATE_URLS: Readonly<Record<FriendLook, Partial<Record<FaceState, StateUrls>>>> = {
  penny: {
    idle: {
      'bust-160': new URL('../art/looks/penny/penny-idle-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/penny/penny-idle-480.webp', import.meta.url).href,
      head: new URL('../art/looks/penny/penny-idle-head.webp', import.meta.url).href,
    },
    listening: {
      'bust-160': new URL('../art/looks/penny/penny-listening-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/penny/penny-listening-480.webp', import.meta.url).href,
      head: new URL('../art/looks/penny/penny-listening-head.webp', import.meta.url).href,
    },
    thinking: {
      'bust-160': new URL('../art/looks/penny/penny-thinking-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/penny/penny-thinking-480.webp', import.meta.url).href,
      head: new URL('../art/looks/penny/penny-thinking-head.webp', import.meta.url).href,
    },
    working: {
      'bust-160': new URL('../art/looks/penny/penny-working-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/penny/penny-working-480.webp', import.meta.url).href,
      head: new URL('../art/looks/penny/penny-working-head.webp', import.meta.url).href,
    },
    speaking: {
      'bust-160': new URL('../art/looks/penny/penny-speaking-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/penny/penny-speaking-480.webp', import.meta.url).href,
      head: new URL('../art/looks/penny/penny-speaking-head.webp', import.meta.url).href,
    },
    needs: {
      'bust-160': new URL('../art/looks/penny/penny-needs-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/penny/penny-needs-480.webp', import.meta.url).href,
      head: new URL('../art/looks/penny/penny-needs-head.webp', import.meta.url).href,
    },
    done: {
      'bust-160': new URL('../art/looks/penny/penny-done-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/penny/penny-done-480.webp', import.meta.url).href,
      head: new URL('../art/looks/penny/penny-done-head.webp', import.meta.url).href,
    },
    sorry: {
      'bust-160': new URL('../art/looks/penny/penny-sorry-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/penny/penny-sorry-480.webp', import.meta.url).href,
      head: new URL('../art/looks/penny/penny-sorry-head.webp', import.meta.url).href,
    },
    asleep: {
      'bust-160': new URL('../art/looks/penny/penny-asleep-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/penny/penny-asleep-480.webp', import.meta.url).href,
      head: new URL('../art/looks/penny/penny-asleep-head.webp', import.meta.url).href,
    },
    welcome: {
      'bust-160': new URL('../art/looks/penny/penny-welcome-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/penny/penny-welcome-480.webp', import.meta.url).href,
      head: new URL('../art/looks/penny/penny-welcome-head.webp', import.meta.url).href,
    },
    celebrate: {
      'bust-160': new URL('../art/looks/penny/penny-celebrate-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/penny/penny-celebrate-480.webp', import.meta.url).href,
      head: new URL('../art/looks/penny/penny-celebrate-head.webp', import.meta.url).href,
    },
  },
  clover: {
    idle: {
      'bust-160': new URL('../art/looks/clover/clover-idle-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/clover/clover-idle-480.webp', import.meta.url).href,
      head: new URL('../art/looks/clover/clover-idle-head.webp', import.meta.url).href,
    },
    listening: {
      'bust-160': new URL('../art/looks/clover/clover-listening-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/clover/clover-listening-480.webp', import.meta.url).href,
      head: new URL('../art/looks/clover/clover-listening-head.webp', import.meta.url).href,
    },
    thinking: {
      'bust-160': new URL('../art/looks/clover/clover-thinking-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/clover/clover-thinking-480.webp', import.meta.url).href,
      head: new URL('../art/looks/clover/clover-thinking-head.webp', import.meta.url).href,
    },
    working: {
      'bust-160': new URL('../art/looks/clover/clover-working-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/clover/clover-working-480.webp', import.meta.url).href,
      head: new URL('../art/looks/clover/clover-working-head.webp', import.meta.url).href,
    },
    speaking: {
      'bust-160': new URL('../art/looks/clover/clover-speaking-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/clover/clover-speaking-480.webp', import.meta.url).href,
      head: new URL('../art/looks/clover/clover-speaking-head.webp', import.meta.url).href,
    },
    needs: {
      'bust-160': new URL('../art/looks/clover/clover-needs-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/clover/clover-needs-480.webp', import.meta.url).href,
      head: new URL('../art/looks/clover/clover-needs-head.webp', import.meta.url).href,
    },
    done: {
      'bust-160': new URL('../art/looks/clover/clover-done-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/clover/clover-done-480.webp', import.meta.url).href,
      head: new URL('../art/looks/clover/clover-done-head.webp', import.meta.url).href,
    },
    sorry: {
      'bust-160': new URL('../art/looks/clover/clover-sorry-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/clover/clover-sorry-480.webp', import.meta.url).href,
      head: new URL('../art/looks/clover/clover-sorry-head.webp', import.meta.url).href,
    },
    asleep: {
      'bust-160': new URL('../art/looks/clover/clover-asleep-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/clover/clover-asleep-480.webp', import.meta.url).href,
      head: new URL('../art/looks/clover/clover-asleep-head.webp', import.meta.url).href,
    },
    welcome: {
      'bust-160': new URL('../art/looks/clover/clover-welcome-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/clover/clover-welcome-480.webp', import.meta.url).href,
      head: new URL('../art/looks/clover/clover-welcome-head.webp', import.meta.url).href,
    },
    celebrate: {
      'bust-160': new URL('../art/looks/clover/clover-celebrate-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/clover/clover-celebrate-480.webp', import.meta.url).href,
      head: new URL('../art/looks/clover/clover-celebrate-head.webp', import.meta.url).href,
    },
  },
  bram: {
    idle: {
      'bust-160': new URL('../art/looks/bram/bram-idle-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/bram/bram-idle-480.webp', import.meta.url).href,
      head: new URL('../art/looks/bram/bram-idle-head.webp', import.meta.url).href,
    },
    listening: {
      'bust-160': new URL('../art/looks/bram/bram-listening-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/bram/bram-listening-480.webp', import.meta.url).href,
      head: new URL('../art/looks/bram/bram-listening-head.webp', import.meta.url).href,
    },
    thinking: {
      'bust-160': new URL('../art/looks/bram/bram-thinking-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/bram/bram-thinking-480.webp', import.meta.url).href,
      head: new URL('../art/looks/bram/bram-thinking-head.webp', import.meta.url).href,
    },
    working: {
      'bust-160': new URL('../art/looks/bram/bram-working-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/bram/bram-working-480.webp', import.meta.url).href,
      head: new URL('../art/looks/bram/bram-working-head.webp', import.meta.url).href,
    },
    speaking: {
      'bust-160': new URL('../art/looks/bram/bram-speaking-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/bram/bram-speaking-480.webp', import.meta.url).href,
      head: new URL('../art/looks/bram/bram-speaking-head.webp', import.meta.url).href,
    },
    needs: {
      'bust-160': new URL('../art/looks/bram/bram-needs-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/bram/bram-needs-480.webp', import.meta.url).href,
      head: new URL('../art/looks/bram/bram-needs-head.webp', import.meta.url).href,
    },
    done: {
      'bust-160': new URL('../art/looks/bram/bram-done-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/bram/bram-done-480.webp', import.meta.url).href,
      head: new URL('../art/looks/bram/bram-done-head.webp', import.meta.url).href,
    },
    sorry: {
      'bust-160': new URL('../art/looks/bram/bram-sorry-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/bram/bram-sorry-480.webp', import.meta.url).href,
      head: new URL('../art/looks/bram/bram-sorry-head.webp', import.meta.url).href,
    },
    asleep: {
      'bust-160': new URL('../art/looks/bram/bram-asleep-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/bram/bram-asleep-480.webp', import.meta.url).href,
      head: new URL('../art/looks/bram/bram-asleep-head.webp', import.meta.url).href,
    },
    welcome: {
      'bust-160': new URL('../art/looks/bram/bram-welcome-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/bram/bram-welcome-480.webp', import.meta.url).href,
      head: new URL('../art/looks/bram/bram-welcome-head.webp', import.meta.url).href,
    },
    celebrate: {
      'bust-160': new URL('../art/looks/bram/bram-celebrate-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/bram/bram-celebrate-480.webp', import.meta.url).href,
      head: new URL('../art/looks/bram/bram-celebrate-head.webp', import.meta.url).href,
    },
  },
  romy: {
    idle: {
      'bust-160': new URL('../art/looks/romy/romy-idle-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/romy/romy-idle-480.webp', import.meta.url).href,
      head: new URL('../art/looks/romy/romy-idle-head.webp', import.meta.url).href,
    },
    listening: {
      'bust-160': new URL('../art/looks/romy/romy-listening-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/romy/romy-listening-480.webp', import.meta.url).href,
      head: new URL('../art/looks/romy/romy-listening-head.webp', import.meta.url).href,
    },
    thinking: {
      'bust-160': new URL('../art/looks/romy/romy-thinking-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/romy/romy-thinking-480.webp', import.meta.url).href,
      head: new URL('../art/looks/romy/romy-thinking-head.webp', import.meta.url).href,
    },
    working: {
      'bust-160': new URL('../art/looks/romy/romy-working-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/romy/romy-working-480.webp', import.meta.url).href,
      head: new URL('../art/looks/romy/romy-working-head.webp', import.meta.url).href,
    },
    speaking: {
      'bust-160': new URL('../art/looks/romy/romy-speaking-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/romy/romy-speaking-480.webp', import.meta.url).href,
      head: new URL('../art/looks/romy/romy-speaking-head.webp', import.meta.url).href,
    },
    needs: {
      'bust-160': new URL('../art/looks/romy/romy-needs-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/romy/romy-needs-480.webp', import.meta.url).href,
      head: new URL('../art/looks/romy/romy-needs-head.webp', import.meta.url).href,
    },
    done: {
      'bust-160': new URL('../art/looks/romy/romy-done-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/romy/romy-done-480.webp', import.meta.url).href,
      head: new URL('../art/looks/romy/romy-done-head.webp', import.meta.url).href,
    },
    sorry: {
      'bust-160': new URL('../art/looks/romy/romy-sorry-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/romy/romy-sorry-480.webp', import.meta.url).href,
      head: new URL('../art/looks/romy/romy-sorry-head.webp', import.meta.url).href,
    },
    asleep: {
      'bust-160': new URL('../art/looks/romy/romy-asleep-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/romy/romy-asleep-480.webp', import.meta.url).href,
      head: new URL('../art/looks/romy/romy-asleep-head.webp', import.meta.url).href,
    },
    welcome: {
      'bust-160': new URL('../art/looks/romy/romy-welcome-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/romy/romy-welcome-480.webp', import.meta.url).href,
      head: new URL('../art/looks/romy/romy-welcome-head.webp', import.meta.url).href,
    },
    celebrate: {
      'bust-160': new URL('../art/looks/romy/romy-celebrate-160.webp', import.meta.url).href,
      'bust-480': new URL('../art/looks/romy/romy-celebrate-480.webp', import.meta.url).href,
      head: new URL('../art/looks/romy/romy-celebrate-head.webp', import.meta.url).href,
    },
  },
};

export const LOOK_SMALL_URLS: Readonly<Partial<Record<FriendLook, string>>> = {
  penny: new URL('../art/looks/penny/penny-small.webp', import.meta.url).href,
  clover: new URL('../art/looks/clover/clover-small.webp', import.meta.url).href,
  bram: new URL('../art/looks/bram/bram-small.webp', import.meta.url).href,
  romy: new URL('../art/looks/romy/romy-small.webp', import.meta.url).href,
};
