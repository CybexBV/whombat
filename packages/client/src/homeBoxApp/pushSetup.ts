/**
 * Local MQTT and encrypted ESPHome devices in the apps (Home API 2.25, `push.setup`, `docs/contracts/home-move-in.md`):
 * the summary with each family's budget, the broker connections and keys the box's operator provided (by the
 * operator's names for them), the nodes, what Home found and what the owner added, the capacity a change would leave,
 * the owner's changes and their previews, and what to do when something stopped. Pure and shared by the web and the
 * phone; `channelSetupReact.ts` reads, and who may open it is `deviceChannels.ts`'.
 *
 * Nothing here names an address, a topic, a login or a key: the contract carries none, and the screens show only the
 * Home box's references by the names it gives. An addition is read-only or at Ask me, never allowed; a change that
 * doesn't fit has no token, so it can't be confirmed and nothing already set up stops.
 */
import {
  type NodeCapacity,
  PUSH_CHANGE_MAX,
  type PushCandidate,
  type PushCandidateRef,
  type PushCapacity,
  type PushChange,
  type PushConnection,
  type PushEndpointRef,
  type PushEndpointRow,
  type PushFamily,
  type PushKey,
  type PushKeyRef,
  type PushNode,
  type PushNodeRef,
  type PushPreview,
  type PushRefusal,
  type PushSetupInput,
  PushSetupInput as PushSetupInputSchema,
  type PushSummary,
  pushCapacityAfter,
} from '@whombat/home-api/v2';
import { formatHomeCount } from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_PUSH_WORDS } from '../i18n/messages/homePushSetup';
import {
  homeChannelFreshText,
  homeChannelRefusalText,
  homeChannelsWords,
  homeSetupCheckedText,
  homeSetupExpiresText,
} from './deviceChannels';
import { homeMoveInWhen } from './homeMove';
import { fillWords } from './words';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type {
  PushCandidate,
  PushCandidateRef,
  PushChange,
  PushConnection,
  PushEndpointRef,
  PushEndpointRow,
  PushFamily,
  PushKey,
  PushKeyRef,
  PushNode,
  PushNodeRef,
  PushPreview,
  PushRefusal,
  PushSummary,
} from '@whombat/home-api/v2';
export { PUSH_CHANGE_MAX };

/** Local push setup's words, in the page's language. */
export function homePushWords(locale?: string | null) {
  return clientTree(locale, HOME_PUSH_WORDS);
}
export type HomePushWords = ReturnType<typeof homePushWords>;

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homePushWords(o.locale);
const count = (n: number, o: HomeViewOptions) => formatHomeCount(n, o.locale);

/** The names a page has read, so a row says which broker or node it came through. */
export interface HomePushNames {
  connections?: ReadonlyMap<string, string>;
  nodes?: ReadonlyMap<string, string>;
  keys?: ReadonlyMap<string, string>;
}

/* The summary ---------------------------------------------------------------------------------------------------- */

export interface HomePushCapacityLine {
  family: PushFamily;
  label: string;
  /** `1 of 48 endpoints`, and for ESPHome its nodes. */
  line: string;
  nodes: string | null;
  /** 0 to 100, for a bar; the numbers are written beside it. */
  share: number;
  full: boolean;
}

/** Each family's endpoints against the budget the Home box says, and ESPHome's nodes. */
export function homePushCapacityView(
  capacity: PushCapacity,
  o: HomeViewOptions = {},
): HomePushCapacityLine[] {
  const w = words(o).summary;
  const share = (used: number, max: number) => (max > 0 ? Math.min(100, (used / max) * 100) : 100);
  const { mqtt, esphome } = capacity;
  return [
    {
      family: 'mqtt',
      label: w.families.mqtt,
      line: fill(w.endpoints, { used: count(mqtt.endpoints, o), max: count(mqtt.max, o) }),
      nodes: null,
      share: share(mqtt.endpoints, mqtt.max),
      full: mqtt.endpoints >= mqtt.max,
    },
    {
      family: 'esphome',
      label: w.families.esphome,
      line: fill(w.endpoints, { used: count(esphome.endpoints, o), max: count(esphome.max, o) }),
      nodes: fill(w.nodes, { used: count(esphome.nodes, o), max: count(esphome.nodesMax, o) }),
      share: share(esphome.endpoints, esphome.max),
      full: esphome.endpoints >= esphome.max || esphome.nodes >= esphome.nodesMax,
    },
  ];
}

export interface HomePushSummaryView {
  title: string;
  lead: string;
  revision: number;
  checked: string;
  capacity: HomePushCapacityLine[];
  stats: {
    stat: 'live' | 'waiting' | 'stopped';
    label: string;
    count: number;
    countText: string;
    warn: boolean;
  }[];
  /** What was found, by status, those that aren't 0. */
  found: string[];
  keys: string | null;
  noReplay: string;
  /** For the parts' counts. */
  ready: number;
  added: number;
  connections: number;
}

export function homePushSummaryView(s: PushSummary, o: HomeViewOptions = {}): HomePushSummaryView {
  const w = words(o).summary;
  const c = s.candidates;
  const e = s.endpoints;
  return {
    title: w.title,
    lead: w.lead,
    revision: s.revision,
    checked: homeSetupCheckedText(s, o),
    capacity: homePushCapacityView(s.capacity, o),
    stats: (['live', 'waiting', 'stopped'] as const).map((stat) => ({
      stat,
      label: w.stats[stat],
      count: e[stat],
      countText: count(e[stat], o),
      warn: stat === 'stopped' && e[stat] > 0,
    })),
    found: (['ready', 'unsupported', 'ambiguous', 'native_route', 'unavailable', 'changed'] as const)
      .filter((k) => c[k] > 0)
      .map((k) => w.found[k](c[k], { count: count(c[k], o) })),
    keys: s.keys > 0 ? w.keys(s.keys, { count: count(s.keys, o) }) : null,
    noReplay: w.noReplay,
    ready: c.ready,
    added: e.live + e.waiting + e.stopped,
    connections: s.connections.length + s.nodes,
  };
}

/* What the operator provided ------------------------------------------------------------------------------------- */

export interface HomePushConnectionView {
  connection: string;
  name: string;
  state: PushConnection['state'];
  stateText: string;
  tone: 'ok' | 'warn' | 'plain';
  line: string;
  since: string | null;
  /** What to do when it isn't connected; null while it is. */
  repair: string | null;
  mayRevoke: boolean;
}

export function homePushConnectionView(c: PushConnection, o: HomeViewOptions = {}): HomePushConnectionView {
  const w = words(o).connection;
  return {
    connection: c.connection,
    name: c.name,
    state: c.state,
    stateText: w.state[c.state],
    tone: c.state === 'connected' ? 'ok' : c.state === 'connecting' ? 'plain' : 'warn',
    line: fill(w.line, {
      sessions: w.sessions(c.sessions, { count: count(c.sessions, o) }),
      found: count(c.candidates, o),
      added: count(c.endpoints, o),
    }),
    since: c.since ? fill(w.since, { when: homeMoveInWhen(c.since, o) }) : null,
    repair: c.state === 'connected' ? null : w.repair[c.state],
    mayRevoke: c.state !== 'revoked',
  };
}

export interface HomePushNodeView {
  node: PushNodeRef;
  name: string;
  state: PushNode['state'];
  stateText: string;
  tone: 'ok' | 'warn' | 'plain';
  key: string;
  entities: string;
  found: string;
  repair: string | null;
  /** The keys the owner may set: provided, free or the node's own spare, never its current one. */
  keyChoices: { key: PushKeyRef; name: string }[];
  /** Choose a key, or Change key when it has one. */
  keyLabel: string;
  /** A node whose identity changed takes no key: its endpoints are removed and the new node's added. */
  mayKey: boolean;
  mayRevokeKey: boolean;
}

/** One node: its encrypted session, its key by name, its entities against its budget, and what to do next. */
export function homePushNodeView(
  n: PushNode,
  keys: readonly PushKey[],
  o: HomeViewOptions = {},
): HomePushNodeView {
  const w = words(o).node;
  return {
    node: n.node,
    name: n.name,
    state: n.state,
    stateText: w.state[n.state],
    tone: n.state === 'connected' ? 'ok' : n.state === 'connecting' ? 'plain' : 'warn',
    key: n.key ? fill(w.key, { name: n.key.name, state: w.keyState[n.key.state] }) : w.noKey,
    entities: fill(w.entities, { used: count(n.capacity.entities, o), max: count(n.capacity.max, o) }),
    found: w.found(n.candidates, { count: count(n.candidates, o) }),
    repair: n.state === 'connected' ? null : w.repair[n.state],
    keyChoices: keys
      .filter((k) => (k.node === null || k.node === n.node) && k.key !== n.key?.key)
      .map((k) => ({ key: k.key, name: k.name })),
    keyLabel: n.key && n.key.state !== 'revoked' ? w.rotate : w.setKey,
    mayKey: n.state !== 'identity_changed',
    mayRevokeKey: n.key !== null && n.key.state !== 'revoked',
  };
}

export interface HomePushKeyView {
  key: PushKeyRef;
  name: string;
  line: string;
  free: boolean;
}

export function homePushKeyView(k: PushKey, names: HomePushNames, o: HomeViewOptions = {}): HomePushKeyView {
  const w = words(o).keys;
  return {
    key: k.key,
    name: k.name,
    line: [
      k.node ? fill(w.used, { node: names.nodes?.get(k.node) ?? '' }).trim() : w.free,
      fill(w.added, { when: homeMoveInWhen(k.added, o) }),
    ].join(' · '),
    free: k.node === null,
  };
}

/* What was found and what was added ------------------------------------------------------------------------------ */

function viaText(
  family: PushFamily,
  connection: string | null,
  node: string | null,
  names: HomePushNames,
  o: HomeViewOptions,
): string {
  const w = words(o).via;
  if (family === 'mqtt') {
    const name = connection ? names.connections?.get(connection) : undefined;
    return name ? fill(w.mqtt, { name }) : w.unknown;
  }
  const name = node ? names.nodes?.get(node) : undefined;
  return name ? fill(w.esphome, { name }) : w.unknownNode;
}

export interface HomePushCandidateView {
  candidate: PushCandidateRef;
  family: PushFamily;
  name: string;
  /** `Switch · Through Home broker`. */
  line: string;
  status: PushCandidate['status'];
  statusText: string;
  tone: 'ok' | 'warn' | 'plain';
  /** Why it can't be added now, in a sentence; null when it can, or the fields say why. */
  why: string | null;
  unsupported: string[];
  unsupportedMore: string | null;
  fresh: string;
  /** The owner may add it now. */
  addable: boolean;
  /** Its writes may go at Ask me. */
  canWrite: boolean;
  node: PushNodeRef | null;
}

export function homePushCandidateView(
  c: PushCandidate,
  names: HomePushNames = {},
  o: HomeViewOptions = {},
): HomePushCandidateView {
  const w = words(o);
  const cw = w.candidate;
  const why =
    c.status === 'ambiguous' ||
    c.status === 'native_route' ||
    c.status === 'unavailable' ||
    c.status === 'stale' ||
    c.status === 'changed'
      ? cw.why[c.status]
      : null;
  return {
    candidate: c.candidate,
    family: c.family,
    name: c.name,
    line: [
      c.unit ? `${w.types[c.type]} (${c.unit})` : w.types[c.type],
      viaText(c.family, c.connection, c.node, names, o),
    ].join(' · '),
    status: c.status,
    statusText: cw.status[c.status],
    tone:
      c.status === 'ready' || c.status === 'added'
        ? 'ok'
        : c.status === 'unavailable' || c.status === 'stale'
          ? 'plain'
          : 'warn',
    why,
    unsupported: c.unsupported.map((f) => w.unsupported[f]),
    unsupportedMore:
      c.unsupportedMore > 0
        ? cw.unsupportedMore(c.unsupportedMore, { count: count(c.unsupportedMore, o) })
        : null,
    fresh: homeChannelFreshText(c.fresh, o),
    addable: c.status === 'ready' && c.fresh.availability === 'available',
    canWrite: c.canWrite,
    node: c.node,
  };
}

/** Endpoints that stopped and wait for the owner, as the summary counts them. */
const STOPPED: ReadonlySet<PushEndpointRow['status']> = new Set([
  'offline',
  'unavailable',
  'expired',
  'changed',
  'removed',
  'denied',
  'identity_changed',
  'key_revoked',
  'no_key',
]);

export interface HomePushEndpointView {
  endpoint: PushEndpointRef;
  family: PushFamily;
  name: string;
  line: string;
  status: PushEndpointRow['status'];
  statusText: string;
  tone: 'ok' | 'warn' | 'plain';
  stopped: boolean;
  repair: string | null;
  fresh: string;
  write: string;
  /** Messages Home ignored this session, those that aren't 0. */
  ignored: string[];
  commands: string | null;
  added: string;
  device: string;
}

export function homePushEndpointView(
  e: PushEndpointRow,
  names: HomePushNames = {},
  o: HomeViewOptions = {},
): HomePushEndpointView {
  const w = words(o);
  const ew = w.endpoint;
  const stopped = STOPPED.has(e.status);
  return {
    endpoint: e.endpoint,
    family: e.family,
    name: e.name,
    line: [
      e.unit ? `${w.types[e.type]} (${e.unit})` : w.types[e.type],
      viaText(e.family, e.connection, e.node, names, o),
    ].join(' · '),
    status: e.status,
    statusText: ew.status[e.status],
    tone: e.status === 'live' ? 'ok' : stopped ? 'warn' : 'plain',
    stopped,
    repair: e.status === 'live' ? null : ew.repair[e.status],
    fresh: homeChannelFreshText(e.fresh, o),
    write: ew.write[e.write ?? 'none'],
    ignored: (['retained', 'stale', 'early', 'invalid'] as const)
      .filter((k) => e.ignored[k] > 0)
      .map((k) => ew.ignored[k](e.ignored[k], { count: count(e.ignored[k], o) })),
    commands:
      e.commands.sent + e.commands.refused > 0
        ? fill(ew.commands, { sent: count(e.commands.sent, o), refused: count(e.commands.refused, o) })
        : null,
    added: fill(ew.added, { when: homeMoveInWhen(e.added, o) }),
    device: e.device,
  };
}

/** What the found list is narrowed to. */
export interface HomePushFilter {
  family?: PushFamily;
  status?: PushCandidate['status'];
}

/** The read of one page of what was found with these filters. */
export function homePushCandidatesInput(
  filter: HomePushFilter,
): Extract<PushSetupInput, { action: 'candidates' }> {
  return PushSetupInputSchema.parse({
    action: 'candidates',
    ...(filter.family && { family: filter.family }),
    ...(filter.status && { status: filter.status }),
  }) as Extract<PushSetupInput, { action: 'candidates' }>;
}

/* The owner's changes -------------------------------------------------------------------------------------------- */

/** What the owner ticked to add: each candidate, and whether its writes may go at Ask me. */
export type HomePushAddDraft = ReadonlyMap<PushCandidateRef, { write: boolean }>;

/**
 * The capacity a draft would leave, worked out here before anything is asked, so the page says whether it fits; the
 * Home box's preview decides. Candidates the page hasn't read count by family alone.
 */
export function homePushDraftCapacity(
  capacity: PushCapacity,
  nodes: readonly NodeCapacity[],
  draft: {
    add: readonly Pick<PushCandidate, 'family' | 'node'>[];
    remove: readonly Pick<PushEndpointRow, 'family' | 'node'>[];
  },
  o: HomeViewOptions = {},
): { fits: boolean; line: string } {
  const after = pushCapacityAfter(capacity, nodes, {
    add: draft.add.map((c) => ({ family: c.family, node: c.node })),
    remove: draft.remove.map((e) => ({ family: e.family, node: e.node })),
  });
  const lines = homePushCapacityView(after.capacity, o);
  return {
    fits: after.fits,
    line: fill(words(o).draft.after, {
      line: lines.map((l) => `${l.label} ${l.line}`).join(' · '),
    }),
  };
}

/** The addition as the contract takes it, at most as many as one change holds; null when nothing or too many. */
export function homePushAddChange(
  draft: HomePushAddDraft,
  canWrite: ReadonlyMap<string, boolean>,
): PushChange | null {
  const candidates = [...draft].map(([candidate, d]) => ({
    candidate,
    write: d.write && canWrite.get(candidate) === true,
  }));
  if (candidates.length === 0 || candidates.length > PUSH_CHANGE_MAX) return null;
  return { kind: 'add', candidates };
}

/** Removing endpoints, at most as many as one change holds; null when nothing or too many. */
export function homePushRemoveChange(endpoints: ReadonlySet<PushEndpointRef>): PushChange | null {
  const list = [...endpoints];
  if (list.length === 0 || list.length > PUSH_CHANGE_MAX) return null;
  return { kind: 'remove', endpoints: list };
}

/** The owner's preview of a change, at the revision they saw, checked against the contract so nothing else rides along. */
export function homePushPreviewInput(
  revision: number,
  change: PushChange,
): Extract<PushSetupInput, { action: 'preview' }> {
  return PushSetupInputSchema.parse({ action: 'preview', revision, change }) as Extract<
    PushSetupInput,
    { action: 'preview' }
  >;
}

export interface HomePushPreviewView {
  title: string;
  lead: string;
  endpoints: { key: string; name: string; family: string; effect: string; warn: boolean }[];
  endpointsMore: string | null;
  noEndpoints: string | null;
  capacity: HomePushCapacityLine[];
  nodes: string[];
  fits: boolean;
  fitsText: string;
  rules: { rule: string; name: string; line: string }[];
  rulesMore: string | null;
  /** Only a change that fits has a token, and so a time it holds until. */
  expires: string | null;
}

/** What a change touches, the capacity after it, and whether it fits. */
export function homePushPreviewView(
  p: PushPreview,
  names: HomePushNames = {},
  o: HomeViewOptions = {},
): HomePushPreviewView {
  const w = words(o);
  const pw = w.preview;
  const change = p.change;
  const nodeName = (node: string) => names.nodes?.get(node) ?? '';
  const title =
    change.kind === 'key.set'
      ? fill(pw.title['key.set'], { key: names.keys?.get(change.key) ?? '', node: nodeName(change.node) })
      : change.kind === 'key.revoke'
        ? fill(pw.title['key.revoke'], { node: nodeName(change.node) })
        : change.kind === 'connection.revoke'
          ? fill(pw.title['connection.revoke'], { name: names.connections?.get(change.connection) ?? '' })
          : pw.title[change.kind];
  return {
    title,
    lead: pw.lead,
    endpoints: p.endpoints.map((e, i) => ({
      key: `${e.candidate ?? e.endpoint ?? ''}:${i}`,
      name: e.name,
      family: w.summary.families[e.family],
      effect:
        e.effect === 'add' ? (e.write === 'ask' ? pw.effect.addAsk : pw.effect.add) : pw.effect[e.effect],
      warn: e.effect === 'offline' || e.effect === 'remove',
    })),
    endpointsMore:
      p.endpointsMore > 0 ? pw.endpointsMore(p.endpointsMore, { count: count(p.endpointsMore, o) }) : null,
    noEndpoints: p.endpoints.length === 0 && p.endpointsMore === 0 ? pw.noEndpoints : null,
    capacity: homePushCapacityView(p.capacity, o),
    nodes: p.nodes.map((n) => {
      const used = { used: count(n.entities, o), max: count(n.max, o) };
      const name = nodeName(n.node);
      return name ? fill(pw.nodeEntities, { name, ...used }) : fill(w.node.entities, used);
    }),
    fits: p.fits,
    fitsText: p.fits ? pw.fits : pw.over,
    rules: p.rules.map((r) => ({
      rule: r.rule,
      name: r.name,
      line: (r.effect === 'held' ? pw.held : pw.refused)(r.values, { count: count(r.values, o) }),
    })),
    rulesMore: p.rulesMore > 0 ? pw.rulesMore(p.rulesMore, { count: count(p.rulesMore, o) }) : null,
    expires: p.fits && p.expires ? homeSetupExpiresText(p.expires, o) : null,
  };
}

/** What a saved change says. */
export function homePushSavedText(kind: PushChange['kind'], again: boolean, o: HomeViewOptions = {}): string {
  return again ? homeChannelsWords(o.locale).outcome.again : words(o).outcome[kind];
}

/** A refusal of push setup, in words: the shared ones as channel review says them. */
export function homePushRefusalText(why: PushRefusal, o: HomeViewOptions = {}): string {
  switch (why) {
    case 'stale':
    case 'expired':
    case 'unknown_confirm':
    case 'request_reused':
    case 'route':
    case 'unknown_ref':
    case 'nothing_to_revoke':
      return homeChannelRefusalText(why, o);
    default:
      return words(o).refused[why];
  }
}

/** A node's budget of entities, as the page read it, for working out a draft. */
export function homePushNodeCapacities(nodes: readonly PushNode[]): NodeCapacity[] {
  return nodes.map((n) => n.capacity);
}
