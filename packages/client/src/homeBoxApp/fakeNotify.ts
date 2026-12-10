/**
 * Phone messages on a made-up Whombat Home (Home API 2.8): the `notify.*` calls for the fixture world's Home box, the
 * managed fake world's and tests. Each person's phones and browsers are kept by the way in they registered from; with
 * the box's own Link off they wait (`registered: false`) and every answer says `link: false`, as a Home box does. No
 * push is ever sent and no token is ever answered.
 */
import type { HomeError, NotifyDeviceRow, NotifySettings } from '@whombat/home-api/v2';

/** Who asks: the person and the way in their session came by. */
export interface FakeHomeNotifyCaller {
  person: string;
  way: string;
  /** The way in's name, which names the device in the list. */
  wayName: string;
}

export type FakeHomeNotifyAnswer = { ok: true; output: unknown } | { ok: false; error: HomeError };

export interface FakeHomeNotify {
  /** One of the `notify.*` calls (its input as `readCall` gave it); undefined for any other call. */
  answer(
    call: string,
    input: Record<string, unknown>,
    caller: FakeHomeNotifyCaller,
  ): FakeHomeNotifyAnswer | undefined;
  /** A way in or a person went: their devices go with them. */
  forget(match: { person?: string; way?: string }): void;
}

/** The control id a made-up Home box answers with while its own Link is on. */
export const FAKE_HOME_NOTIFY_DEVICE = 'dev_fakehomebox';

type Kept = Omit<NotifyDeviceRow, 'thisOne' | 'registered'> & { person: string };
type Own = Omit<NotifySettings, 'link'>;

const DEFAULTS: Own = { rules: true, deviceProblems: true, boxProblems: true, urgent: true };

export function createFakeHomeNotify(options: {
  /** Whether the Home box's own Link is on now. */
  link: () => boolean;
  now?: () => number;
  /** This person's devices or settings changed (`changed` with `notify` to their sessions). */
  onChange?: (person: string) => void;
}): FakeHomeNotify {
  const now = options.now ?? Date.now;
  const devices = new Map<string, Kept>();
  const settings = new Map<string, Own>();
  const changed = (person: string) => options.onChange?.(person);
  const ok = (output: unknown): FakeHomeNotifyAnswer => ({ ok: true, output });
  const list = (caller: FakeHomeNotifyCaller) => ({
    devices: [...devices.values()]
      .filter((d) => d.person === caller.person)
      .map(({ person: _, ...d }) => ({ ...d, thisOne: d.way === caller.way, registered: options.link() })),
    link: options.link(),
  });
  return {
    answer(call, input, caller) {
      switch (call) {
        case 'notify.devices':
          return ok(list(caller));
        case 'notify.register': {
          const token = input.token as { platform: Kept['platform'] };
          const kept = devices.get(caller.way);
          devices.set(caller.way, {
            person: caller.person,
            way: caller.way,
            name: caller.wayName,
            platform: token.platform,
            since: kept?.since ?? new Date(now()).toISOString(),
          });
          changed(caller.person);
          const link = options.link();
          return ok({
            way: caller.way,
            registered: link,
            link,
            ...(link && { device: FAKE_HOME_NOTIFY_DEVICE }),
          });
        }
        case 'notify.unregister': {
          const way = typeof input.way === 'string' ? input.way : caller.way;
          const kept = devices.get(way);
          // Only the person's own: another's way reads as nothing there.
          if (!kept || kept.person !== caller.person) return ok({ removed: false });
          devices.delete(way);
          changed(caller.person);
          return ok({ removed: true });
        }
        case 'notify.settings':
          return ok({ ...(settings.get(caller.person) ?? DEFAULTS), link: options.link() });
        case 'notify.settings.set': {
          const next = { ...(settings.get(caller.person) ?? DEFAULTS) };
          for (const key of Object.keys(DEFAULTS) as (keyof Own)[])
            if (typeof input[key] === 'boolean') next[key] = input[key] as boolean;
          settings.set(caller.person, next);
          changed(caller.person);
          return ok({ ...next, link: options.link() });
        }
        default:
          return undefined;
      }
    },
    forget(match) {
      for (const [way, kept] of devices)
        if ((match.way && way === match.way) || (match.person && kept.person === match.person))
          devices.delete(way);
      if (match.person) settings.delete(match.person);
    },
  };
}
