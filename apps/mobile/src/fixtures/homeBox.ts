/**
 * Whombat Home in the demo world (docs/decisions/home.md): the web's made-up Home box (`@whombat/client/home-box/fake`)
 * on a made-up home network, so Settings → Whombat Home pairs, refuses wrong letters and unpairs without one, and the
 * Home section reads its made-up home. It starts with one Home box showing `KXQ MTR` (the demo has no screen to read
 * them from, so the sheet says them). Settings → Whombat Home takes `?homeBox=<world>`
 * (`whombat://settings/homebox?homeBox=paired`) to start over in another world: `waiting`, `paired`, `paused`, `unreachable` or
 * `none`. There is no session to carry its live messages: `subscribeLive` hands them to the Home screens, which put
 * them in the query cache as the session's would. Pure TypeScript.
 */
import type { HomeBoxApi, HomeLiveMessage } from '@whombat/client/home-box';
import {
  createFakeHomeBox,
  type FakeHomeBox,
  type FakeHomeBoxWorld,
  fakeHomeBoxApi,
} from '@whombat/client/home-box/fake';
import { registerDemoHomeBox } from '../managed/useHomeBox';

export interface DemoHomeBox {
  api: HomeBoxApi;
  box: FakeHomeBox;
  /** Starts over in another world. */
  reset(world: FakeHomeBoxWorld): void;
  /** The made-up Home box's live messages, whichever world it is in now; returns the way to stop. */
  subscribeLive(listener: (message: HomeLiveMessage) => void): () => void;
}

let demo: DemoHomeBox | null = null;

/** The demo world's Home box, one for the app's life; `owner` names who pairs, `now` is the demo's clock. */
export function demoHomeBox(options: { owner: string; now?: () => Date }): DemoHomeBox {
  if (demo) return demo;
  const listeners = new Set<(message: HomeLiveMessage) => void>();
  const forward = (message: HomeLiveMessage) => {
    for (const listener of listeners) listener(message);
  };
  let stop: (() => void) | null = null;
  const make = (world: FakeHomeBoxWorld) => {
    stop?.();
    const made = createFakeHomeBox({ world, owner: options.owner, now: options.now });
    stop = made.subscribeLive?.(forward) ?? null;
    return made;
  };
  let box = make('waiting');
  const made: DemoHomeBox = {
    // The api reads `box` each time, so a reset reaches pages that hold it.
    api: fakeHomeBoxApi({
      call: (input) => box.call(input),
      letters: () => box.letters(),
      unpairOnBox: () => box.unpairOnBox(),
      setOnNetwork: (on) => box.setOnNetwork(on),
    }),
    get box() {
      return box;
    },
    reset(world) {
      box = make(world);
    },
    subscribeLive(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  demo = made;
  return made;
}

registerDemoHomeBox(demoHomeBox);
