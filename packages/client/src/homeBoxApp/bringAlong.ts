/**
 * What a person's own Whombat is already connected to comes along to Whombat Home (Home API 2.62): which Whombats can be
 * asked, what of theirs Home already has, what the Home box remembers of it, and what a screen reads of the run. The run
 * itself is `bringAlongRun.ts`, and `bringAlongReact.ts` is what the web and the phone draw from. The two boxes never talk to
 * each other: this app asks each side in that side's own session.
 *
 * What this app sees: each connection's name, model, address and certificate fingerprint, whose login it is, and which
 * came. Never a login, and nothing here takes one.
 */
import {
  ASSISTANT_BRING_MAX,
  type AssistantBring,
  type AssistantChoiceOutput,
  type AssistantChoiceSet,
  BRING_DIRECTORY_IDS,
  type BringCandidate,
  type BringFamily,
  type BringLogin,
  CONNECTION_FIXED_PORTS,
  type ConnectionFamily,
  type ConnectionIdentity,
  type ConnectionRow,
  type ConnectorConnection,
  sameAssistantChoice,
} from '@whombat/home-api/v2';
import {
  type HaWhombatSource,
  HomeBoxV2Error,
  type WhombatHomeApi,
  whombatHomeApi,
  whombatSpeaksBring,
} from '../homeBox/v2/whombat';
import { clientTree } from '../i18n/catalog';
import { HOME_BRING_ALONG_WORDS } from '../i18n/messages/homeBringAlong';
import { type HomeAppApi, homeAppError } from './api';
import { fillWords } from './words';

/* Who can be asked ------------------------------------------------------------------------------------------------- */

/** One of the person's own Whombats, open now and new enough, with the ids its own session said. */
export interface BringWhombat {
  device: string;
  name: string;
  /** Its PeerId and the person's account there: what a choice of assistant names it by. */
  appliance: string;
  account: string;
  /** This app's own key in its session with that Whombat, which the passkey's challenge names. */
  endpoint: string;
  api: Pick<WhombatHomeApi, 'call'>;
}

/**
 * The Whombats `bring.*` may be asked: the person's own, with an open session that speaks it. `endpoint` is this app's key
 * (its PeerId) in its sessions with Whombats; without it nothing can be confirmed, so none is asked.
 */
export function bringWhombats(
  sources: readonly HaWhombatSource[],
  endpoint: string | null | undefined,
  lang?: () => string | null | undefined,
): BringWhombat[] {
  if (!endpoint) return [];
  return sources.flatMap((w) => {
    const state = w.session?.state();
    if (!w.session || !w.owner || w.member || state?.status !== 'open') return [];
    const { channel, account, appliance, protocol } = state.info;
    if (channel !== 'app' || !account || !whombatSpeaksBring(protocol)) return [];
    const api = whombatHomeApi(w.session, lang);
    return [{ device: w.device, name: w.name, appliance: appliance.id, account: account.id, endpoint, api }];
  });
}

/* What Home has ---------------------------------------------------------------------------------------------------- */

/** More pages than this means the box changed under us. */
export const BRING_PAGES = 8;
/** `discovery.addManual` keeps one GX and one charger, so a second one would take the first one's place. */
export type BringSingleFamily = Extract<BringFamily, 'victron' | 'charger'>;
export const isBringSingle = (family: BringFamily): family is BringSingleFamily =>
  family === 'victron' || family === 'charger';

export interface BringHome {
  /** What the owner connected here (`connections.setup`). */
  connections: readonly ConnectionRow[];
  /** The families this box connects that way, and whether one more fits. */
  room: ReadonlyMap<ConnectionFamily, boolean>;
  /** ESPHome devices that are connected with nothing of them chosen yet: Home's ids. The same list says so. */
  bare?: ReadonlySet<string>;
  /** The Victron GX and the car charger, as the directory lists them. */
  single: readonly Pick<ConnectorConnection, 'id' | 'family' | 'address' | 'deviceIds'>[];
}

export type BringAsks = Pick<HomeAppApi, 'call'>;
export async function readBringConnections(
  app: BringAsks,
): Promise<Pick<BringHome, 'connections' | 'room'> & { revision: number }> {
  const connections: ConnectionRow[] = [];
  let revision: number | null = null;
  const room = new Map<ConnectionFamily, boolean>();
  let after: string | undefined;
  for (let i = 0; i < BRING_PAGES; i++) {
    const out = await app.call('connections.setup', { action: 'summary', ...(after && { after }) });
    if (out.status !== 'summary') throw new HomeBoxV2Error({ code: 'invalid_input', paths: ['status'] });
    connections.push(...out.summary.connections);
    // The first page's: a change while the others are read makes it stale, and a save at it is refused.
    revision ??= out.summary.revision;
    for (const l of out.summary.limits) room.set(l.family, l.used < l.max);
    after = out.summary.next ?? undefined;
    if (!after) break;
  }
  return { connections, room, revision: revision ?? 0 };
}
async function readDirectory(app: BringAsks): Promise<ConnectorConnection[]> {
  const rows: ConnectorConnection[] = [];
  let page: string | undefined;
  for (let i = 0; i < BRING_PAGES; i++) {
    const out = await app.call('connectors.directory', page ? { after: page } : {});
    rows.push(...out.connections);
    page = out.next ?? undefined;
    if (!page) break;
  }
  return rows;
}
const singlesOf = (rows: readonly ConnectorConnection[]): BringHome['single'] =>
  rows.filter((c) => c.family === BRING_DIRECTORY_IDS.victron || c.family === BRING_DIRECTORY_IDS.charger);
export const readBringSingles = async (app: BringAsks) => singlesOf(await readDirectory(app));
/** Everything Home has that a Whombat may have too. Reads only. */
export async function readBringHome(app: BringAsks): Promise<BringHome> {
  const [{ connections, room }, rows] = await Promise.all([readBringConnections(app), readDirectory(app)]);
  const bare = rows.filter((c) => c.family === BRING_DIRECTORY_IDS.esphome && c.devices === 0);
  return { connections, room, single: singlesOf(rows), bare: new Set(bare.map((c) => c.id)) };
}

/* What comes along ------------------------------------------------------------------------------------------------- */

/** What the person has to do first. The words are `homeBringAlong`'s `step`. */
export type BringStep =
  /* Seen before anything is asked. */
  | 'no_login'
  | 'sign_in'
  | 'too_old'
  | 'not_reached'
  | 'no_address'
  | 'broker'
  | 'other_here'
  /** Home has something of another kind at that address. */
  | 'taken'
  | 'not_offered'
  | 'full'
  /* Met on the way. */
  /** The person has no passkey on the Whombat that works where they are, and no login leaves it without one. */
  | 'passkey'
  /** Every passkey of theirs that works here is one the Whombat has known for less than a day. */
  | 'passkey_new'
  | 'identity'
  | 'understood'
  | 'room'
  | 'choose'
  | 'modbus'
  | 'devices'
  | 'devices_full';
/** Why it didn't come. Nothing was saved. The words are `homeBringAlong`'s `failed`. */
export type BringFailure =
  | 'unreachable'
  | 'wrong_device'
  | 'certificate'
  | 'moved'
  | 'gone'
  | 'refused'
  | 'login_refused'
  | 'nothing'
  | 'lock'
  | 'busy'
  | 'restoring'
  | 'yes_ended'
  | 'passkey'
  | 'home_away'
  | 'whombat_away'
  | 'failed';

/** One thing that can come: a connection of the Whombat, or for ESPHome one of its devices. */
export interface BringItem {
  key: string;
  connection: string;
  device: string | null;
  family: BringFamily;
  name: string;
  /** What the Whombat calls the connection it is of: the same as `name`, except for ESPHome's devices. */
  of: string;
  /** What it says it is: “UNVR Pro”. */
  about: string | null;
  address: string | null;
  certificate: string | null;
  login: BringLogin;
  /** `here`: Home has it. `comes`: it can come now. `step`: the person has to do something first (`step`). */
  is: 'here' | 'comes' | 'step';
  step: BringStep | null;
  /** It came, was left behind or was removed before, so it never comes or is offered by itself again. */
  handled: boolean;
  /** Home's own connection for it, while it is here. */
  home: string | null;
  /** Home's connection for it doesn't get in any more, and the Whombat has a login that may work. */
  renews: boolean;
}

const CANDIDATE_STEPS = {
  unreachable: 'not_reached',
  sign_in: 'sign_in',
  no_login: 'no_login',
  too_old: 'too_old',
} as const;

/** Each of the Whombat's connections against what Home has: here already, comes along, or one step first. */
export function matchBring(
  candidates: readonly BringCandidate[],
  home: BringHome,
  handled: readonly string[] = [],
): BringItem[] {
  const known = new Set(handled);
  return candidates.flatMap((c) => {
    const { family } = c;
    const one = (at: { device: string | null; name: string; address: string | null }): BringItem => {
      const item: BringItem = {
        key: at.device ? `${c.connection}/${at.device}` : c.connection,
        connection: c.connection,
        family,
        of: c.name,
        about: c.about,
        certificate: c.certificate,
        login: c.login,
        ...at,
        is: 'comes',
        step: null,
        handled: known.has(c.connection),
        home: null,
        renews: false,
      };
      const step = (why: BringStep): BringItem => ({ ...item, is: 'step', step: why });
      if (isBringSingle(family)) {
        const rows = home.single.filter((r) => r.family === BRING_DIRECTORY_IDS[family]);
        const same = rows.find((r) => r.address === at.address);
        if (same) return { ...item, is: 'here', home: same.id };
        if (rows.some((r) => r.address)) return step('other_here');
      } else {
        const row = home.connections.find(
          (r) => r.family === family && r.address !== null && r.address === at.address,
        );
        // Its connection was saved, and then something came between before its devices came in.
        if (row && home.bare?.has(row.connection) && row.state !== 'auth')
          return { ...step('devices'), home: row.connection };
        if (row)
          return {
            ...item,
            is: 'here',
            home: row.connection,
            renews: row.state === 'auth' && c.state === 'ready',
          };
        const port = CONNECTION_FIXED_PORTS[family];
        if (at.address !== null && home.connections.some((r) => r.address === at.address && r.port === port))
          return step('taken');
        if (at.address === null) return step(c.state === 'ready' ? 'no_address' : CANDIDATE_STEPS[c.state]);
        if (!home.room.has(family)) return step('not_offered');
        if (!home.room.get(family)) return step('full');
      }
      if (c.state !== 'ready') return step(CANDIDATE_STEPS[c.state]);
      // Frigate's events come over a broker. Without one there would be cameras that never report anything.
      if (family === 'frigate' && !home.connections.some((r) => r.family === 'mqtt')) return step('broker');
      return item;
    };
    // Without a login or an answer ESPHome names no devices. Then it is there itself, with what to do.
    if (family === 'esphome' && (c.devices.length || c.state === 'ready'))
      return c.devices.map((d) => one({ device: d.device, name: d.name, address: d.address }));
    return [one({ device: null, name: c.name, address: c.address })];
  });
}

/** Where the one step left is done. */
export type BringWay =
  /** That connector's own page in Home, with the address filled in. `family` is its id in the directory. */
  | { to: 'connector'; family: string; address: string | null }
  /** Home's own connection: who answers there, or which of its devices to use. */
  | { to: 'connection'; connection: string }
  /** The connection's page on the person's Whombat. */
  | { to: 'whombat'; device: string; connection: string }
  /** The Whombat's own page (`path`) where the person adds a passkey. */
  | { to: 'passkey'; device: string; path: string };

/** The web app's page on a Whombat where the person's passkeys are (`BringPasskeys.page`). A phone has none. */
export const BRING_PASSKEY_PAGE = '/settings?tab=security#passkeys';

export function bringWay(
  row: Pick<BringRow, 'item' | 'step' | 'home'> & { whombat: Pick<BringWhombat, 'device'> },
  passkeyPage?: string,
): BringWay | null {
  const { item, step } = row;
  const connector = {
    to: 'connector',
    family: BRING_DIRECTORY_IDS[item.family],
    address: item.address,
  } as const;
  switch (step) {
    case null:
    case 'not_offered':
      return null;
    case 'sign_in':
    case 'not_reached':
    case 'no_address':
      return { to: 'whombat', device: row.whombat.device, connection: item.connection };
    case 'passkey':
      return passkeyPage ? { to: 'passkey', device: row.whombat.device, path: passkeyPage } : null;
    case 'broker':
      return { to: 'connector', family: 'mqtt', address: null };
    case 'identity':
    case 'devices':
    case 'devices_full':
      return row.home ? { to: 'connection', connection: row.home } : connector;
    default:
      return item.renews && row.home ? { to: 'connection', connection: row.home } : connector;
  }
}

/** What can go again with a new yes, once the person has a passkey too. Another try changes nothing about the others. */
const FINAL: ReadonlySet<BringFailure> = new Set(['certificate', 'moved', 'gone', 'wrong_device', 'refused']);
export const bringMayAgain = (row: Pick<BringRow, 'is' | 'failed' | 'step'>) =>
  row.is === 'step' ? row.step === 'passkey' : row.failed !== null && !FINAL.has(row.failed);

/** What is ticked before the person looks: everything that can come and wasn't handled before. */
export const bringByDefault = (items: readonly BringItem[]) =>
  items.filter((i) => i.is === 'comes' && !i.handled);

/** What a new visit offers with a yes. One that waits for the Whombat stays quiet until it can come. */
export const bringOffers = (items: readonly BringItem[]) =>
  items.filter((i) => !i.handled && i.login !== 'none' && (i.is === 'comes' || i.step === 'no_login'));

/* What the Home box remembers -------------------------------------------------------------------------------------- */

type Chosen = Extract<AssistantChoiceSet, { kind: 'chosen' }>;
export interface BringMemory {
  /** The Whombat chosen for this home; null: none, or the choice isn't known. */
  chosen: { device: string; appliance: string; account: string } | null;
  bring: AssistantBring | null;
}
export type BringPin = Pick<BringWhombat, 'appliance' | 'account'>;

export function bringMemoryOf({ choice }: Pick<AssistantChoiceOutput, 'choice'>): BringMemory {
  if (choice.kind !== 'chosen') return { chosen: null, bring: null };
  const { device, appliance, account } = choice.pin;
  return { chosen: { device, appliance, account }, bring: choice.bring ?? null };
}
export const isBringChosen = (memory: BringMemory, w: BringPin) =>
  memory.chosen?.appliance === w.appliance && memory.chosen.account === w.account;

/** Whether the box can remember all of these. */
export const bringHandledFit = (had: readonly string[], more: readonly string[]) =>
  new Set([...had, ...more]).size <= ASSISTANT_BRING_MAX;

/**
 * `had` with more handled. When that is more than the box keeps, only as many go as have to, for one that is forgotten comes
 * back by itself: first those the Whombat no longer has, then the oldest. `there`: everything it has now, as it said itself;
 * null when it couldn't be asked.
 */
export function withHandled(
  had: readonly string[],
  more: readonly string[],
  there: readonly string[] | null,
): string[] {
  const all = [...had.filter((c) => !more.includes(c)), ...new Set(more)];
  let over = all.length - ASSISTANT_BRING_MAX;
  if (over <= 0) return all;
  const has = new Set([...(there ?? all), ...more]);
  const kept = all.filter((c) => has.has(c) || over-- <= 0);
  return kept.slice(-ASSISTANT_BRING_MAX);
}

const CHOICE_TRIES = 5;
/**
 * Changes what the box remembers for this Whombat, over whatever it holds now: a change made elsewhere meanwhile is kept
 * and this one is put on top. `other`: this Whombat isn't the one chosen, so there is nothing to remember it with.
 */
export async function keepBring(
  app: BringAsks,
  who: BringPin,
  change: (now: AssistantBring) => AssistantBring | Promise<AssistantBring>,
): Promise<'kept' | 'same' | 'other'> {
  let held = await app.call('assistant.choice', { action: 'read' });
  for (let i = 0; i < CHOICE_TRIES; i++) {
    const { choice, revision } = held;
    if (choice.kind !== 'chosen' || !isBringChosen(bringMemoryOf(held), who)) return 'other';
    const now = choice.bring ?? { on: false, handled: [] };
    const next = await change(now);
    const { pin, rights } = choice;
    const send: Chosen = { kind: 'chosen', pin, rights, bring: next };
    if (choice.bring && sameAssistantChoice(send, choice)) return i > 0 ? 'kept' : 'same';
    try {
      held = await app.call('assistant.choice', { action: 'set', revision, choice: send });
      if (held.status === 'choice') return 'kept';
    } catch (error) {
      // No answer: the box may have written it. Read what it holds, and only write what isn't there.
      if (!isBringLost(error) || i === CHOICE_TRIES - 1) throw error;
      held = await app.call('assistant.choice', { action: 'read' });
    }
  }
  throw new BringLost('home');
}

/* Answers that didn't come ------------------------------------------------------------------------------------------ */

/** A call without a usable answer: it may have been done. Which side it was asked of, and nothing of what was in it. */
export class BringLost extends Error {
  constructor(readonly side: 'home' | 'whombat') {
    super(`No answer from ${side}`);
  }
}
/** The box said no to the call itself, so it did nothing. */
const REFUSED_CALLS: ReadonlySet<string> = new Set([
  'not_allowed',
  'unknown_call',
  'invalid_input',
  'unsupported_version',
  'removed',
  'not_found',
  'not_linked',
]);
export function isBringLost(error: unknown): boolean {
  if (error instanceof BringLost) return true;
  const code = homeAppError(error)?.code;
  return !code || !REFUSED_CALLS.has(code);
}

/* What a screen sees of the run ---------------------------------------------------------------------------------------------------------- */

export type BringAt = 'reach' | 'login' | 'check' | 'save' | 'devices';
export type BringRowIs = 'waiting' | 'working' | 'came' | 'here' | 'step' | 'failed' | 'undoing' | 'undone';

export interface BringUndoState {
  /** Until when Home takes it back. */
  until: string;
  problem: 'in_use' | 'expired' | 'failed' | null;
  /** What in the home rests on it by now, by name. */
  uses: readonly string[];
}

export interface BringRow {
  item: BringItem;
  whombat: Pick<BringWhombat, 'device' | 'name'>;
  /** `itself`: it came without being asked, so a notice says so. */
  by: 'person' | 'itself';
  is: BringRowIs;
  at: BringAt | null;
  step: BringStep | null;
  failed: BringFailure | null;
  /** Who answered at the address, once Home reached it. */
  answered: ConnectionIdentity | null;
  /** Home's connection for it, once it is saved. */
  home: string | null;
  /** The cameras or devices that came with it, and those the person still has to choose about. */
  things: number | null;
  left: number;
  undo: BringUndoState | null;
}

/**
 * - `idle`: nothing is going on. - `asking`: the Whombat begins. - `touch`: the passkey's prompt is open (`prompt`), or was
 *   dismissed and `touch` opens it again. - `running`: connections are coming. - `done`: every one had its turn.
 */
export type BringPhase = 'idle' | 'asking' | 'touch' | 'running' | 'done';
/** What stopped the whole of it before anything came. The words are `homeBringAlong`'s `problem`. */
export type BringRunProblem =
  /** The Whombat didn't answer, or can't do this. */
  | 'whombat_away'
  | 'home_away'
  /** The Whombat asked for a touch for something else than the person said yes to: nothing was signed. */
  | 'challenge'
  /** The person has a passkey there and this device can't use one. */
  | 'passkey_here'
  | 'passkey'
  /** What had to happen first (choosing the Whombat) didn't. */
  | 'first';

export interface BringRunState {
  phase: BringPhase;
  prompt: boolean;
  problem: BringRunProblem | null;
  rows: readonly BringRow[];
  /** New since the last visit and with a login, so they wait for a yes. Null: nothing to offer. */
  offer: { whombat: Pick<BringWhombat, 'device' | 'name'>; items: readonly BringItem[] } | null;
}

/* What a person reads ----------------------------------------------------------------------------------------------- */

export const bringAlongWords = (locale?: string | null) => clientTree(locale, HOME_BRING_ALONG_WORDS);
export type BringAlongWords = ReturnType<typeof bringAlongWords>;

/** ESPHome's devices are one line in a list, as they are one connection on the Whombat. */
export interface BringGroup<T> {
  connection: string;
  family: BringFamily;
  /** Its family in Home's directory, for the logo and its page. */
  directory: string;
  /** “UniFi Protect”, “ESPHome, 7 devices”. */
  title: string;
  all: readonly T[];
}
export function bringGroups<T>(
  all: readonly T[],
  itemOf: (one: T) => BringItem,
  w: BringAlongWords,
): BringGroup<T>[] {
  const by = new Map<string, T[]>();
  for (const one of all) {
    const { connection } = itemOf(one);
    by.set(connection, [...(by.get(connection) ?? []), one]);
  }
  return [...by].map(([connection, some]) => {
    const { family, of } = itemOf(some[0] as T);
    return {
      connection,
      family,
      directory: BRING_DIRECTORY_IDS[family],
      title: family === 'esphome' && itemOf(some[0] as T).device ? w.devices(some.length, { name: of }) : of,
      all: some,
    };
  });
}

/** What a list says of one before the yes: how its login comes, or what is needed first. */
export function bringItemLine(item: BringItem, w: BringAlongWords): string {
  if (item.is === 'here') return item.renews ? w.renew.line : w.is.here;
  return item.step ? w.step[item.step] : w.login[item.login];
}

export interface BringRowView {
  key: string;
  name: string;
  /** “Connected”, “One step left”. */
  is: string;
  tone: 'busy' | 'good' | 'step' | 'bad' | 'plain';
  line: string | null;
  /** Taking it back: there while the box still does, with why it couldn't. */
  undo: { can: boolean; problem: string | null } | null;
  /** Another yes may bring it. */
  again: boolean;
  way: (BringWay & { text: string }) | null;
}
const TONES: Record<BringRowIs, BringRowView['tone']> = {
  waiting: 'busy',
  working: 'busy',
  undoing: 'busy',
  came: 'good',
  here: 'good',
  step: 'step',
  failed: 'bad',
  undone: 'plain',
};
export function bringRowView(
  row: BringRow,
  w: BringAlongWords,
  { now = Date.now(), passkeyPage }: { now?: number; passkeyPage?: string | undefined } = {},
): BringRowView {
  const { item, undo } = row;
  const way = bringWay(row, passkeyPage);
  const came = () => {
    if (item.renews) return w.came.login;
    const parts = [
      row.things === null || isBringSingle(item.family)
        ? null
        : (item.family === 'esphome' ? w.came.parts : w.came.cameras)(row.things),
      row.left > 0 ? w.came.left(row.left) : null,
    ].filter((p) => p !== null);
    return parts.length ? parts.join(' ') : null;
  };
  const line =
    row.is === 'came'
      ? came()
      : row.is === 'step' && row.step
        ? w.step[row.step]
        : row.is === 'failed' && row.failed
          ? w.failed[row.failed]
          : null;
  const problem = !undo?.problem
    ? null
    : undo.problem !== 'in_use'
      ? w.undo[undo.problem]
      : undo.uses.length
        ? fillWords(w.undo.in_use, { names: undo.uses.join(', ') })
        : w.undo.inUse;
  return {
    key: item.key,
    name: item.name,
    is: row.is === 'working' ? w.at[row.at ?? 'reach'] : w.is[row.is],
    tone: TONES[row.is],
    line,
    undo: undo && {
      can: row.is !== 'undoing' && row.is !== 'working' && Date.parse(undo.until) > now,
      problem,
    },
    again: bringMayAgain(row),
    way: way && { ...way, text: w.go[way.to] },
  };
}

/** The line above the results: how many came, and how many still need the person. */
export function bringDoneText(rows: readonly BringRow[], w: BringAlongWords): string {
  const of = (is: readonly BringRowIs[]) =>
    new Set(rows.filter((r) => is.includes(r.is)).map((r) => r.item.connection)).size;
  const came = of(['came']);
  const open = of(['step', 'failed']);
  return [came ? w.done.came(came) : w.done.none, open ? w.done.open(open) : null].filter(Boolean).join(' ');
}

/** “UniFi Protect, ESPHome”: each connection once. */
export const bringNames = (items: readonly BringItem[], locale?: string | null) => {
  const names = [...new Set(items.map((i) => i.of))];
  try {
    return new Intl.ListFormat(locale ?? 'en', { type: 'conjunction' }).format(names);
  } catch {
    return names.join(', ');
  }
};
