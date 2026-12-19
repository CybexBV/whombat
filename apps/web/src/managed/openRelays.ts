/**
 * Shared browser memory of each box's open-route relay (`whombat:open-relay`), updated only after an authenticated
 * welcome (`Welcome.openRelay` for Whombats, `app_welcome.openRelay` for Home boxes). One instance per page so both
 * kinds share the same in-memory cache over `window.localStorage` without overwriting each other.
 */
import { type OpenRelayMemory, openRelayMemory } from '@whombat/client/session/boot';

let shared: OpenRelayMemory | null = null;

export function webOpenRelays(): OpenRelayMemory {
  shared ??= openRelayMemory(() => window.localStorage);
  return shared;
}
