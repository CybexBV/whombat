import type { GeofenceEngine, HomeAppApi, PresencePlacesOutput } from '@whombat/client/home-box-app';
import type { HomeLocationAccess } from './phone';

export type Config = Pick<PresencePlacesOutput, 'places' | 'revision' | 'source' | 'settings'>;
export interface Membership {
  box: string;
  person: string;
  joined: string;
}
export function configured(plan: Config) {
  return plan.places.some((p) => p.id === 'home');
}

/** One at a time: a settings sheet and the page behind it hear of the same change together. */
let syncing: Promise<unknown> = Promise.resolve();

/** Refresh only a phone with an existing local opt-in. A dashboard read never enrolls a phone. */
export function syncPlaces(...args: Parameters<typeof sync>): Promise<void> {
  const next = syncing.then(() => sync(...args));
  syncing = next.catch(() => {});
  return next;
}

async function sync(
  engine: GeofenceEngine,
  member: Membership,
  config: Config,
  current: () => boolean,
  { starting = false, renew = false }: { starting?: boolean; renew?: boolean } = {},
) {
  const { box, joined, person } = member;
  const target = (await engine.targets()).find((t) => t.box === box);
  if (!current()) return;
  const previous = target?.places;
  if (!starting && !previous) return;
  if (
    !config.settings.sharing ||
    config.source !== 'this' ||
    !configured(config) ||
    (!starting && (previous?.person !== person || previous.joined !== joined))
  ) {
    if (previous) await engine.stop(box);
    return;
  }
  const arrival = config.settings.arrival === true;
  if (starting || renew || previous?.revision !== config.revision || (previous?.arrival === true) !== arrival)
    await engine.startPlaces(box, {
      person,
      joined,
      revision: config.revision,
      circles: config.places,
      ...(arrival && { arrival }),
    });
}

/** Permission first. An ignored or denied request must never change sharing or replace another phone. */
export async function enablePlaces(
  app: HomeAppApi,
  member: Membership,
  config: Config,
  ask: () => Promise<HomeLocationAccess>,
  engine: GeofenceEngine,
  current: () => boolean,
): Promise<HomeLocationAccess> {
  const check = () => {
    if (!current()) throw new Error('Membership changed');
  };
  check();
  if (!configured(config)) throw new Error('Home is missing');
  const access = await ask();
  if (access !== 'always') return access;
  check();
  const presence = await app.call('presence', {});
  check();
  if (!presence.places) throw new Error('Places unavailable');
  const now = await app.call('presence.places', { action: 'read' });
  check();
  if (now.source !== config.source || !configured(now)) throw new Error('Phone or home changed');
  if (!presence.sharing) {
    await app.call('presence.share.set', { sharing: true });
    check();
  }
  if (!now.settings.sharing) {
    await app.call('presence.places', {
      action: 'settings',
      settings: { sharing: true, history: false, device: false },
    });
    check();
  }
  const plan = await app.call('presence.places', { action: 'source', enabled: true });
  check();
  if (plan.source !== 'this' || !configured(plan)) throw new Error('Phone unavailable');
  try {
    await syncPlaces(engine, member, plan, current, { starting: true });
  } catch (error) {
    if (current()) await app.call('presence.places', { action: 'source', enabled: false }).catch(() => {});
    throw error;
  }
  return access;
}
