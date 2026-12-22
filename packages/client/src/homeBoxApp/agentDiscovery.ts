/**
 * Finding the person's own Whombats that could answer for a home, and how each is right now
 * (docs/decisions/product-apps.md). Three lists say which Whombats there are, each only a hint of its own:
 * - the app's sessions with the person's Whombats (`HaWhombatSource`): the only word on whose a Whombat is and whether it
 *   answers now, read through its own private Chat;
 * - the account's list (its organization's `devices.list`, a personal account's Whombat Link list `link.boxes`, or
 *   both): which Whombats the account has and when control last saw them. Being on the account (or paying for its Link)
 *   lets nobody use a Whombat's Chat: it only names a Whombat the person may connect;
 * - the signed passkey list: the boxes the person's passkey opens, with control's word on which are homes.
 *
 * Nothing here opens a session. A Whombat the app isn't let in at is `closed`: the person connects it on purpose
 * (`homeAgentConnectScope`), and only that one. One it is let in at is never `closed`, also while away (`unreachable`)
 * or a member's (`not_owner`). A member's Whombat is never read. A Whombat only counts as `ready`
 * once its own session said the person owns it and has a private Chat with an assistant there.
 *
 * Pure apart from `checkHomeAgent`, which reads the Whombat over the session the app already holds.
 */
import type { PersonalSignInList } from '@whombat/control-contracts';
import { PeerIdString, type PersonalPasskeyList } from '@whombat/protocol/session';
import type { HaWhombatSource } from '../homeBox/v2/whombat';
import type { ApplianceSummary, LinkedBox } from '../managed/control';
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
 * - `closed`: the account or the passkey list names it, but this app isn't let in there: connect it on purpose.
 * - `unreachable`: the app is let in there, but its session with it isn't open (offline, closed, reconnecting).
 * - `not_owner`: the person is a member there (its session or the app's last word says so): it is never asked.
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
 * - `looking`: the app doesn't know the person's Whombats yet (the account's list is being read, or couldn't be read),
 *   or is still opening or reading one.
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

/**
 * The account's list of Whombats as discovery had it:
 * - `none`: this place has no account list (nobody signed in, or the app has none to give);
 * - `reading`: it is being read;
 * - `read`: it answered, with or without a Whombat;
 * - `failed`: it couldn't be read. Discovery then never says the person has no Whombat, nor that one left the account.
 */
export type HomeAgentDirectoryState = 'none' | 'reading' | 'read' | 'failed';

export interface HomeAgentDiscovery {
  state: HomeAgentDiscoveryState;
  candidates: readonly HomeAgentCandidate[];
  directory: HomeAgentDirectoryState;
  /**
   * Whether this device keeps the person's signed passkey list. Without one (`none`) only a Whombat the account's list
   * names can be connected here (`homeAgentConnectScopeFor`), which is not the same as a list that doesn't name it.
   */
  passkey: 'kept' | 'none';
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
  if (!source.owner || source.member) return { kind: 'not_owner' };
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
  /**
   * The app's Whombats with its session to each (the hub's `assistantSources`): those it may ask, and those it is let in
   * at, away or a member's, each with its PeerId where known.
   */
  sources: readonly HaWhombatSource[];
  /** Whether the app knows the person's Whombats yet; false while it is still starting. */
  known?: boolean;
  /**
   * The account's list, where the app has one: the Whombats it named (maybe none), `reading` while it is read, or
   * `failed` when it couldn't be read. Absent or null: no account list here.
   */
  directory?: readonly ApplianceSummary[] | 'reading' | 'failed' | null;
  /** The signed passkey list this device keeps. */
  passkey?: PersonalSignInList | null;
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
  // The app's word that the person is a member there stands whatever its session does now.
  if (source.member) return 'not_owner';
  if (source.connecting) return 'connecting';
  const open = source.session?.state().status === 'open';
  if (!open) return 'unreachable';
  if (!source.owner) return 'not_owner';
  if (!check || check.session !== source.session) return 'checking';
  return check.check.kind;
}

/** Which of two of the app's entries for the same Whombat (one PeerId) tells most: the first wins a tie. */
const SOURCE_RANK: Record<HomeAgentAvailability, number> = {
  ready: 0,
  checking: 1,
  connecting: 2,
  unsupported: 3,
  not_owner: 4,
  unreachable: 5,
  closed: 6,
};

/**
 * Puts together what the app knows into one list, the app's own sessions first. Opens nothing, reads nothing. A
 * Whombat the app is let in at stays the app's own (`unreachable` while away, `not_owner` for a member's), never also
 * `closed` because the account's or the passkey's list names it by another device id or by its PeerId.
 */
export function homeAgentDiscovery(seen: HomeAgentSeen): HomeAgentDiscovery {
  const homes = new Set([...(seen.homes ?? []), ...(seen.passkey?.homeBoxes ?? [])]);
  const names = new Map(
    seen.passkey?.names
      ?.filter((n) => seen.passkey?.record.appliances.includes(n.appliance))
      .map((n) => [n.appliance, n.name]),
  );
  const listed = Array.isArray(seen.directory) ? seen.directory : [];
  const directoryState: HomeAgentDirectoryState = Array.isArray(seen.directory)
    ? 'read'
    : seen.directory === 'reading' || seen.directory === 'failed'
      ? seen.directory
      : 'none';
  const directory = listed.filter((a) => a.state === 'claimed' && !homes.has(a.contentPeerId));
  const byDevice = new Map(directory.map((a) => [a.device, a]));
  const candidates: HomeAgentCandidate[] = [];
  const peers = new Set<string>();
  const devices = new Set<string>();
  // The app's own entry for each PeerId, where it has one: a second entry for the same Whombat replaces it only when it
  // tells more.
  const byPeer = new Map<string, number>();
  for (const source of seen.sources) {
    if (devices.has(source.device)) continue;
    devices.add(source.device);
    const listed = byDevice.get(source.device);
    const open = sessionIds(source.session);
    // The open session's own word first, then the PeerId the app pinned, then the account's list.
    const appliance = open?.appliance ?? source.peer ?? listed?.contentPeerId ?? null;
    const named = [appliance, source.peer, listed?.contentPeerId].filter((p): p is string => !!p);
    if (named.some((p) => homes.has(p))) continue;
    for (const p of named) peers.add(p);
    const check = seen.checks?.get(source.device);
    const availability = sourceAvailability(source, check);
    const ready = availability === 'ready' && check?.check.kind === 'ready' ? check.check : null;
    const candidate: HomeAgentCandidate = {
      id: source.device,
      device: source.device,
      appliance,
      name: source.name,
      assistantName: ready?.pin.assistantName ?? null,
      availability,
      lastSeenAt: listed?.lastSeenAt ?? null,
      destination: ready?.destination ?? null,
      pin: ready?.pin ?? null,
    };
    const twin = appliance ? byPeer.get(appliance) : undefined;
    const had = twin === undefined ? undefined : candidates[twin];
    if (twin === undefined || !had) {
      if (appliance) byPeer.set(appliance, candidates.length);
      candidates.push(candidate);
    } else if (SOURCE_RANK[availability] < SOURCE_RANK[had.availability]) candidates[twin] = candidate;
  }
  for (const a of directory) {
    if (devices.has(a.device) || peers.has(a.contentPeerId)) continue;
    devices.add(a.device);
    peers.add(a.contentPeerId);
    candidates.push({
      id: a.device,
      device: a.device,
      appliance: a.contentPeerId,
      name: a.name ?? names.get(a.contentPeerId) ?? nameOf(a.contentPeerId),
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
      name: names.get(peer) ?? nameOf(peer),
      assistantName: null,
      availability: 'closed',
      lastSeenAt: null,
      destination: null,
      pin: null,
    });
  }
  return {
    state: discoveryState(candidates, seen.known !== false, directoryState),
    candidates,
    directory: directoryState,
    passkey: seen.passkey ? 'kept' : 'none',
  };
}

function discoveryState(
  candidates: readonly HomeAgentCandidate[],
  known: boolean,
  directory: HomeAgentDirectoryState,
): HomeAgentDiscoveryState {
  const has = (a: HomeAgentAvailability) => candidates.some((c) => c.availability === a);
  if (has('ready')) return 'found';
  if (!known || has('checking') || has('connecting') || directory === 'reading') return 'looking';
  if (has('closed')) return 'connect';
  if (has('unreachable')) return 'unreachable';
  if (has('unsupported')) return 'unsupported';
  // A list that couldn't be read says nothing about the person's Whombats: never “none” (nor an offer to get one).
  return directory === 'failed' ? 'looking' : 'none';
}

/**
 * A personal account's Whombat Link list (`link.boxes`) as the account's list for discovery: the Whombats set up on it,
 * by the PeerId control registered. Left out: Home boxes, a box nobody claimed yet (its claim link is still out) and one
 * control names no valid PeerId for (nothing to pin, nor to tell a home by). A box without a name is kept (one that
 * began Link before it had a name stays unnamed in the list) and shows by its fingerprint. The Link state is billing and
 * changes nothing here: a box whose Link ended is still the person's to connect, and one whose Link runs is no more
 * usable than any other until its own session says the person owns it.
 */
export function homeAgentLinkDirectory(boxes: readonly LinkedBox[]): ApplianceSummary[] {
  const out: ApplianceSummary[] = [];
  for (const box of boxes) {
    if (box.kind === 'homebox' || box.claimUrl) continue;
    if (!box.peerId || !PeerIdString.safeParse(box.peerId).success) continue;
    out.push({
      device: box.device,
      orgId: null,
      name: box.name,
      state: 'claimed',
      contentPeerId: box.peerId,
      lastSeenAt: box.lastSeenAt,
      revocationsPending: 0,
    });
  }
  return out;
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
 * - `missing`: the account no longer lists it (never said while the account's list is being read or couldn't be read).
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
  if (!candidate) {
    const unsure =
      discovery.state === 'looking' || discovery.directory === 'reading' || discovery.directory === 'failed';
    return { kind: unsure ? 'waiting' : 'missing', pin, rights };
  }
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
 * The scope of the touch that connects the Whombat the person tapped, from what this device knows now. Opens nothing.
 * - With a signed passkey list kept here, that list alone decides (`homeAgentConnectScope`): the account's list never
 *   overrules a kept list that doesn't name it.
 * - Without one (a browser that signed in to the account by email), a Whombat the account's list, as read, names as
 *   claimed under this very device id and PeerId. The touch's own signed list, checked against the passkey, must still
 *   name it: the sign-in opens nothing else, and `homeAgentConnectOutcome` uses nothing it doesn't name.
 * Never a home this device or control knows, nor while the account's list is being read or couldn't be read. Either
 * way the Whombat is picked only once its own session says the person owns it and has a private Chat there.
 */
export function homeAgentConnectScopeFor(
  candidate: Pick<HomeAgentCandidate, 'device' | 'appliance' | 'availability'>,
  known: {
    passkey?: PersonalPasskeyList | null;
    directory?: HomeAgentSeen['directory'];
    homes?: readonly string[];
  },
): PersonalSignInScope | null {
  const homes = known.homes ?? [];
  if (known.passkey) return homeAgentConnectScope(candidate, known.passkey, homes);
  const { device, appliance: peer } = candidate;
  if (!device || !peer || candidate.availability !== 'closed' || homes.includes(peer)) return null;
  if (!PeerIdString.safeParse(peer).success || !Array.isArray(known.directory)) return null;
  // Every entry naming the device or the PeerId agrees on both, claimed: a list at odds with itself opens nothing.
  const named = known.directory.filter((a) => a.device === device || a.contentPeerId === peer);
  const agrees = (a: ApplianceSummary) =>
    a.device === device && a.contentPeerId === peer && a.state === 'claimed';
  if (named.length === 0 || !named.every(agrees)) return null;
  return { app: 'home', integration: [peer], only: [peer] };
}

/**
 * What connecting the picked Whombat did:
 * - `connected`: this device is let in there now: discovery reads it next, and the person picks it once it is ready.
 * - `offline`, `refused`, `failed`: it didn't open (the reason is the sign-in's).
 * - `not_listed`: the touch's list doesn't name it.
 * - `unexpected`: something else opened too, or it answered as a home, or the touch's list or this device (`homes`)
 *   names it as one: nothing of this touch is used.
 */
export type HomeAgentConnectOutcome =
  | { kind: 'connected'; appliance: string; host: string | null }
  | { kind: 'offline' | 'refused' | 'failed' | 'not_listed' | 'unexpected' };

export function homeAgentConnectOutcome(
  result: PersonalSignIn,
  appliance: string,
  homes: readonly string[] = [],
): HomeAgentConnectOutcome {
  if (!result.list.record.appliances.includes(appliance)) return { kind: 'not_listed' };
  if ((result.list.homeBoxes ?? []).includes(appliance) || homes.includes(appliance))
    return { kind: 'unexpected' };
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
