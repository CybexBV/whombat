/**
 * The automation triggers that listen to a connection's own events (docs/decisions/direct-automations.md,
 * docs/decisions/freshworks.md): Home Assistant states, what UniFi Protect sees, and a help desk's new tickets and
 * customers' answers. Part of `AutomationTrigger` (`automation.ts`, which re-exports them).
 */
import { z } from 'zod';
import { ConnectionId } from '../ids.js';

/** What to do with a local time that does not exist (spring forward) or happens twice (fall back). */
export const DstPolicy = z
  .object({
    /** `shift`: run at the same wall-clock distance after the gap (02:30 → 03:30); `skip`: not that day. */
    skipped: z.enum(['shift', 'skip']).default('shift'),
    /** `once`: the first of the two; `twice`: both. */
    repeated: z.enum(['once', 'twice']).default('once'),
  })
  .strict();
export type DstPolicy = z.infer<typeof DstPolicy>;

/** A Home Assistant entity id: `binary_sensor.water_leak`. */
export const HomeEntityId = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_]{1,64}\.[a-z0-9_]{1,128}$/, {
    message: 'Expected an entity id like binary_sensor.water_leak',
  });

/** A Home Assistant state as it reports it (`on`, `off`, `open`, `home`, `unavailable`). */
export const HomeState = z.string().trim().min(1).max(64);

/**
 * A Home Assistant entity changing to a state (docs/decisions/direct-automations.md): `binary_sensor.water_leak` turning
 * `on`, optionally only once it has stayed so for `forMinutes`. The box follows only the entities live automations name
 * (`subscribe_entities` with their ids, never every entity) and signs `home.state_changed` for them.
 */
export const HomeStateTrigger = z
  .object({
    kind: z.literal('home_state'),
    /** The Home Assistant connection (Settings → Connections). */
    connectionId: ConnectionId,
    entity: HomeEntityId,
    /** The entity's name as Home Assistant showed it when the automation was made (“Water leak”), for its words. */
    entityName: z.string().trim().min(1).max(120).optional(),
    /** The state it changes to, compared without case. */
    to: HomeState,
    /** Only when it comes from this state. */
    from: HomeState.optional(),
    /** Only once it has stayed in `to` this long. */
    forMinutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .optional(),
  })
  .strict();
export type HomeStateTrigger = z.infer<typeof HomeStateTrigger>;

/** What UniFi Protect sees that can start an automation: a ring, a smart detection, an alarm it hears. */
export const ProtectEvent = z.enum([
  'ring',
  'person',
  'vehicle',
  'animal',
  'package',
  'smoke',
  'co',
  'glass',
  'siren',
]);
export type ProtectEvent = z.infer<typeof ProtectEvent>;

/**
 * Something UniFi Protect sees (docs/decisions/direct-automations.md): the doorbell rings, a camera sees a person, a
 * camera hears a smoke or CO alarm. From the event stream the box already follows; signed as `protect.detected` only
 * for connections a live automation listens to.
 */
export const ProtectTrigger = z
  .object({
    kind: z.literal('protect'),
    /** The UniFi Protect connection (Settings → Connections). */
    connectionId: ConnectionId,
    event: ProtectEvent,
    /** Only this camera or doorbell (Protect's id); every one when absent. */
    camera: z.string().trim().min(1).max(200).optional(),
    /** Its name as Protect showed it (“Front door”), for the words. */
    cameraName: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
export type ProtectTrigger = z.infer<typeof ProtectTrigger>;

/**
 * What happens in a help desk that starts a run: a new ticket, or the person who asked (the customer, the employee)
 * answers on one. Never an agent's reply, a note or the ticket being made.
 */
export const HelpdeskTriggerEvent = z.enum(['ticket_created', 'requester_replied']);
export type HelpdeskTriggerEvent = z.infer<typeof HelpdeskTriggerEvent>;

/** A ticket's priority, as both Freshdesk and Freshservice number them 1 to 4. */
export const HelpdeskPriority = z.enum(['low', 'medium', 'high', 'urgent']);
export type HelpdeskPriority = z.infer<typeof HelpdeskPriority>;

/** Freshservice's two kinds of ticket: something broke, or someone asks for something. */
export const HelpdeskTicketType = z.enum(['incident', 'service_request']);
export type HelpdeskTicketType = z.infer<typeof HelpdeskTicketType>;

/** A help desk group's id, as the help desk numbers it (a JSON number is taken too). */
export const HelpdeskGroupId = z.union([
  z.string().regex(/^[1-9][0-9]{0,19}$/, { message: 'Expected the group’s number, like 103000123' }),
  z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .transform((n) => String(n)),
]);

/**
 * A new ticket or a customer's answer in a Freshdesk or Freshservice connection (docs/decisions/freshworks.md). The box
 * can't be reached from outside, so it reads the connections a live automation listens to about once a minute; only
 * tickets and answers that come after it started listening fire, and what the customer wrote reaches the agent fenced
 * as outsider content, as mail does.
 */
export const HelpdeskTrigger = z
  .object({
    kind: z.literal('helpdesk'),
    /** The Freshdesk or Freshservice connection (Settings → Connections). */
    connectionId: ConnectionId,
    event: HelpdeskTriggerEvent,
    /** Only tickets of these priorities; every priority when absent. */
    priorities: z.array(HelpdeskPriority).min(1).max(4).optional(),
    /** Only tickets assigned to this group (the help desk's id); every group when absent. */
    groupId: HelpdeskGroupId.optional(),
    /** The group's name, for the words; on its own, tickets of the group of that name (compared without case). */
    groupName: z.string().trim().min(1).max(120).optional(),
    /** Freshservice only: only incidents or only service requests. */
    ticketType: HelpdeskTicketType.optional(),
  })
  .strict();
export type HelpdeskTrigger = z.infer<typeof HelpdeskTrigger>;
