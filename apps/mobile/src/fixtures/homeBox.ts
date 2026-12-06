/**
 * Whombat Home in the demo world (docs/decisions/home.md): the web's made-up Home box (`@whombat/client/home-box/fake`)
 * on a made-up home network, so Settings → Whombat Home pairs, refuses wrong letters and unpairs without one. It starts
 * with one Home box showing `KXQ MTR` (the demo has no screen to read them from, so the sheet says them). Settings →
 * Whombat Home takes `?homeBox=<world>` (`whombat://settings/homebox?homeBox=paired`) to start over in another world:
 * `waiting`, `paired`, `unreachable` or `none`. Pure TypeScript.
 */
import type { HomeBoxApi } from '@whombat/client/home-box';
import {
  createFakeHomeBox,
  type FakeHomeBox,
  type FakeHomeBoxWorld,
  fakeHomeBoxApi,
} from '@whombat/client/home-box/fake';

export interface DemoHomeBox {
  api: HomeBoxApi;
  box: FakeHomeBox;
  /** Starts over in another world. */
  reset(world: FakeHomeBoxWorld): void;
}

let demo: DemoHomeBox | null = null;

/** The demo world's Home box, one for the app's life; `owner` names who pairs, `now` is the demo's clock. */
export function demoHomeBox(options: { owner: string; now?: () => Date }): DemoHomeBox {
  if (demo) return demo;
  const make = (world: FakeHomeBoxWorld) =>
    createFakeHomeBox({ world, owner: options.owner, now: options.now });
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
  };
  demo = made;
  return made;
}
