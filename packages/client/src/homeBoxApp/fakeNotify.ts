/**
 * Phone messages on a made-up Whombat Home (Home API 2.8): the `notify.*` calls for the fixture world's Home box, the
 * managed fake world's and tests. Each person's phones and browsers are kept by the way in they registered from; with
 * the box's own Link off they wait (`registered: false`) and every answer says `link: false`, as a Home box does. No
 * push is ever sent and no token is ever answered.
 */
import {
  type DryRun,
  type HomeError,
  type HomeRole,
  type NotifyDeviceRow,
  NotifySettings,
  NotifySettingsSetInput,
  type RuleDo,
  type RuleRun,
  roleMay,
} from '@whombat/home-api/v2';

import { randomBase32 } from './fakeBoxIds';
import { quietNow, windowAlert } from './fakeIncidents';

/** Who asks: the person and the way in their session came by. */
export interface FakeHomeNotifyCaller {
  person: string;
  way: string;
  /** The way in's name, which names the device in the list. */
  wayName: string;
  role: HomeRole;
}

export type FakeHomeNotifyAnswer = { ok: true; output: unknown } | { ok: false; error: HomeError };

export interface FakeHomeNotify {
  /** One of the `notify.*` calls (its input as `readCall` gave it); undefined for any other call. */
  answer(
    call: string,
    input: Record<string, unknown>,
    caller: FakeHomeNotifyCaller,
  ): FakeHomeNotifyAnswer | undefined;
  preview(step: Extract<RuleDo, { do: 'notify' }>): DryRun['messages'][number]['recipients'];
  /** The demo starts with a push accepted on this one device. */
  seed(device: { person: string; way: string; name: string; kind: string }): void;
  /** A way in or a person went: their devices go with them. */
  forget(match: { person?: string; way?: string }): void;
}

/** The control id a made-up Home box answers with while its own Link is on. */
export const FAKE_HOME_NOTIFY_DEVICE = 'dev_fakehomebox';

type Kept = Omit<NotifyDeviceRow, 'thisOne' | 'registered'> & { person: string };
type Own = Omit<NotifySettings, 'link'>;

const TESTS_MAX = 3;
const TEST_WINDOW_MS = 10 * 60_000;

const DEFAULTS: Own = {
  rules: true,
  deviceProblems: true,
  boxProblems: true,
  urgent: true,
  quiet: null,
  alarm: true,
  safety: true,
};

export function createFakeHomeNotify(options: {
  /** Whether the Home box's own Link is on now. */
  link: () => boolean;
  /** The home has a gate, garage door or lock (2.55), so there is a switch for their messages. */
  doors?: boolean;
  now?: () => number;
  onAnswer: (run: RuleRun) => void;
  active: () => boolean;
  people: () => readonly { person: string; name: string; role: HomeRole }[];
  /** This person's devices or settings changed (`changed` with `notify` to their sessions). */
  onChange?: (person: string) => void;
}): FakeHomeNotify {
  const now = options.now ?? Date.now;
  const alert = windowAlert(now, options.onAnswer);
  const first: Own = options.doors ? { ...DEFAULTS, doors: true } : DEFAULTS;
  const devices = new Map<string, Kept>();
  const hidden = new Set<string>();
  const tested = new Map<string, number[]>();
  const settings = new Map<string, Own>();
  const changed = (person: string) => options.onChange?.(person);
  const ok = (output: unknown): FakeHomeNotifyAnswer => ({ ok: true, output });
  const list = (caller: FakeHomeNotifyCaller) => ({
    devices: [...devices.values()]
      .filter((d) => d.person === caller.person)
      .map(({ person: _, ...d }) => ({
        ...d,
        previews: !hidden.has(d.way),
        thisOne: d.way === caller.way,
        registered: options.link(),
      })),
    link: options.link(),
  });
  return {
    preview({ to, incident }) {
      return options
        .people()
        .filter(
          ({ person, role }) =>
            ('everyone' in to || to.people.includes(person)) &&
            (!incident ||
              (roleMay(role, incident.minRole) && (!incident.roles || incident.roles.includes(role)))),
        )
        .map(({ person, name }) => {
          const prefs = settings.get(person) ?? first;
          const muted = !prefs.rules || (incident?.quiet === 'respect' && quietNow(prefs.quiet, now()));
          const registered = [...devices.values()].some((d) => d.person === person);
          return {
            person,
            name,
            would: muted ? 'muted' : !registered ? 'no_devices' : !options.link() ? 'link_off' : 'deliver',
          };
        });
    },
    seed({ person, way, name, kind }) {
      devices.set(way, {
        person,
        way,
        name,
        platform: kind === 'phone' ? 'fcm' : 'webpush',
        since: new Date(now()).toISOString(),
      });
      alert.accept({ person, way });
    },
    answer(call, input, caller) {
      switch (call) {
        case 'notify.alert.open':
        case 'notify.alert.reply': {
          const prefs = settings.get(caller.person) ?? first;
          const ref = String(input.ref);
          if (!prefs.rules || !options.active() || devices.get(caller.way)?.person !== caller.person)
            return ok(
              call === 'notify.alert.open' ? { status: 'unknown' } : { status: 'refused', why: 'unknown' },
            );
          if (call === 'notify.alert.open') {
            const delivered = alert.delivered();
            const result = alert.open(caller, ref);
            if (!delivered && alert.delivered()) changed(caller.person);
            return ok(result);
          }
          const result = alert.reply(caller, ref, String(input.action), options.link(), prefs.quiet);
          if (result.status === 'answered' && !result.again) changed(caller.person);
          return ok(result);
        }
        case 'notify.test': {
          if (devices.get(caller.way)?.person !== caller.person)
            return ok({ status: 'refused', why: 'not_registered' });
          if (!options.link()) return ok({ status: 'refused', why: 'link_off' });
          const recent = (tested.get(caller.way) ?? []).filter((at) => now() - at < TEST_WINDOW_MS);
          if (recent.length >= TESTS_MAX) return ok({ status: 'refused', why: 'too_soon' });
          tested.set(caller.way, [...recent, now()]);
          // Nothing is pushed here, so nothing ever arrives: the page keeps asking whether it rang.
          return ok({ status: 'sent', ref: randomBase32(22) });
        }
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
          alert.forget({ way });
          changed(caller.person);
          return ok({ removed: true });
        }
        case 'notify.settings':
          return ok(
            NotifySettings.parse({ ...(settings.get(caller.person) ?? first), link: options.link() }),
          );
        case 'notify.settings.set': {
          const update = NotifySettingsSetInput.parse(input);
          if (update.devicePreview) {
            const { way, enabled } = update.devicePreview;
            if (devices.get(way)?.person !== caller.person)
              return { ok: false, error: { code: 'invalid_input', paths: ['devicePreview.way'] } };
            if (enabled) hidden.delete(way);
            else hidden.add(way);
            changed(caller.person);
            return ok(
              NotifySettings.parse({ ...(settings.get(caller.person) ?? first), link: options.link() }),
            );
          }
          if (update.quiet) {
            try {
              new Intl.DateTimeFormat('en', { timeZone: update.quiet.timeZone });
            } catch {
              return { ok: false, error: { code: 'invalid_input', paths: ['quiet.timeZone'] } };
            }
          }
          const next = { ...(settings.get(caller.person) ?? first), ...update };
          settings.set(caller.person, next);
          changed(caller.person);
          return ok(NotifySettings.parse({ ...next, link: options.link() }));
        }
        default:
          return undefined;
      }
    },
    forget(match) {
      alert.forget(match);
      for (const [way, kept] of devices)
        if ((match.way && way === match.way) || (match.person && kept.person === match.person))
          devices.delete(way);
      if (match.person) settings.delete(match.person);
    },
  };
}
