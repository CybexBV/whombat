/**
 * A short session to the Whombat whose house a report is for, opened without the app on screen: this phone's key, the
 * box's pinned identity and its direct ways from the phone's list of Whombats, the relay after (a community box: its
 * direct ways only). The keystore is read without waiting: on a locked iPhone the key can't be read, so nothing is
 * opened and the report waits for the next chance (the key stays readable only while the phone is unlocked).
 */
import { createClient } from '@whombat/client';
import { createRegistry, fingerprintOf } from '@whombat/client/managed';
import { type ApplianceSession, createSecureSession } from '@whombat/client/session';
import { APP_BUILD } from '../managed/config';
import { createMobileEnvironment, type ManagedEnvironment, phoneClient } from '../managed/env';
import { documentTextFile } from '../managed/expoStores';
import { readEndpointIdentity } from '../managed/keys';
import { secureStoreNow } from '../managed/secureStore';
import { preloadedStorage } from '../managed/stores';
import type { PresenceTarget } from './model';
import type { PresenceLink } from './send';

/** The list of Whombats this phone knows (the managed app's own file, read here only). */
const REGISTRY_FILE = 'whombat-appliances.json';
/** A session that hasn't opened by then isn't waited for: the report waits for the next chance instead. */
const OPEN_DEADLINE_MS = 15_000;

let env: ManagedEnvironment | null = null;
function presenceEnv(): ManagedEnvironment {
  env ??= createMobileEnvironment(undefined, secureStoreNow);
  return env;
}

function whenOpen(session: ApplianceSession, deadlineMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      off();
      resolve(false);
    }, deadlineMs);
    const off = session.onState((s) => {
      if (s.status === 'open') {
        clearTimeout(timer);
        off();
        resolve(true);
      } else if (s.status === 'closed' || (s.status === 'reconnecting' && s.attempt >= 2)) {
        clearTimeout(timer);
        off();
        resolve(false);
      }
    });
    session.connect();
  });
}

export async function openPresenceLink(target: PresenceTarget): Promise<PresenceLink | null | 'gone'> {
  const identity = await readEndpointIdentity(secureStoreNow);
  if (!identity) return null;
  // Read once and never written from here; a file the phone won't open now (just restarted) is a later, not a gone.
  let text: string | null;
  try {
    text = documentTextFile(REGISTRY_FILE).read();
  } catch {
    return null;
  }
  const readOnly = { read: () => text, write: () => {}, remove: () => {} };
  const known = createRegistry(target.registry, preloadedStorage(readOnly)).get(target.device);
  // Forgotten on this phone, no longer let in there, or another box under the same name: never reached again.
  if (!known?.enrolled || known.peerId !== target.peerId) return 'gone';
  const session = createSecureSession({
    connector: presenceEnv().connector({
      orgId: known.orgId,
      device: known.device,
      peerId: known.peerId,
      channel: 'app',
      key: { identity, peerId: identity.peerId, fingerprint: fingerprintOf(identity.peerId) },
      direct: () => known.direct,
      own: () => known.ownAddress,
      ...(target.community && { directOnly: true }),
    }),
    client: phoneClient(APP_BUILD),
    expect: 'app',
  });
  if (!(await whenOpen(session, OPEN_DEADLINE_MS))) {
    session.close();
    return null;
  }
  return { client: createClient({ session }), close: () => session.close() };
}
