/**
 * Removing one of the person's passkeys from a Whombat on the web (Whombat docs/decisions/passkeys.md PK-15), the same in
 * every list: a touch first where that spares them the wait before the next one, and without a touch the browser's own
 * question that says what it costs.
 */
import { removeWithTouch } from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { PASSKEY_COPY } from '../i18n/clientWords';
import { PASSKEYS } from './passkeyEnv';

export function removePasskeyHere(input: {
  session: ApplianceSession;
  /** The Whombat's PeerId as this page pinned it. */
  appliance: string;
  /** This browser's key's PeerId. */
  endpoint: string | null;
  id: string;
  /** What to do while the browser asks for the touch. */
  onPrompt: (text: string) => void;
  account?: Parameters<typeof removeWithTouch>[0]['account'];
}): ReturnType<typeof removeWithTouch> {
  return removeWithTouch({
    ...input,
    platform: PASSKEYS,
    onPrompt: () => input.onPrompt(PASSKEY_COPY.touchFirst),
    withoutTouch: () => window.confirm(PASSKEY_COPY.removeWithout),
  });
}
