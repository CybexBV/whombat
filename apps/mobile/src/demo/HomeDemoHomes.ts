/**
 * The demo phone's homes as Whombat Home's first screen lists them (`HomeDemoRoot.tsx`): the demo's made-up home,
 * Linden Lane, first, as the switcher lists it (`homeBoxApp/entries.ts`), then the homes the phone keeps in its own
 * list, which in a demo build is Birch Row once the phone has claimed it (`EXPO_PUBLIC_WHOMBAT_HOME=new`). Pure: the
 * phone's real list of homes is never read.
 */
import { type HomeBoxEntry, OwnHomeBox } from '@whombat/client/home-box/v2';
import { homeBoxHandleOf } from '@whombat/client/home-box-app';
import type { HomeDevice } from '../homeBoxApp/device';

/** When the demo phone joined Linden Lane, for its row: the same at every start. */
const DEMO_JOINED = '2026-01-01T09:00:00.000Z';

/**
 * The made-up home as a home this phone keeps, by the ways its entry gives: the made-up home network, or its own Link's
 * address. Null while it is out of reach.
 */
function keptOf(entry: HomeBoxEntry): OwnHomeBox | null {
  const lan = entry.reach.find((r) => r.route === 'home_network');
  const link = entry.reach.find((r) => r.route === 'own_link');
  if ((!lan && !link) || !entry.name) return null;
  const kept = OwnHomeBox.safeParse({
    box: entry.box,
    fingerprint: entry.fingerprint,
    name: entry.name,
    handle: lan?.handle ?? homeBoxHandleOf(entry.fingerprint),
    address: lan?.address ?? null,
    ownLink: Boolean(link),
    host: link?.host ?? null,
    joined: DEMO_JOINED,
  });
  return kept.success ? kept.data : null;
}

/** The demo phone's homes, each once: the made-up one first, then the phone's own (`own`, its list as it is now). */
export function homeDemoKept(device: Pick<HomeDevice, 'demo'>, own: readonly OwnHomeBox[]): OwnHomeBox[] {
  const entry = device.demo?.app.entry() ?? null;
  const made = entry ? keptOf(entry) : null;
  if (!made || own.some((o) => o.box === made.box)) return [...own];
  return [made, ...own];
}
