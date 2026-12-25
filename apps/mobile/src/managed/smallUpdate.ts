/**
 * A small update: this app's JavaScript and pictures without the native rest (small-updates.md). The rules around the
 * updater itself (`smallUpdater.android.ts`): what is offered, how it goes in, and what happened to one that didn't
 * start.
 *
 * Only on “Update”, as with a whole app: nothing is fetched or changed by itself. The updater takes only what our key
 * signed, for this native part and newer than what runs. A version that doesn't start goes back to the one before by
 * itself, and isn't offered here again, not as a whole app either: that has the same code and nothing to go back to.
 */
import { type AndroidDownload, buildNumberOfVersion } from '@whombat/client/managed';
import { PRODUCT } from '../product';

/** What an update brings: a whole app from control, or the small one the updater found. */
export type AppUpdate = AndroidDownload & { small?: true };

/** The signed list's words about itself (`extra.whombat`, scripts/small-update.mjs). */
export interface FoundUpdate {
  id: string;
  createdAt: string;
  extra?: { whombat?: { app?: unknown; version?: unknown; versionCode?: unknown; size?: unknown } };
}

/** The phone's updater; none on the iPhone, in the tests and in a build that takes no small updates. */
export interface SmallUpdater {
  /** Asks our server; null when it has nothing for this phone. */
  check(phone: { channel: string; build: number }): Promise<FoundUpdate | null>;
  /** Fetches the newest one and checks every file. `onProgress` from 0 to 1. */
  fetch(onProgress: (done: number) => void): Promise<void>;
  /** Starts the app again, with what was fetched. */
  restart(): Promise<void>;
}

/** One text the app keeps. */
export interface TryStore {
  read(): string | null;
  write(text: string): void;
}

/** The found update as the app's screens show one; null when it isn't this app's or doesn't add up. */
export function smallUpdateOf(found: FoundUpdate | null): AppUpdate | null {
  const said = found?.extra?.whombat;
  if (!found || said?.app !== PRODUCT) return null;
  const { version, versionCode, size } = said;
  if (typeof version !== 'string' || typeof versionCode !== 'number' || typeof size !== 'number') return null;
  if (!(size > 0) || buildNumberOfVersion(version) !== versionCode) return null;
  // `sha256` only tells two offers of one version apart here: the updater checks the files itself.
  const { id: sha256, createdAt: publishedAt } = found;
  return { app: PRODUCT, version, versionCode, size, sha256, publishedAt, url: '', small: true };
}

export interface SmallUpdates {
  /** The version that didn't start on this phone, so the one before it runs again. */
  readonly failed: number | null;
  /** That it went back wasn't said yet; `told` once it is. */
  untold(): boolean;
  told(): void;
  /** The small update for this phone; null without one, and when our server can't be asked. */
  find(channel: string): Promise<AppUpdate | null>;
  /** The one to offer: the small one, unless a newer version needs a whole app. */
  best(whole: AppUpdate | null, small: AppUpdate | null): AppUpdate | null;
  fetch(update: AppUpdate, onProgress: (p: { received: number; total: number }) => void): Promise<void>;
  restart(): Promise<void>;
  /** It wouldn't come in: offer the whole app of that version while this app runs. */
  giveUp(update: AppUpdate): void;
}

/**
 * `store` keeps which version was fetched. When an older one runs after that, it didn't start: that version is left out
 * until a newer one is there.
 */
export function createSmallUpdates(
  updater: SmallUpdater | null,
  store: TryStore,
  ownBuild: () => number | undefined,
): SmallUpdates {
  // “3425000”, and “3425000 told” once the person knows it went back.
  const [failed, said] = ((): [number | null, boolean] => {
    const own = ownBuild();
    if (!updater || own === undefined) return [null, false];
    try {
      const [version, told] = (store.read() ?? '').split(' ');
      const fetched = Number(version);
      return Number.isSafeInteger(fetched) && fetched > own ? [fetched, told === 'told'] : [null, false];
    } catch {
      return [null, false];
    }
  })();
  let untold = failed !== null && !said;
  let givenUp: number | null = null;
  return {
    failed,
    untold: () => untold,
    told() {
      untold = false;
      try {
        store.write(`${failed} told`);
      } catch {
        // Said once more at the next start.
      }
    },
    async find(channel) {
      const build = ownBuild();
      if (!updater || build === undefined) return null;
      try {
        const update = smallUpdateOf(await updater.check({ channel, build }));
        return update && update.versionCode !== givenUp ? update : null;
      } catch {
        return null;
      }
    },
    best(whole, small) {
      const [w, s] = [whole, small].map((update) => (update?.versionCode === failed ? null : update));
      return s && (!w || s.versionCode >= w.versionCode) ? s : (w ?? null);
    },
    async fetch(update, onProgress) {
      if (!updater) throw new Error('This build takes no small updates.');
      const { size: total } = update;
      onProgress({ received: 0, total });
      await updater.fetch((done) => onProgress({ received: Math.round(done * total), total }));
      try {
        store.write(String(update.versionCode));
      } catch {
        // Then a version that doesn't start is offered once more, as a whole app.
      }
    },
    async restart() {
      await updater?.restart();
    },
    giveUp(update) {
      givenUp = update.versionCode;
    },
  };
}
