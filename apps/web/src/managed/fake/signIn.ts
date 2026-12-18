import { type ControlAppOptions, readVerifyFragment } from '@whombat/client/managed';
import type { FakeWorld } from './world';

/** Request and open the fake account's email just as the browser does. */
export async function requestFakeLink(world: FakeWorld, options?: ControlAppOptions) {
  await world.control.requestSignInLink('mara@example.com', undefined, undefined, options);
  const link = world.faults.lastLink();
  const fragment = link && readVerifyFragment(new URL(link, window.location.origin), options?.app);
  if (!fragment) throw new Error('Missing sign-in link for the requested app');
  return fragment.token;
}
