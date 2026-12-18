/**
 * Lazy `PersonalHomeSignIn` bridge for account and personal-passkey sign-in flows.
 *
 * Preserves synchronous WebAuthn click-gesture initiation (`known` is read synchronously from
 * `peekWebOwnHomeBoxes()` with zero Home client imports) and only imports `features/homeBoxApp/webHub`
 * inside `open(...)` after the passkey touch completes and a Home box actually needs opening.
 */
import type { PersonalHomeSignIn } from '@whombat/client/managed';
import type { Identity } from '@whombat/secure-channel';
import { peekWebOwnHomeBoxes } from '../features/homeBoxApp/ownHomesPeek';

export function lazyWebHomePersonalSignIn(
  endpointKey: Pick<Identity, 'peerId' | 'privateKey'>,
): PersonalHomeSignIn {
  let inner: Promise<PersonalHomeSignIn> | null = null;
  const load = (): Promise<PersonalHomeSignIn> => {
    inner ??= import('../features/homeBoxApp/webHub')
      .then(({ webHomePersonalSignIn }) => webHomePersonalSignIn(endpointKey))
      .catch((err) => {
        inner = null;
        throw err;
      });
    return inner;
  };
  return {
    get known(): readonly string[] {
      return peekWebOwnHomeBoxes().map((b) => b.box);
    },
    open(target) {
      return load().then((home) => home.open(target));
    },
  };
}
