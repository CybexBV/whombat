/**
 * A short session to the Whombat whose house a report is for, opened without the app on screen: this phone's key, the
 * box's pinned identity and its direct ways from the phone's list of Whombats, the relay after (a community box: its
 * direct ways only). The keystore is read without waiting.
 *
 * On a locked iPhone the phone's own key can't be read (it stays readable only while the phone is unlocked). Then the
 * house's presence-only key opens the session instead, when the box has one: only on the box's direct ways (the local
 * network, Tailscale, its own address), never through the relay. A box reached only through the relay waits for the
 * phone to be unlocked.
 */
import { createClient } from '@whombat/client';
import { createRegistry, fingerprintOf, type KnownAppliance } from '@whombat/client/managed';
import { type ApplianceSession, createSecureSession } from '@whombat/client/session';
import type { Identity } from '@whombat/secure-channel';
import { APP_BUILD } from '../managed/config';
import { createMobileEnvironment, type ManagedEnvironment, phoneClient } from '../managed/env';
import { documentTextFile } from '../managed/expoStores';
import { readEndpointIdentity } from '../managed/keys';
import { secureStoreNow } from '../managed/secureStore';
import { preloadedStorage } from '../managed/stores';
import { createPresenceKeyStore } from './keys';
import type { PresenceTarget } from './model';
import { type PresenceLink, presenceRegister } from './send';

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

const presenceKeys = createPresenceKeyStore();

export async function openPresenceLink(
  target: PresenceTarget,
): Promise<PresenceLink | null | 'gone' | 'reporter_lost'> {
  const identity = await readEndpointIdentity(secureStoreNow);
  const reporter = identity || !target.reporter ? null : await presenceKeys.read(target.key);
  if (!identity && !reporter) return null;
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
  if (identity) return openWith(known, identity, { directOnly: Boolean(target.community), kind: 'device' });
  if (!reporter) return null;
  // Another key than the one the box took: it isn't this house's any more.
  if (reporter.peerId !== target.reporter) return 'reporter_lost';
  // Nothing to try without a direct way: the report waits for the unlocked phone.
  if (!known.direct && !known.ownAddress) return null;
  return openWith(known, reporter, { directOnly: true, kind: 'reporter' });
}

async function openWith(
  known: KnownAppliance,
  identity: Identity,
  how: { directOnly: boolean; kind: 'device' | 'reporter' },
): Promise<PresenceLink | null | 'reporter_lost'> {
  const session = createSecureSession({
    connector: presenceEnv().connector({
      orgId: known.orgId,
      device: known.device,
      peerId: known.peerId,
      channel: 'app',
      key: { identity, peerId: identity.peerId, fingerprint: fingerprintOf(identity.peerId) },
      direct: () => known.direct,
      own: () => known.ownAddress,
      ...(how.directOnly && { directOnly: true }),
    }),
    client: phoneClient(APP_BUILD),
    // A presence-only key the box no longer has lands on the enrolment channel: seen below, not refused here.
    expect: how.kind === 'reporter' ? 'any' : 'app',
  });
  if (!(await whenOpen(session, OPEN_DEADLINE_MS))) {
    session.close();
    return null;
  }
  const state = session.state();
  const info = state.status === 'open' ? state.info : null;
  if (how.kind === 'reporter' && info?.channel !== 'presence') {
    session.close();
    return 'reporter_lost';
  }
  return {
    client: createClient({ session }),
    kind: how.kind,
    // Only the phone's own session gives the box a presence-only key.
    register: how.kind === 'device' ? presenceRegister(session) : null,
    close: () => session.close(),
  };
}
