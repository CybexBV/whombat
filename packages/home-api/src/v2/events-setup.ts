/**
 * Home API 2.60: what can start a routine besides Home's own devices (`events.setup`): a calendar, a message another
 * device sends (a webhook), an MQTT message, a camera event, and a router or keypad that says whether a person is home.
 * For the owner, on the home network or the box's own Link.
 *
 * Making a source here gives it a name and a value (`event.<word>`), as in the routine workshop. Who may hear it stays
 * `rules.workshop`'s (`source.permissions.set`), by the same `source` id: a new source starts heard by nobody.
 *
 * - **A webhook's key is shown once**, in the `saved` answer that made it. It never comes again, not for the same request
 *   id either: lost means a new one (`rotate`). `signed` is the safest; `key` needs a header; `address` puts the secret in
 *   the address, for devices that can only call one, and anyone who learns that address can start its routines.
 * - **A webhook works on the home network only**, at the Home box's own address and app port, never through a Whombat, the
 *   box's own Link or the internet.
 * - **A calendar server's login goes to who the owner checked.** A `preview` with a login and no `identity` sends no login:
 *   it says who answers there (`answers`). The app shows that, and that a login goes unencrypted when the identity is
 *   `plain`. A second `preview` with that `identity` sends the login, to it alone.
 * - **A calendar brings times, not texts.** Titles, places and guests stay in the app that read the file.
 * - **Presence needs the person's own yes** (`presence.inputs`), whoever sets the input up.
 */
import { z } from 'zod';
import { Count, Name, RuleId, StateWord, Timestamp } from '../common.js';
import { RequestId, ValueWord } from '../control.js';
import { HomeNetworkAddress } from '../setup.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { CAMERA_AREAS, CameraEventKind, CameraKey, CameraSourceKey } from './cameras.js';
import {
  BrokerRef,
  ConnectionIdentity,
  ConnectionPort,
  ConnectionProblem,
  HOME_SOURCES_SETUP_MINOR,
} from './connections-setup.js';
import { DashboardId } from './dashboards.js';
import { SetupConfirm, SetupRevision } from './device-channels.js';
import { PersonId } from './people.js';
import { EVENT_SOURCE_FIELDS_MAX, EventSourceId, EventValueId, PayloadField } from './rules-workshop.js';
import { fitsHomePage } from './targets.js';

/** The most sources of each kind, and the most times one calendar brings. */
export const EVENT_SOURCES_PER_KIND_MAX = 32;
export const CALENDAR_TIMES_MAX = 400;
export const CALENDAR_AHEAD_DAYS = 400;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;

/** One exact topic: no wildcard, no `$`, no control characters. */
export const EventTopic = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\s#+$\p{C}/][^\s#+\p{C}]*$/u)
  .refine((t) => !t.endsWith('/') && !t.includes('//'), 'an exact topic');

/** When something in a calendar is on. `key` tells a moved event from a new one; it says nothing of what it is. */
export const CalendarTime = z
  .strictObject({ start: Timestamp, end: Timestamp, key: z.string().regex(/^[a-f0-9]{16}$/) })
  .refine((t) => Date.parse(t.start) < Date.parse(t.end), 'ends after it starts');

export const CalendarFrom = z.discriminatedUnion('from', [
  /** The household calendar of a dashboard on this Home box. */
  z.strictObject({ from: z.literal('household'), dashboard: DashboardId }),
  /** A calendar file the app read: its times only, until its last day. */
  z.strictObject({
    from: z.literal('file'),
    until: Timestamp,
    times: z
      .array(CalendarTime)
      .max(CALENDAR_TIMES_MAX)
      .refine((all) => unique(all.map((t) => `${t.key}${t.start}`)), 'each once'),
  }),
  /** An iCalendar file a server on the home network serves (a NAS, Nextcloud), read every 15 minutes. */
  z.strictObject({
    from: z.literal('server'),
    address: HomeNetworkAddress,
    port: ConnectionPort,
    /** The path only: a query or a login in it is refused. */
    path: z.string().regex(/^\/[A-Za-z0-9._~/%@+-]{0,255}$/),
    login: z
      .strictObject({ username: z.string().min(1).max(64), password: z.string().min(1).max(256) })
      .nullable(),
    /** Who the owner checked, copied from `answers`: a login goes to nobody else, and without this it isn't sent. */
    identity: ConnectionIdentity.optional(),
  }),
]);

export const WebhookAuth = z.enum(['signed', 'key', 'address']);
const Methods = z
  .array(z.enum(['POST', 'PUT']))
  .min(1)
  .max(2)
  .refine(unique, 'each once');
/** Lets a routine brought in from Home Assistant be started by the same webhook id or calendar as there. */
const Imported = z.string().min(1).max(128).optional();

export const EventSourceSpec = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('calendar'), calendar: CalendarFrom, imported: Imported }),
  z.strictObject({ kind: z.literal('webhook'), auth: WebhookAuth, methods: Methods, imported: Imported }),
  z.strictObject({
    kind: z.literal('mqtt'),
    broker: BrokerRef,
    topic: EventTopic,
    /** Only a message that is exactly this; null for any. */
    payload: z.string().max(4096).nullable(),
    /** Where the message says which it is and when, so a repeat never counts twice. */
    stamp: z
      .strictObject({ id: z.string().regex(/^\w{1,32}$/), time: z.string().regex(/^\w{1,32}$/) })
      .nullable(),
  }),
  z.strictObject({
    kind: z.literal('camera'),
    source: CameraSourceKey,
    camera: CameraKey,
    events: z.array(CameraEventKind).min(1).max(6).refine(unique, 'each once'),
    /** Null: anywhere in view. */
    areas: z.array(z.enum(CAMERA_AREAS)).min(1).max(4).refine(unique, 'each once').nullable(),
  }),
]);
export type EventSourceSpec = z.infer<typeof EventSourceSpec>;

/** Says whether one person is home: an exact MQTT message, or a signed webhook with `{"state":"home"}` or `away`. */
export const PresenceSetupVia = z.discriminatedUnion('by', [
  z
    .strictObject({
      by: z.literal('mqtt'),
      broker: BrokerRef,
      topic: EventTopic,
      home: z.string().min(1).max(64),
      away: z.string().min(1).max(64),
    })
    .refine((p) => p.home !== p.away, 'home and away differ'),
  z.strictObject({ by: z.literal('webhook') }),
]);

/* What is there ---------------------------------------------------------------------------------------------------- */

/** A source as set up now. A secret, a calendar's times and a server's login never come back. */
export const EventSetupRow = z.strictObject({
  source: EventSourceId,
  kind: z.enum(['calendar', 'webhook', 'mqtt', 'camera']),
  name: Name,
  value: EventValueId,
  /** `held`: restored from a backup, waiting for the owner. `ends`: a calendar file that has run out. */
  state: z.enum(['ready', 'not_ready', 'off', 'held', 'ended']),
  /** Where it comes from, in the owner's own words: a topic, a server's address or a dashboard's name. */
  from: z.string().min(1).max(256).nullable(),
  auth: WebhookAuth.nullable(),
  /** A webhook's address on the home network. Null for `address`: that one is a secret. */
  url: z.string().max(200).nullable(),
  broker: BrokerRef.nullable(),
  rules: Count,
  last: Timestamp.nullable(),
  until: Timestamp.nullable(),
  takenOver: z.boolean(),
});
export type EventSetupRow = z.infer<typeof EventSetupRow>;

export const PresenceSetupRef = z.string().regex(/^pi_[a-z2-7]{16}$/);
export const PresenceSetupRow = z.strictObject({
  input: PresenceSetupRef,
  person: PersonId,
  personName: Name,
  name: Name,
  by: z.enum(['mqtt', 'webhook']),
  freshMinutes: z.int().min(1).max(720),
  /** The person's own answer, not the owner's to give. */
  consent: z.enum(['pending', 'yes', 'no']),
  state: z.enum(['ready', 'not_ready', 'held']),
});

/** A routine that may compare the home's electricity price with a limit of its own (HOM-316), in the currency per kWh. */
export const PriceLimit = z
  .strictObject({
    rule: RuleId,
    import: z.number().min(-10).max(10).nullable(),
    export: z.number().min(-10).max(10).nullable(),
  })
  .refine((p) => p.import !== null || p.export !== null, 'a limit');

const Common = {
  name: Name,
  /** The word in `event.<word>`; unique, and not changed later: routines name it. */
  word: ValueWord,
  /** What a webhook or MQTT message may say, typed; nothing else of it is read. */
  fields: z
    .array(PayloadField)
    .max(EVENT_SOURCE_FIELDS_MAX)
    .refine((all) => unique(all.map((f) => f.field)), 'each once'),
};

export const EventsChange = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('add'), ...Common, spec: EventSourceSpec }),
  /** The same kind of source with its new settings. A webhook keeps its key; a server's `login: null` clears it. */
  z.strictObject({
    kind: z.literal('edit'),
    source: EventSourceId,
    name: Name,
    fields: Common.fields,
    spec: EventSourceSpec,
  }),
  /** A new key; the old one stops at once. */
  z.strictObject({ kind: z.literal('rotate'), source: z.union([EventSourceId, PresenceSetupRef]) }),
  z.strictObject({ kind: z.literal('switch'), source: EventSourceId, on: z.boolean() }),
  z.strictObject({ kind: z.literal('remove'), source: z.union([EventSourceId, PresenceSetupRef]) }),
  z.strictObject({
    kind: z.literal('presence.add'),
    person: PersonId,
    name: Name,
    freshMinutes: z.int().min(1).max(720),
    via: PresenceSetupVia,
  }),
  z.strictObject({ kind: z.literal('price'), limit: PriceLimit }),
  z.strictObject({ kind: z.literal('price.remove'), rule: RuleId }),
  /** After a restore: use every source again, with the keys from the backup. */
  z.strictObject({ kind: z.literal('resume') }),
]);
export type EventsChange = z.infer<typeof EventsChange>;

export const EventsSetupInput = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('list'),
    after: z
      .string()
      .regex(/^o\d{1,7}$/)
      .optional(),
  }),
  z.strictObject({ action: z.literal('preview'), revision: SetupRevision, change: EventsChange }),
  z.strictObject({ action: z.literal('confirm'), confirm: SetupConfirm, request: RequestId }),
  z.strictObject({ action: z.literal('undo'), undo: RequestId }),
  /** Whether a source hears something in the next minute: starts no routine. Ask again with the same input. */
  z.strictObject({ action: z.literal('listen'), source: EventSourceId }),
]);
export type EventsSetupInput = z.infer<typeof EventsSetupInput>;

export const EVENTS_REFUSALS = [
  'stale',
  'expired',
  'unknown_confirm',
  'request_reused',
  'unknown_ref',
  'full',
  'word_taken',
  /** That topic, webhook or camera already is a source or a person's presence. */
  'already_added',
  /** The camera can't report it, or this kind takes no fields. */
  'unsupported',
  'broker_not_ready',
  'unknown_person',
  'no_room',
] as const;
export const EventsRefusal = z.enum(EVENTS_REFUSALS);

/** What the sender needs, this once. */
export const WebhookOnce = z.strictObject({
  url: z.string().max(260),
  auth: WebhookAuth,
  /** The header for `key`; the signing key for `signed`; null for `address`, whose url holds it. */
  secret: z.string().min(16).max(200).nullable(),
});

export const EventsSetupOutput = z
  .discriminatedUnion('status', [
    z
      .strictObject({
        status: z.literal('list'),
        revision: SetupRevision,
        sources: z.array(EventSetupRow).max(32),
        /** With the first page only. */
        presence: z.array(PresenceSetupRow).max(32),
        prices: z.array(PriceLimit).max(32),
        next: z
          .string()
          .regex(/^o\d{1,7}$/)
          .nullable(),
      })
      .refine(fitsHomePage),
    z.strictObject({
      status: z.literal('preview'),
      revision: SetupRevision,
      confirm: SetupConfirm,
      expires: Timestamp,
      /** Routines that lose this source or, for `imported`, that it would start. */
      rules: z
        .array(z.strictObject({ rule: RuleId, name: Name, effect: z.enum(['starts', 'loses']) }))
        .max(32),
      rulesMore: Count,
      /** Anyone on the home network could send it: a webhook by address, or an open or unencrypted broker. */
      anyone: z.boolean(),
      /** A calendar's next times, to check it is the right one. */
      next: z.array(z.strictObject({ start: Timestamp, end: Timestamp })).max(3),
    }),
    /**
     * Instead of a preview of a calendar server with a login: who answers there now, and no login was sent. `identity`
     * null: nobody does, or it can't be trusted (`problem`). `changed`: another one than the `identity` given.
     */
    z
      .strictObject({
        status: z.literal('answers'),
        revision: SetupRevision,
        identity: ConnectionIdentity.nullable(),
        problem: ConnectionProblem.nullable(),
      })
      .refine((a) => a.identity !== null || a.problem !== null, 'who, or why not'),
    z.strictObject({
      status: z.literal('saved'),
      request: RequestId,
      again: z.boolean(),
      revision: SetupRevision,
      row: EventSetupRow.nullable(),
      /** Only in the first answer to an `add`, `presence.add` or `rotate` of a webhook. Never when `again`. */
      once: WebhookOnce.nullable(),
      undo: RequestId.nullable(),
      undoUntil: Timestamp.nullable(),
    }),
    z.strictObject({ status: z.literal('undone'), revision: SetupRevision }),
    z.strictObject({
      status: z.literal('listening'),
      until: Timestamp,
      heard: z
        .strictObject({
          at: Timestamp,
          /** The declared fields as read; `read: false` when one was missing or out of range. */
          fields: z
            .array(
              z.strictObject({
                field: ValueWord,
                read: z.boolean(),
                says: z.union([z.number(), z.boolean(), StateWord]).nullable(),
              }),
            )
            .max(EVENT_SOURCE_FIELDS_MAX),
        })
        .nullable(),
      /** Something came for it and was refused: a wrong key, an old or repeated message, or too much. Counts only. */
      refused: Count,
    }),
    z.strictObject({ status: z.literal('refused'), why: EventsRefusal, revision: SetupRevision }),
  ])
  .refine((o) => o.status !== 'saved' || !o.again || o.once === null, 'a key is shown once');
export type EventsSetupOutput = z.infer<typeof EventsSetupOutput>;

export const EVENTS_SETUP_CALL_SPECS = {
  'events.setup': {
    ...read(EventsSetupInput, EventsSetupOutput),
    need: 'owner' as const,
    changes: 'rules',
    since: HOME_SOURCES_SETUP_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;
