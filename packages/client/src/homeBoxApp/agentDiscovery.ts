/**
 * Finding the person's own Whombats that could answer for a home, and how each is right now
 * (docs/decisions/product-apps.md). Three lists say which Whombats there are, each only a hint of its own:
 * - the app's sessions with the person's Whombats (`HaWhombatSource`): the only word on whose a Whombat is and whether it
 *   answers now, read through its own private Chat;
 * - the account's directory (control's `devices.list`): which Whombats the account has and when control last saw them;
 * - the signed passkey list: the boxes the person's passkey opens, with control's word on which are homes.
 *
 * Nothing here opens a session. A Whombat the app holds no session with is `closed`: the person connects it on purpose
 * (`homeAgentConnectScope`), and only that one. A member's Whombat is never read. A Whombat only counts as `ready`
 * once its own session said the person owns it and has a private Chat with an assistant there.
 *
 * Pure apart from `checkHomeAgent`, which reads the Whombat over the session the app already holds.
 */
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import type { HaWhombatSource } from '../homeBox/v2/whombat';
import type { ApplianceSummary } from '../managed/control';
import { fingerprintOf } from '../managed/fingerprint';
import type { PersonalSignInScope } from '../managed/personal-passkey-scope';
import type { PersonalSignIn } from '../managed/personal-passkeys';
import type { ApplianceSession } from '../session/types';
import {
  type HomeAgentLink,
  type HomeAgentPin,
  type HomeAgentRights,
  homeAgentAllows,
  homeAgentMayApply,
} from './agentLink';
import { type HomeDestination, homePrivateChat } from './homeQuestion';

/**
 * How one Whombat is for this home now:
 * - `ready`: the person owns it and it has a private Chat with an assistant; it can be picked.
 * - `checking`: the app holds an open session and is reading it.
 * - `connecting`: the app is opening its session with it.
 * - `closed`: the account or the passkey list names it, but this app holds no session with it: connect it on purpose.
 * - `unreachable`: the app's session with it isn't open (offline, closed, reconnecting).
 * - `not_owner`: the person is a member there: it is never asked.
 * - `unsupported`: the person owns it, but it has no private Chat with an assistant for Home (an older Whombat).
 */
export type HomeAgentAvailability =
  | 'ready'
  | 'checking'
  | 'connecting'
  | 'closed'
  | 'unreachable'
  | 'not_owner'
  | 'unsupported';

export interface HomeAgentCandidate {
  /** Its device id where the account lists it, else `peer:<PeerId>`. */
  id: string;
  device: string | null;
  /** Its PeerId, where known. */
  appliance: string | null;
  name: string;
  /** The assistant's name, once its Chat was read. */
  assistantName: string | null;
  availability: HomeAgentAvailability;
  /** When control last heard from it (epoch seconds), a hint for “last seen”. */
  lastSeenAt: number | null;
  /** Where a question goes and what is pinned when the person picks it: only when `ready`. */
  destination: HomeDestination | null;
  pin: HomeAgentPin | null;
}

/**
 * What discovery found, as one word for the screen:
 * - `looking`: the app doesn't know the person's Whombats yet, or is still opening or reading one.
 * - `found`: at least one is `ready`.
 * - `connect`: none is ready, and one the person may own can be connected here on purpose.
 * - `unreachable`: the person has a Whombat of their own, but none answers now.
 * - `unsupported`: the person's own Whombats can't answer for Home yet.
 * - `none`: no Whombat of the person's own on this account.
 */
export type HomeAgentDiscoveryState =
  | 'looking'
  | 'found'
  | 'connect'
  | 'unreachable'
  | 'unsupported'
  | 'none';

export interface HomeAgentDiscovery {
  state: HomeAgentDiscoveryState;
  candidates: readonly HomeAgentCandidate[];
}

/** What reading one Whombat over its open session said. */
export type HomeAgentCheck =
  | { kind: 'ready'; destination: HomeDestination; pin: HomeAgentPin }
  | { kind: 'unreachable' | 'not_owner' | 'unsupported' };

/** The session's own word on which box and account it is, or null while it isn't open on the app channel. */
function sessionIds(session: ApplianceSession | null | undefined) {
  const state = session?.state();
  if (state?.status !== 'open' || state.info.channel !== 'app' || !state.info.account) return null;
  return { appliance: state.info.appliance.id, account: state.info.account.id };
}

/**
 * Reads one of the person's Whombats over the session the app holds, exactly as a question to it would: the person
 * must own it and have one private Chat with an assistant there. A member's Whombat isn't read at all.
 */
export async function checkHomeAgent(source: HaWhombatSource): Promise<HomeAgentCheck> {
  const session = source.session;
  const before = sessionIds(session);
  if (!session || !before) return { kind: 'unreachable' };
  if (!source.owner) return { kind: 'not_owner' };
  let chat: Awaited<ReturnType<typeof homePrivateChat>>['chat'];
  try {
    chat = (await homePrivateChat(session)).chat;
  } catch {
    return sessionIds(session) ? { kind: 'unsupported' } : { kind: 'unreachable' };
  }
  const after = sessionIds(session);
  if (!after || after.appliance !== before.appliance || after.account !== before.account)
    return { kind: 'unreachable' };
  return {
    kind: 'ready',
    destination: { id: source.device, name: `${source.name} · ${chat.name}`, session, chat },
    pin: {
      device: source.device,
      appliance: after.appliance,
      account: after.account,
      assistant: chat.assistant,
      name: source.name.trim().slice(0, 200) || nameOf(after.appliance),
      assistantName: chat.name.trim().slice(0, 200) || null,
    },
  };
}

/** A check is good only for the very session it read. */
export interface HomeAgentCheckFor {
  session: ApplianceSession;
  check: HomeAgentCheck;
}

export interface HomeAgentSeen {
  /** The app's Whombats with its session to each (the hub's `assistantSources`). */
  sources: readonly HaWhombatSource[];
  /** Whether the app knows the person's Whombats yet; false while it is still starting. */
  known?: boolean;
  /** The account's directory, where the app has it. */
  directory?: readonly ApplianceSummary[] | null;
  /** The signed passkey list this device keeps. */
  passkey?: PersonalPasskeyList | null;
  /** Home boxes this device keeps itself: never offered as an assistant. */
  homes?: readonly string[];
  /** The reads done so far, by device id. */
  checks?: ReadonlyMap<string, HomeAgentCheckFor>;
}

const peerKey = (peer: string) => `peer:${peer}`;

/** A Whombat nobody named, by its fingerprint; a PeerId that isn't one doesn't stop the list. */
function nameOf(peer: string): string {
  try {
    return fingerprintOf(peer);
  } catch {
    return peer.slice(-8);
  }
}

function sourceAvailability(
  source: HaWhombatSource,
  check: HomeAgentCheckFor | undefined,
): HomeAgentAvailability {
  if (source.connecting) return 'connecting';
  const open = source.session?.state().status === 'open';
  if (!open) return 'unreachable';
  if (!source.owner) return 'not_owner';
  if (!check || check.session !== source.session) return 'checking';
  return check.check.kind;
}

/** Puts together what the app knows into one list, the app's own sessions first. Opens nothing, reads nothing. */
export function homeAgentDiscovery(seen: HomeAgentSeen): HomeAgentDiscovery {
  const homes = new Set([...(seen.homes ?? []), ...(seen.passkey?.homeBoxes ?? [])]);
  const directory = (seen.directory ?? []).filter(
    (a) => a.state === 'claimed' && !homes.has(a.contentPeerId),
  );
  const byDevice = new Map(directory.map((a) => [a.device, a]));
  const candidates: HomeAgentCandidate[] = [];
  const peers = new Set<string>();
  const devices = new Set<string>();
  for (const source of seen.sources) {
    if (devices.has(source.device)) continue;
    devices.add(source.device);
    const listed = byDevice.get(source.device);
    const open = sessionIds(source.session);
    const appliance = open?.appliance ?? listed?.contentPeerId ?? null;
    if (appliance && homes.has(appliance)) continue;
    if (appliance) peers.add(appliance);
    const check = seen.checks?.get(source.device);
    const availability = sourceAvailability(source, check);
    const ready = availability === 'ready' && check?.check.kind === 'ready' ? check.check : null;
    candidates.push({
      id: source.device,
      device: source.device,
      appliance,
      name: source.name,
      assistantName: ready?.pin.assistantName ?? null,
      availability,
      lastSeenAt: listed?.lastSeenAt ?? null,
      destination: ready?.destination ?? null,
      pin: ready?.pin ?? null,
    });
  }
  for (const a of directory) {
    if (devices.has(a.device) || peers.has(a.contentPeerId)) continue;
    devices.add(a.device);
    peers.add(a.contentPeerId);
    candidates.push({
      id: a.device,
      device: a.device,
      appliance: a.contentPeerId,
      name: a.name ?? nameOf(a.contentPeerId),
      assistantName: null,
      availability: 'closed',
      lastSeenAt: a.lastSeenAt,
      destination: null,
      pin: null,
    });
  }
  for (const peer of seen.passkey?.record.appliances ?? []) {
    if (peers.has(peer) || homes.has(peer)) continue;
    peers.add(peer);
    candidates.push({
      id: peerKey(peer),
      device: null,
      appliance: peer,
      name: nameOf(peer),
      assistantName: null,
      availability: 'closed',
      lastSeenAt: null,
      destination: null,
      pin: null,
    });
  }
  return { state: discoveryState(candidates, seen.known !== false), candidates };
}

function discoveryState(candidates: readonly HomeAgentCandidate[], known: boolean): HomeAgentDiscoveryState {
  const has = (a: HomeAgentAvailability) => candidates.some((c) => c.availability === a);
  if (has('ready')) return 'found';
  if (!known || has('checking') || has('connecting')) return 'looking';
  if (has('closed')) return 'connect';
  if (has('unreachable')) return 'unreachable';
  if (has('unsupported')) return 'unsupported';
  return 'none';
}

/** The pinned Whombat, still the same box, account and assistant. */
function samePin(a: HomeAgentPin, b: HomeAgentPin) {
  return (
    a.device === b.device &&
    a.appliance === b.appliance &&
    a.account === b.account &&
    a.assistant === b.assistant
  );
}

/**
 * The person's choice for this home against what discovery found now. Never falls back to another Whombat: anything
 * but `ready` asks the person to wait, connect, or pick again.
 * - `manual`: nothing chosen (`skipped` says the person put setup off): Ask lets the person pick each time.
 * - `off`: the person switched the assistant off for this home: no Ask.
 * - `ready`: the pinned Whombat answers, with the person's rights; `destination` is where a question goes.
 * - `waiting`: still finding out.
 * - `closed`: this app holds no session with it: connect it on purpose (`candidate`).
 * - `unreachable`: it doesn't answer now.
 * - `changed`: something else answers under its name (another box, account or assistant), or the person no longer owns
 *   it or it can't answer for Home: pick again.
 * - `missing`: the account no longer lists it.
 */
export type HomeAgentResolved =
  | { kind: 'manual'; skipped: boolean }
  | { kind: 'off' }
  | {
      kind: 'ready';
      pin: HomeAgentPin;
      rights: HomeAgentRights;
      destination: HomeDestination;
      candidate: HomeAgentCandidate;
    }
  | { kind: 'waiting' | 'unreachable' | 'changed' | 'missing'; pin: HomeAgentPin; rights: HomeAgentRights }
  | {
      kind: 'closed';
      pin: HomeAgentPin;
      rights: HomeAgentRights;
      candidate: HomeAgentCandidate;
    };

export function resolveHomeAgent(link: HomeAgentLink, discovery: HomeAgentDiscovery): HomeAgentResolved {
  if (link.kind === 'unset') return { kind: 'manual', skipped: false };
  if (link.kind === 'skipped') return { kind: 'manual', skipped: true };
  if (link.kind === 'off') return { kind: 'off' };
  const { pin, rights } = link;
  const candidate =
    discovery.candidates.find((c) => c.device === pin.device) ??
    discovery.candidates.find((c) => c.appliance === pin.appliance);
  if (!candidate) return { kind: discovery.state === 'looking' ? 'waiting' : 'missing', pin, rights };
  // A phone can recognise the peer in its signed list before it knows the account's device id.
  // It can offer to connect. Only a live session matching the entire pin can receive a question.
  if (
    candidate.device === null &&
    candidate.appliance === pin.appliance &&
    candidate.availability === 'closed'
  )
    return { kind: 'closed', pin, rights, candidate };
  if (candidate.device !== pin.device || (candidate.appliance && candidate.appliance !== pin.appliance))
    return { kind: 'changed', pin, rights };
  switch (candidate.availability) {
    case 'ready':
      return candidate.pin && candidate.destination && samePin(candidate.pin, pin)
        ? { kind: 'ready', pin, rights, destination: candidate.destination, candidate }
        : { kind: 'changed', pin, rights };
    case 'checking':
    case 'connecting':
      return { kind: 'waiting', pin, rights };
    case 'closed':
      return { kind: 'closed', pin, rights, candidate };
    case 'unreachable':
      return { kind: 'unreachable', pin, rights };
    default:
      return { kind: 'changed', pin, rights };
  }
}

/**
 * The scope of a passkey touch that connects the Whombat the person picked, from Home: it opens that one Whombat and
 * nothing else, not even the person's homes. Null unless the signed list names it and nobody said it is a home.
 */
export function homeAgentConnectScope(
  candidate: Pick<HomeAgentCandidate, 'appliance' | 'availability'>,
  list: PersonalPasskeyList | null | undefined,
  homes: readonly string[] = [],
): PersonalSignInScope | null {
  const peer = candidate.appliance;
  if (!peer || !list || candidate.availability !== 'closed') return null;
  if (!list.record.appliances.includes(peer)) return null;
  if ((list.homeBoxes ?? []).includes(peer) || homes.includes(peer)) return null;
  return { app: 'home', integration: [peer], only: [peer] };
}

/**
 * What connecting the picked Whombat did:
 * - `connected`: this device is let in there now: discovery reads it next, and the person picks it once it is ready.
 * - `offline`, `refused`, `failed`: it didn't open (the reason is the sign-in's).
 * - `not_listed`: the touch's list doesn't name it.
 * - `unexpected`: something else opened too, or it answered as a home: nothing of this touch is used.
 */
export type HomeAgentConnectOutcome =
  | { kind: 'connected'; appliance: string; host: string | null }
  | { kind: 'offline' | 'refused' | 'failed' | 'not_listed' | 'unexpected' };

export function homeAgentConnectOutcome(result: PersonalSignIn, appliance: string): HomeAgentConnectOutcome {
  if (!result.list.record.appliances.includes(appliance)) return { kind: 'not_listed' };
  const others = result.outcomes.filter((o) => o.appliance !== appliance && o.kind === 'open');
  if (others.length > 0) return { kind: 'unexpected' };
  const mine = result.outcomes.filter((o) => o.appliance === appliance);
  const outcome = mine[0];
  if (mine.length !== 1 || !outcome) return { kind: 'failed' };
  if (outcome.homeBox) return { kind: 'unexpected' };
  if (outcome.kind === 'open') return { kind: 'connected', appliance, host: outcome.host };
  return { kind: outcome.kind };
}

/** The Whombat a question must go to when the person chose one, as its session must still say. */
export interface HomeAskOnly {
  device: string;
  appliance: string;
  account: string;
  assistant: string;
}

/**
 * What the person's choice lets Ask do in this home now, for the Ask form and its review:
 * - `hidden`: no Ask for this home (the person switched the assistant off).
 * - `blocked`: Ask has no Whombat to go to now (it's being checked, needs connecting, doesn't answer, changed or left
 *   the account): show why, never another Whombat instead.
 * - `only`: the one Whombat a question may go to; null while the person picks each time (manual Ask, as always).
 * - `topics`, `extra`, `mayApply`: what the rights allow. Manual Ask allows what it always did.
 * Null (the home or person isn't known yet) allows nothing.
 */
export interface HomeAskGate {
  hidden: boolean;
  blocked: 'waiting' | 'closed' | 'unreachable' | 'changed' | 'missing' | null;
  only: HomeAskOnly | null;
  topics<T extends string>(topics: readonly T[]): T[];
  extra: boolean;
  mayApply(kind: string): boolean;
}

export function homeAskGate(resolved: HomeAgentResolved | null): HomeAskGate {
  const none: HomeAskGate = {
    hidden: false,
    blocked: 'waiting',
    only: null,
    topics: () => [],
    extra: false,
    mayApply: () => false,
  };
  if (!resolved) return none;
  switch (resolved.kind) {
    case 'manual':
      return {
        hidden: false,
        blocked: null,
        only: null,
        topics: (topics) => [...topics],
        extra: true,
        mayApply: () => true,
      };
    case 'off':
      return { ...none, hidden: true, blocked: null };
    case 'ready': {
      const { pin, rights } = resolved;
      return {
        hidden: false,
        blocked: null,
        only: {
          device: pin.device,
          appliance: pin.appliance,
          account: pin.account,
          assistant: pin.assistant,
        },
        topics: (topics) => topics.filter((t) => homeAgentAllows(rights, t)),
        extra: rights.read,
        mayApply: (kind) => homeAgentMayApply(rights, kind),
      };
    }
    default:
      return { ...none, blocked: resolved.kind };
  }
}

/** The destinations a question may go to under `gate`: all of the person's own (manual), or the one they chose. */
export function homeAskDestinations<D extends Pick<HomeDestination, 'id' | 'session' | 'chat'>>(
  gate: HomeAskGate,
  destinations: readonly D[],
): D[] {
  if (gate.hidden || gate.blocked) return [];
  const only = gate.only;
  if (!only) return [...destinations];
  return destinations.filter((d) => {
    const ids = sessionIds(d.session);
    return (
      d.id === only.device &&
      d.chat.assistant === only.assistant &&
      ids?.appliance === only.appliance &&
      ids.account === only.account
    );
  });
}
