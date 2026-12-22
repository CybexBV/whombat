/**
 * What changes on its own, in Home API 2, and where it goes.
 *
 * The Home box's own messages (values, Compare, the box, what changed, a join waiting) go to each person inside their
 * sealed app session (`live` frames), and to a linked Whombat only for its screens and assistant. Whombat's own
 * messages go as its realtime event (`HOME_IN_WHOMBAT.event`): that its links changed or one came up or went down, on
 * the topic of the person the links are for (`me:`), and a tunnel's sealed pieces on that tunnel's topic
 * (`homebox:<tunnel>`), which only the session that opened it follows. An app skips a kind it doesn't know.
 */
import { z } from 'zod';
import { RuleId, Timestamp } from '../common.js';
import { HomeLiveMessage as HomeLive1 } from '../live.js';
import { PeerIdString } from '../pairing.js';
import { ButtonHeardLive } from './buttons.js';
import { ConnectorBuildLive, ConnectorSetupLive } from './connectors.js';
import {
  MatterCommissioningLive,
  ZigbeeJoinedLive,
  ZigbeeLeftLive,
  ZigbeePermitJoinLive,
} from './device-setup.js';
import { MoveAiLive } from './move-ai.js';
import { JoinId } from './people.js';
import { RunSummary } from './rules.js';
import { SealedData, SealedSeq, TunnelClosedWhy, TunnelId } from './tunnel.js';

export {
  HOME_LIVE_VALUES_MAX,
  HomeBoxMessageEvent,
  HomeLiveCarried,
  type HomeLiveChange,
  splitLiveValues,
} from '../live.js';

type Live1Option = (typeof HomeLive1.options)[number];
/** 1.x's message of this kind, the same schema. */
function fromV1<K extends 'values' | 'compare' | 'box' | 'control'>(kind: K) {
  const option = HomeLive1.options.find((o) => o.shape.kind.value === kind);
  if (!option) throw new Error(`no 1.x live message ${kind}`);
  return option as Extract<Live1Option, { shape: { kind: z.ZodLiteral<K> } }>;
}

/**
 * What a `changed` message may name; `rules` and `scenes` from 2.1, `migration` from 2.4, `discovery` from 2.6,
 * `remote_help` from 2.7, `health`, `voice`, `mode`, `presence`, `favourites` and `notify` from 2.8, `connectors` and
 * `builder` from 2.9.
 */
export const CHANGED_WHAT_2_12 = [
  'rooms',
  'devices',
  'settings',
  'people',
  'invites',
  'joins',
  'you',
  'rules',
  'scenes',
  'migration',
  'discovery',
  'remote_help',
  'health',
  'voice',
  'mode',
  'presence',
  'favourites',
  'notify',
  'connectors',
  'builder',
] as const;
export const CHANGED_WHAT_2_13 = [
  ...CHANGED_WHAT_2_12,
  // 2.13. Invalidate the affected views. Never broadcast a person's result or evidence.
  'targets',
  'plans',
  'light_results',
  'decisions',
  'diagnostics',
] as const;
export const CHANGED_WHAT_2_14 = [
  ...CHANGED_WHAT_2_13,
  // 2.14. Dashboards, to the sessions that may see the one that changed; the AI move, to owners and admins.
  'dashboards',
  'move_ai',
  // 2.55. A gate, garage door or lock moved, was set up, or someone's right changed: read `access`.
  'access',
] as const;
export const CHANGED_WHAT = [
  ...CHANGED_WHAT_2_14,
  // 2.59. The alarm (a phase, a latch, a door, the setup: read `alarm`) and the safety sensors (read `safety`).
  'alarm',
  'safety',
] as const;
const ChangedWhat = z.enum(CHANGED_WHAT);

export const HomeLiveMessage = z.discriminatedUnion('kind', [
  /** From Whombat: the Home boxes it links for its person changed (joined, removed, jobs): read `boxes` again. */
  z.object({ kind: z.literal('links') }),
  /** From Whombat: its link to this Home box came up or went down. */
  z.object({
    kind: z.literal('link'),
    box: PeerIdString,
    state: z.enum(['connected', 'unreachable']),
    since: Timestamp,
  }),
  /** From Whombat: the Home box's next sealed piece on a tunnel this session opened. */
  z.object({ kind: z.literal('sealed'), tunnel: TunnelId, seq: SealedSeq, data: SealedData }),
  /** From Whombat: the tunnel ended. */
  z.object({ kind: z.literal('sealed_closed'), tunnel: TunnelId, why: TunnelClosedWhy }),
  /** From the Home box: values, Compare's counts, the box itself and the owner's pause, as in 1.2. */
  fromV1('values'),
  fromV1('compare'),
  fromV1('box'),
  fromV1('control'),
  /**
   * From the Home box: something an app shows changed shape; read it again. `you`: this person's role or ways in, and
   * from 2.47 their own assistant choice (`assistant.choice`). From 2.1 `rules` and `scenes` too: one was saved, switched or deleted. From 2.4 `migration`, to owners and admins: the
   * move from Home Assistant took a step, or a shadow day ended. From 2.7 `remote_help`, to owners: remote help was
   * turned on, changed or stopped, ran out or locked itself out, or someone connected or left (read `remoteHelp`). From
   * 2.8 `health` (device health changed), `voice` (Matter voice bridge changed), `mode` (home mode or guests changed),
   * `presence` (someone's shared presence or opt-in changed), `favourites` (this person's favourites changed) and
   * `notify` (this person's push devices/settings or the box's own Link changed). From 2.9, to owners and admins,
   * `connectors` (one was added, enabled, removed, changed state, or an action's permission changed) and `builder` (the
   * switch, the AI sign-in or a build changed; read `builder.status`). From 2.14 `dashboards` (one this person may see
   * was saved or deleted, or their start dashboard changed; read `dashboards` and the one shown) and, to owners and
   * admins, `move_ai` (the AI move's run or its suggestions changed; read `move.ai` and `move.ai.proposals`).
   */
  z.object({
    kind: z.literal('changed'),
    what: z.array(ChangedWhat).min(1).max(CHANGED_WHAT.length),
  }),
  /** From the Home box, from 2.1: a rule ran (or didn't, and why); the Automations tab shows it as its last run. */
  z.object({ kind: z.literal('rule_ran'), rule: RuleId, run: RunSummary }),
  /** From the Home box, to the owner: someone proved the letters and waits for a yes. */
  z.object({ kind: z.literal('join_waiting'), join: JoinId, name: z.string().trim().min(1).max(80) }),
  /** From the Home box, from 2.8: Zigbee permit-join window opened or closed. */
  ZigbeePermitJoinLive,
  /** From the Home box, from 2.8: a Zigbee device joined and got a device id. */
  ZigbeeJoinedLive,
  /** From the Home box, from 2.8: a Zigbee device left the network. */
  ZigbeeLeftLive,
  /** From the Home box, from 2.8: live progress step while commissioning a Matter device. */
  MatterCommissioningLive,
  /** From the Home box, from 2.9: a build moved on or ended. */
  ConnectorBuildLive,
  /** From the Home box, from 2.9: a connector's setup needs an answer. */
  ConnectorSetupLive,
  /** From the Home box, from 2.14: the AI move's run moved on or ended. */
  MoveAiLive,
  /** From the Home box, from 2.54, to the session that looks for a button: one was used. */
  ButtonHeardLive,
]);
export type HomeLiveMessage = z.infer<typeof HomeLiveMessage>;
export type HomeLiveKind = HomeLiveMessage['kind'];

/**
 * Where each kind goes: Whombat's realtime event on the person's topic (`me`) or the tunnel's (`tunnel`), or the Home
 * box's sealed session and link (`sealed`), never a topic: Whombat can't read those.
 */
export const HOME_LIVE_ROUTE: Record<HomeLiveKind, 'me' | 'tunnel' | 'sealed'> = {
  links: 'me',
  link: 'me',
  sealed: 'tunnel',
  sealed_closed: 'tunnel',
  values: 'sealed',
  compare: 'sealed',
  box: 'sealed',
  control: 'sealed',
  changed: 'sealed',
  join_waiting: 'sealed',
  rule_ran: 'sealed',
  zigbee_permit_join: 'sealed',
  zigbee_joined: 'sealed',
  zigbee_left: 'sealed',
  matter_commissioning: 'sealed',
  connector_build: 'sealed',
  connector_setup: 'sealed',
  move_ai: 'sealed',
  button_heard: 'sealed',
};

/** A carried message as an app reads it: null for a kind it doesn't know; throws for a known kind that doesn't fit. */
export function readHomeLive(message: { kind: string }): HomeLiveMessage | null {
  if (!Object.hasOwn(HOME_LIVE_ROUTE, message.kind)) return null;
  return HomeLiveMessage.parse(message);
}
