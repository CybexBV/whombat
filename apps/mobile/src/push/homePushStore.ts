/**
 * Per-Home-box notification record in the phone's secure store (`whombat.home-push.v1`).
 * Kept apart from `homeBoxApp/notify.ts` so Whombat can read legacy Home sender codes from an upgraded install without
 * loading Home's notification registration hooks or `@whombat/client/home-box-app`.
 */
import type { HomePushSender } from '@whombat/client/home-box-app';
import type { SecretStore } from '../managed/keys';

/** What the phone keeps for one Home box. */
export interface SavedHomePhonePush {
  /** The person turned messages off on this phone. */
  off?: boolean;
  /** An unregister request has not yet been confirmed by the Home box and should be retried when next reachable. */
  pendingUnregister?: boolean;
  /** The id control knows the Home box by; absent while its own Link is off. */
  device?: string;
  /** This phone's code for the sender. Available without reaching APNs or FCM on an offline launch. */
  code?: string;
  /** The person in the sealed Home session that registered this phone. */
  person?: string;
}

export interface HomePhonePushStore {
  get(box: string): Promise<SavedHomePhonePush | null>;
  set(box: string, value: SavedHomePhonePush | null): Promise<void>;
  /** The Home boxes that have sent, or may send, to this phone. */
  senders(): Promise<(HomePushSender & { code?: string; person?: string })[]>;
}

const KEY = 'whombat.home-push.v1';

/** The per-box record in the phone's secure store, as one small JSON object. */
export function secretHomePhonePushStore(store: SecretStore): HomePhonePushStore {
  const read = async (): Promise<Record<string, SavedHomePhonePush>> => {
    try {
      const raw = await store.get(KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, SavedHomePhonePush>)
        : {};
    } catch {
      return {};
    }
  };
  let writing: Promise<void> = Promise.resolve();
  return {
    async get(box) {
      await writing;
      return (await read())[box] ?? null;
    },
    set(box, value) {
      writing = writing.then(async () => {
        const all = await read();
        if (value) all[box] = value;
        else delete all[box];
        await store.set(KEY, JSON.stringify(all)).catch(() => {});
      });
      return writing;
    },
    async senders() {
      await writing;
      return Object.entries(await read()).flatMap(([box, v]) =>
        !v?.off && !v?.pendingUnregister && typeof v?.device === 'string' && v.device
          ? [
              {
                box,
                device: v.device,
                ...(v.code && { code: v.code }),
                ...(v.person && { person: v.person }),
              },
            ]
          : [],
      );
    },
  };
}
