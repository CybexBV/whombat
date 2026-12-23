/**
 * The run that brings a person's own connections along to Whombat Home with one yes (Home API 2.62). A plain state machine
 * for the web and the phone: the screens draw `state()` and call what is on it. What can come is `bringAlong.ts`.
 *
 * - **What this app sees of a login.** Never the login. It carries a seal (`SealedLogin`) from the Whombat to the Home box
 *   in the one function that asked for it. The lock it fits is made and signed by the Home box, and the Whombat checks that
 *   signature, so an app that changed anything on the way gets a refusal. What the app does see: each connection's name, model, address
 *   and certificate fingerprint, whose login it is (`shared`, `made`, `own`), and which came.
 * - **What it never keeps.** The ticket, the passkey's touch, a lock and a seal are local to the call that needs them: not
 *   in the state below, a query cache, storage, an address or an error. An error of either box is dropped, never kept:
 *   only what it means is.
 * - **One yes.** `start` runs in the person's tap. With logins among them the Whombat begins, and the passkey's prompt opens
 *   with nothing slow in between; a dismissed one can open again in the next tap while the yes lasts. Then each
 *   connection goes its own way, and one that fails stops no other.
 * - **Never without a passkey.** The Whombat gives no login away without the touch. A person who has no passkey there gets one
 *   step left on each of those (`passkey`), and what takes no login comes all the same.
 * - **It doesn't guess.** Something the person has to choose, read or put right first ends as “one step left”.
 * - **It belongs to the app, not to a screen.** One run a Home box (`bringRunFor`): leaving the page doesn't cut it
 *   off, and the page finds it again. Closing the app does; what was saved by then is seen as already here, and what
 *   wasn't is offered again.
 */
import {
  BRING_DIRECTORY_IDS,
  BRING_TICKET_SECONDS,
  type BringCandidate,
  type BringProblem,
  CONNECTION_REACHES_A_MINUTE,
  CONNECTION_UNDO_MINUTES,
  type ConnectionChange,
  type ConnectionDraft,
  type ConnectionFamily,
  type ConnectionLock,
  type ConnectionRow,
  type ConnectionSettings,
  type ConnectionsSetupInput,
  type ConnectionsSetupOutput,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type PasskeyAssertion,
  PUSH_CHANGE_MAX,
  PUSH_PAGE_MAX,
  type PushCandidate,
  type PushChange,
  type PushEndpointRow,
  type PushNodeRef,
  type SealedLogin,
} from '@whombat/home-api/v2';
import { passkeyBringChallengeBase64url } from '@whombat/protocol/session';
import { newControlRequest } from '../homeBox/control';
import {
  canonicalAssertion,
  PasskeyCancelled,
  type PasskeyPlatform,
  type PasskeyRequestOptionsJSON,
} from '../managed/passkeys';
import { homeAgentChoicesFor } from './agentChoice';
import { homeAppError, homeConnectionApi } from './api';
import {
  BRING_PAGES,
  type BringAsks,
  type BringFailure,
  type BringItem,
  BringLost,
  type BringPin,
  type BringRow,
  type BringRowIs,
  type BringRunProblem,
  type BringRunState,
  type BringSingleFamily,
  type BringStep,
  type BringUndoState,
  type BringWhombat,
  bringByDefault,
  bringHandledFit,
  bringMemoryOf,
  bringOffers,
  isBringChosen,
  isBringLost,
  isBringSingle,
  keepBring,
  matchBring,
  readBringConnections,
  readBringHome,
  readBringSingles,
  withHandled,
} from './bringAlong';
import type { HomeConnection } from './connection';
import { connectionNeedsUnderstood, connectionSavedChoice, isCameraFamily } from './connectionsSetup';

type BringLoginFamily = Exclude<BringItem['family'], BringSingleFamily>;

export interface BringStart {
  whombat: BringWhombat;
  items: readonly BringItem[];
  /** Shown and not ticked: they don't come by themselves later. */
  leave?: readonly BringItem[];
  /** Whether later connections come along too. Left out: as it is. */
  on?: boolean;
  /** After the yes and before anything reaches Home, such as choosing this Whombat. False: nothing comes. */
  first?: () => Promise<boolean>;
}

/** Whose memory it is, and how to ask what it has now. */
type BringKept = BringPin & Partial<Pick<BringWhombat, 'api'>>;

export interface BringPasskeys {
  /** Null where this device can't use passkeys. */
  platform: Pick<PasskeyPlatform, 'get'> | null;
  /**
   * Where the web app adds a passkey to a Whombat (`BRING_PASSKEY_PAGE`), for the way there when the person has none. Left out on
   * the phone, which has no such page.
   */
  page?: string;
  /** The site or app the passkey is kept under here. */
  rpId?: 'app.whombat.com' | 'whombat.app';
}

export interface BringRunOptions {
  /** The Home box's PeerId: every lock has to be its. */
  box: string;
  app: () => BringAsks | null;
  /** The person whose session it is now. Another one's ends the run. */
  person: () => string | null;
  /** The box's memory of this choice was written, so what the app read of the choice before is old. */
  remembered?: () => void;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

class BringStopped extends Error {
  constructor(readonly end: { step: BringStep } | { failed: BringFailure }) {
    super('Stopped');
  }
}
/** The box let the draft go: it keeps only a few, and another tab may have needed the room. */
class DraftGone extends Error {}
const isDraftGone = (why: SetupOut<'refused'>['why']) => why === 'expired' || why === 'unknown_ref';

function stop(failed: BringFailure): never {
  throw new BringStopped({ failed });
}
function oneStep(step: BringStep): never {
  throw new BringStopped({ step });
}
/** The box keeps four drafts for the whole home, so two tabs fit, or one and a guide the person has open. */
const LANES = 2;
/**
 * How often this app lets the box reach out in a minute. Reaching and signing in are one each, and past the box's own limit it
 * answers `busy`: a little stays free for another tab, or for something the person tries by hand.
 */
const REACHES = CONNECTION_REACHES_A_MINUTE - 4;
const REACHES_WINDOW_MS = 61_000;
const BUSY_WAIT_MS = 12_000;
/** Together a little over the minute the box counts in. */
const BUSY_TRIES = 6;
/**
 * A busy box has used the lock up by the time it says so, and each new one takes a login from the Whombat, which writes that
 * down for its owner. So here it waits longer and seldom: these two are over the box's minute too.
 */
const LOGIN_WAITS_MS = [21_000, 41_000];
const SAVE_TRIES = 6;
const DRAFT_TRIES = 4;
/** Two tabs that change the home at once step aside for a different moment each. */
const STEP_ASIDE_MS = 700;
/** A node connects and lists its parts in its own time. */
const NODE_WAIT_MS = 1_500;
const NODE_TRIES = 14;
/** Stop asking a little before the Whombat does. */
const YES_MARGIN_MS = 10_000;

type SetupOut<S extends ConnectionsSetupOutput['status']> = Extract<ConnectionsSetupOutput, { status: S }>;

const DRAFT_PROBLEMS: Partial<Record<SetupOut<'failed'>['problem'], BringFailure>> = {
  unreachable: 'unreachable',
  timeout: 'unreachable',
  wrong_device: 'wrong_device',
  certificate: 'certificate',
  changed: 'certificate',
  login_refused: 'login_refused',
  login_too_narrow: 'login_refused',
  nothing_found: 'nothing',
  busy: 'busy',
};
const HANDED: Record<BringProblem, { step: BringStep } | { failed: BringFailure }> = {
  not_connected: { failed: 'gone' },
  lock: { failed: 'lock' },
  moved: { failed: 'moved' },
  unreachable: { step: 'not_reached' },
  sign_in: { step: 'sign_in' },
  refused: { failed: 'refused' },
  no_login: { step: 'no_login' },
  too_old: { step: 'too_old' },
};

/** One yes at the Whombat, for exactly these connections. Lives in this file's closures only. */
interface Yes {
  ticket: string;
  ends: number;
  connections: readonly string[];
  /** For the prompt; null once it was answered. */
  options: PasskeyRequestOptionsJSON | null;
  touch: PasskeyAssertion | null;
  /** The touch went out once and no answer came: the Whombat may have checked it. */
  touchSent: boolean;
  over: Extract<BringFailure, 'yes_ended' | 'passkey'> | null;
}
type Undoing =
  | {
      kind: 'connection';
      undo: string;
      connection: string;
      /** An ESPHome device's node, with what was taken from it into the home. */
      node: { ref: PushNodeRef; brought: Brought } | null;
    }
  | { kind: 'device'; device: string; address: string };
/** Home has it already, by whoever's doing. */
type Here = { here: true; connection: ConnectionRow };
/** `parts`: the endpoints that came. Null until they were read; then only how many were asked for is known. */
interface Brought {
  parts: ReadonlySet<string> | null;
  asked: number;
}

const STILL_GOING: ReadonlySet<BringRowIs> = new Set(['waiting', 'working', 'undoing']);
const TURNED: ReadonlySet<BringRowIs> = new Set(['came', 'here', 'undone']);
/** Of what came by itself: also what the person takes back while the rest still comes. */
const NEWS: ReadonlySet<BringRowIs> = new Set(['came', 'undoing', 'undone']);

const QUIET: BringRunState = { phase: 'idle', prompt: false, problem: null, rows: [], offer: null };

/**
 * The run of whoever's session it is. When somebody else signs in on the same connection it starts anew: nothing of the one
 * before is shown, taken back or gone on with, also not once they are back.
 */
export function createBringRun(options: BringRunOptions) {
  const listeners = new Set<() => void>();
  const savedListeners = new Set<() => void>();
  let mine: { owner: string | null; run: PersonRun } | null = null;
  function at(): PersonRun {
    const person = options.person();
    // Without a session it is still the one it was.
    if (mine && (!person || person === mine.owner)) return mine.run;
    mine?.run.end();
    const tell = (all: ReadonlySet<() => void>) => () => {
      if (mine?.run === run) for (const l of [...all]) l();
    };
    const run = createPersonRun(options, person, tell(listeners), tell(savedListeners));
    mine = { owner: person, run };
    return run;
  }
  const on = (all: Set<() => void>) => (listener: () => void) => {
    all.add(listener);
    return () => {
      all.delete(listener);
    };
  };
  return {
    state: () => at().state(),
    subscribe: on(listeners),
    /** Something of the home or of what it remembers changed. */
    onSaved: on(savedListeners),
    /** The home's name, for the login a Whombat makes, and this device's passkeys. Set before `start`. */
    use: (next: { homeName: string; passkeys: BringPasskeys }) => at().use(next),
    /** The person's yes. Call it in their tap: the passkey's prompt opens from here. */
    start: (input: BringStart) => at().start(input),
    /** Once a visit: what is new comes by itself or is offered. */
    later: (whombat: BringWhombat) => at().later(whombat),
    /** Something of the home changed: what is offered is looked at again. */
    offerAgain: () => at().offerAgain(),
    /** “Not now”: what was offered was left behind, so it isn't offered again. Its connector's page still has it. */
    putOffersAway: (whombat: BringKept) => at().putOffersAway(whombat),
    /** The prompt again, in a new tap. The yes that was begun is used while it lasts, so it opens at once. */
    touch: () => at().touch(),
    /** Before anything was handed over: nothing comes, and the yes is forgotten. */
    cancel: () => at().cancel(),
    undo: (key: string) => at().undo(key),
    /** Everything that came, the last one first. */
    undoAll: (keys?: readonly string[]) => at().undoAll(keys),
    /** What the person saw and put away. What came can't be undone from here any more. */
    clear: (keys?: readonly string[]) => at().clear(keys),
    /** Adds to what never comes or is offered by itself, or switches coming along on and off. */
    remember: (whombat: BringKept, change: { handled?: readonly string[]; on?: boolean }) =>
      at().remember(whombat, change),
  };
}
export type BringRun = ReturnType<typeof createBringRun>;
type PersonRun = ReturnType<typeof createPersonRun>;

function createPersonRun(
  options: BringRunOptions,
  /** Whose run this is. Null: nobody was signed in yet. */
  owner: string | null,
  changed: () => void,
  saved: () => void,
) {
  const now = options.now ?? Date.now;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  let state = QUIET;
  /** Somebody else signed in: whatever still goes on here asks nobody anything any more. */
  let ended = false;
  let pending: {
    start: BringStart;
    by: BringRow['by'];
    yes: Yes | null;
    /** Why there is no yes for a login. Null: nothing here takes one, or there is a yes. */
    without: Extract<BringStep, 'passkey' | 'passkey_new'> | null;
  } | null = null;
  /** The rows that wait for a yes as they were, for when there is none. */
  let before: ReadonlyMap<string, BringRow> = new Map();
  const undoing = new Map<string, Undoing>();
  const pins = new Map<string, BringKept>();
  const visited = new Set<string>();

  function put(patch: Partial<BringRunState>) {
    state = { ...state, ...patch };
    if (!busy()) {
      for (const go of waiting) go();
      waiting.clear();
    }
    changed();
  }
  function edit(key: string, patch: Partial<BringRow>) {
    put({ rows: state.rows.map((r) => (r.item.key === key ? { ...r, ...patch } : r)) });
  }
  const busy = () => state.phase !== 'idle' && state.phase !== 'done';
  const rowOf = (key: string) => state.rows.find((r) => r.item.key === key);

  /* Asking either side */

  async function home<N extends HomeCallName>(call: N, input: HomeCallInput<N>): Promise<HomeCallOutput<N>> {
    const app = options.app();
    if (!app || ended || options.person() !== owner) throw new BringLost('home');
    try {
      return await app.call(call, input);
    } catch (error) {
      if (isBringLost(error)) throw new BringLost('home');
      throw new BringStopped({ failed: 'failed' });
    }
  }
  const setup = (input: ConnectionsSetupInput) => home('connections.setup', input);
  /** For what changes nothing: a lost answer is simply asked for again, once. */
  async function twice<T>(ask: () => Promise<T>): Promise<T> {
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof BringLost)) throw error;
      await wait(NODE_WAIT_MS);
      return ask();
    }
  }

  /** One change of the home at a time: each preview has to name the revision the last one left. */
  let turn: Promise<unknown> = Promise.resolve();
  function inTurn<T>(run: () => Promise<T>): Promise<T> {
    const mine = turn.then(run, run);
    turn = mine.catch(() => {});
    return mine;
  }

  let reaches: number[] = [];
  let pacing: Promise<unknown> = Promise.resolve();
  function pace(count: number, yes: Yes): Promise<void> {
    const mine = pacing.then(async () => {
      for (;;) {
        lasts(yes);
        reaches = reaches.filter((at) => at > now() - REACHES_WINDOW_MS);
        if (reaches.length + count <= REACHES) break;
        await rest(Math.max(1, (reaches[0] as number) + REACHES_WINDOW_MS - now()), yes);
      }
      for (let i = 0; i < count; i++) reaches.push(now());
    });
    pacing = mine.catch(() => {});
    return mine;
  }

  /* The yes */

  /** Null: nothing here takes a login. `without`: the person has no passkey on the Whombat that counts where they are. */
  async function begin(start: BringStart): Promise<Yes | { without: 'passkey' | 'passkey_new' } | null> {
    const connections = [...new Set(start.items.filter((i) => i.login !== 'none').map((i) => i.connection))];
    if (!connections.length) return null;
    const { whombat } = start;
    const asked = now();
    let begun: HomeCallOutput<'bring.begin'>;
    try {
      begun = await whombat.api.call('bring.begin', {
        box: options.box,
        home: homeName.trim().slice(0, 80).trim() || 'Home',
        connections,
        ...(passkeys.rpId && { rpId: passkeys.rpId }),
      });
    } catch (error) {
      const e = homeAppError(error);
      // Without a passkey there that works here the Whombat gives no login away, whoever asks.
      if (e?.code === 'bring' && e.problem === 'passkey_required') return { without: 'passkey' };
      if (e?.code === 'bring' && e.problem === 'passkey_new') return { without: 'passkey_new' };
      throw new BringLost('whombat');
    }
    return {
      ticket: begun.ticket,
      // This device's clock may be off, so the time counts from the question and not to the Whombat's own hour.
      ends: asked + BRING_TICKET_SECONDS * 1000 - YES_MARGIN_MS,
      connections,
      options: begun.passkey as PasskeyRequestOptionsJSON,
      touch: null,
      touchSent: false,
      over: null,
    };
  }
  let homeName = '';
  let passkeys: BringPasskeys = { platform: null };

  /** Opens the prompt for exactly this yes. A challenge for anything else is never signed. */
  async function prompt(): Promise<boolean> {
    const yes = pending?.yes;
    if (!pending || !yes?.options) return false;
    let expected: string | null = null;
    try {
      expected = passkeyBringChallengeBase64url({
        ticket: yes.ticket,
        endpoint: pending.start.whombat.endpoint,
        box: options.box,
        connections: yes.connections,
      });
    } catch {}
    if (!expected || yes.options.challenge !== expected) return giveUp('challenge');
    if (!passkeys.platform) return giveUp('passkey_here');
    put({ phase: 'touch', prompt: true, problem: null });
    const mine = pending;
    let touch: PasskeyAssertion;
    try {
      const raw = await passkeys.platform.get({ ...yes.options, userVerification: 'required' });
      touch = canonicalAssertion(raw) as PasskeyAssertion;
    } catch (error) {
      if (pending === mine)
        put({ prompt: false, problem: error instanceof PasskeyCancelled ? null : 'passkey' });
      return false;
    }
    if (pending !== mine) return false;
    yes.touch = touch;
    yes.options = null;
    put({ prompt: false });
    return true;
  }
  /** Nothing comes, and everything is as it was before this was asked: also what failed before and was tried again. */
  function giveUp(problem: BringRunProblem | null): false {
    pending = null;
    const rows = state.rows.flatMap((r) => (r.is === 'waiting' ? (before.get(r.item.key) ?? []) : [r]));
    before = new Map();
    put({ phase: rows.length ? 'done' : 'idle', prompt: false, problem, rows });
    return false;
  }

  async function ask(): Promise<boolean> {
    if (!pending) return false;
    const mine = pending;
    put({ phase: 'asking', prompt: false, problem: null });
    try {
      const said = await begin(mine.start);
      Object.assign(mine, said && 'without' in said ? { yes: null, ...said } : { yes: said, without: null });
    } catch {
      return pending === mine ? giveUp('whombat_away') : false;
    }
    if (pending !== mine) return false;
    // No yes to give: nothing takes a login, or the person has no passkey there. What takes none comes all the same.
    return mine.yes ? (await prompt()) && go() : go();
  }

  async function start(input: BringStart, by: BringRow['by'] = 'person'): Promise<boolean> {
    const keys = new Set(input.items.map((i) => i.key));
    if (!keys.size || state.rows.some((r) => keys.has(r.item.key) && r.is === 'undoing')) return false;
    // A prompt that was dismissed on another page waits for nothing any more once the person asks for something else.
    if (state.phase === 'touch' && !state.prompt) giveUp(null);
    if (busy()) return false;
    if (!owner || options.person() !== owner) {
      put({ problem: 'home_away' });
      return false;
    }
    const { device, name, appliance, account, api } = input.whombat;
    pending = { start: input, by, yes: null, without: null };
    for (const key of keys) pins.set(key, { appliance, account, api });
    before = new Map(state.rows.filter((r) => keys.has(r.item.key)).map((r) => [r.item.key, r]));
    const waits = (item: BringItem): BringRow => ({
      item,
      whombat: { device, name },
      by,
      is: 'waiting',
      at: null,
      step: null,
      failed: null,
      answered: null,
      home: item.home,
      things: null,
      left: 0,
      undo: null,
    });
    // What is tried again keeps its place.
    const asked = new Map(input.items.map((i) => [i.key, i]));
    const rows = state.rows.map((r) => {
      const again = asked.get(r.item.key);
      asked.delete(r.item.key);
      return again ? waits(again) : r;
    });
    put({ rows: [...rows, ...[...asked.values()].map(waits)] });
    return ask();
  }

  /* Bringing them */

  async function go(): Promise<boolean> {
    const mine = pending;
    if (!mine) return false;
    pending = null;
    put({ phase: 'running', prompt: false, problem: null });
    const { start: input, by, yes, without } = mine;
    if (input.first && !(await input.first().catch(() => false))) return giveUp('first');
    before = new Map();
    const memory = remembering(input.whombat, input.on);
    if (input.leave?.length || input.on !== undefined)
      memory.note([...new Set(input.leave?.map((i) => i.connection))]);
    // Once it is on its way it is no offer any more.
    const left = state.offer?.items.filter((o) => !input.items.some((i) => i.key === o.key));
    if (state.offer) put({ offer: left?.length ? { ...state.offer, items: left } : null });
    // Whatever shares an address is one after the other, so nothing is reached or added twice at once.
    const chains = new Map<string, BringItem[]>();
    for (const item of input.items) {
      const at = item.address ?? item.key;
      chains.set(at, [...(chains.get(at) ?? []), item]);
    }
    const queue = [...chains.values()];
    const lane = async () => {
      for (let chain = queue.shift(); chain; chain = queue.shift())
        for (const item of chain) {
          await one(item, input.whombat, yes, without);
          memory.settle(item.connection);
        }
    };
    await Promise.all(Array.from({ length: LANES }, lane));
    if (yes) yes.touch = null;
    await memory.written();
    // What came without being asked is only news when it came.
    put({
      phase: 'done',
      rows: by === 'itself' ? state.rows.filter((r) => r.by !== 'itself' || NEWS.has(r.is)) : state.rows,
    });
    return true;
  }

  /** What the box remembers, a write at a time: whatever was noted meanwhile goes with the next one. */
  function remembering(whombat: BringWhombat, on: boolean | undefined) {
    let waiting: string[] = [];
    let switching = on !== undefined;
    let writing: Promise<void> | null = null;
    const write = async () => {
      while (waiting.length || switching) {
        const more = waiting;
        waiting = [];
        switching = false;
        await keep(whombat, more, on).catch(() => {
          // It is noted again on a later visit, when it is seen to be here.
        });
      }
      writing = null;
    };
    const note = (more: readonly string[]) => {
      waiting.push(...more);
      writing ??= write();
    };
    return {
      note,
      /** Once every part of a connection had its turn. ESPHome is one connection with many devices. */
      settle(connection: string) {
        const parts = state.rows.filter((r) => r.item.connection === connection);
        if (parts.every((r) => TURNED.has(r.is))) note([connection]);
      },
      written: async () => {
        while (writing) await writing;
      },
    };
  }
  /** The connections a Whombat has now, asked once a visit: it tries every one of them to answer. */
  const had = new Map<string, readonly string[]>();
  async function everything({ appliance, account, api }: BringKept): Promise<readonly string[] | null> {
    const key = `${appliance}|${account}`;
    const known = had.get(key);
    if (known || !api) return known ?? null;
    try {
      const { candidates: all } = await api.call('bring.candidates', {});
      const there = all.map((c) => c.connection);
      had.set(key, there);
      return there;
    } catch {
      return null;
    }
  }
  async function keep(whombat: BringKept, more: readonly string[], on?: boolean) {
    const app = options.app();
    if (!app || ended || options.person() !== owner) return;
    await keepBring(app, whombat, async (was) => {
      // Only a Whombat that says what it has now may tell which are no longer needed. It is asked when it matters.
      const there = bringHandledFit(was.handled, more) ? null : await everything(whombat);
      return { on: on ?? was.on, handled: withHandled(was.handled, more, there) };
    });
    options.remembered?.();
    saved();
  }

  async function one(item: BringItem, whombat: BringWhombat, yes: Yes | null, without: BringStep | null) {
    try {
      if (isBringSingle(item.family)) {
        edit(item.key, { is: 'working', at: 'reach' });
        await inTurn(() => bySelf(item, item.family as BringSingleFamily));
      } else if (yes) await withLogin(item, item.family as BringLoginFamily, whombat, yes);
      else oneStep(without ?? 'passkey');
    } catch (error) {
      const end = error instanceof BringStopped ? error.end : null;
      const side = error instanceof BringLost ? error.side : null;
      edit(item.key, {
        at: null,
        ...(end && 'step' in end
          ? { is: 'step', step: end.step }
          : {
              is: 'failed',
              failed:
                end?.failed ??
                (side === 'whombat' ? 'whombat_away' : side === 'home' ? 'home_away' : 'failed'),
            }),
      });
    }
  }

  function came(item: BringItem, row: Partial<BringRow>, undo: Undoing | null, until: string | null) {
    if (undo && until) undoing.set(item.key, undo);
    edit(item.key, {
      is: 'came',
      at: null,
      ...row,
      undo: undo && until ? { until, problem: null, uses: [] } : null,
    });
    saved();
  }

  /* A GX or a charger: only an address */

  async function bySelf(item: BringItem, family: BringSingleFamily) {
    const address = item.address as string;
    /** Whether Home has it, or another one it would have to replace. Says so in the row. */
    const isThere = async () => {
      const rows = (await twice(() => readBringSingles({ call: home }))).filter(
        (r) => r.family === BRING_DIRECTORY_IDS[family] && r.address,
      );
      const same = rows.find((r) => r.address === address);
      if (same) edit(item.key, { is: 'here', at: null, home: same.id });
      else if (rows.length) oneStep('other_here');
      return !!same;
    };
    if (await isThere()) return;
    const until = new Date(now() + CONNECTION_UNDO_MINUTES * 60_000).toISOString();
    let out: HomeCallOutput<'discovery.addManual'>;
    try {
      // Reaching it takes a while, in which another tab may add one too. The box then leaves that one as it is.
      out = await home('discovery.addManual', { maker: family, address, testOnly: false, onlyNew: true });
    } catch (error) {
      // It may be there all the same, and nothing says who added it: so it is here, without an Undo.
      if (error instanceof BringLost && (await isThere())) return;
      throw error;
    }
    if (out.problem === 'already_added') return (await isThere()) ? undefined : stop('failed');
    if (!out.reachable)
      return out.problem === 'modbus_disabled'
        ? oneStep('modbus')
        : stop(out.problem === 'wrong_device' ? 'wrong_device' : 'unreachable');
    const device = out.device?.id;
    came(item, { things: 1 }, device ? { kind: 'device', device, address } : null, until);
  }

  /* One with a login */

  async function withLogin(item: BringItem, family: BringLoginFamily, whombat: BringWhombat, yes: Yes) {
    for (let i = 1; ; i++) {
      try {
        return await oneDraft(item, family, whombat, yes);
      } catch (error) {
        if (!(error instanceof DraftGone)) throw error;
        // From the start, with a new lock and a new seal. What the Whombat made for it, it keeps while the yes lasts.
        if (i >= DRAFT_TRIES) stop('busy');
        await aside();
      }
    }
  }
  const aside = () => wait(Math.ceil(Math.random() * STEP_ASIDE_MS));

  async function oneDraft(item: BringItem, family: BringLoginFamily, whombat: BringWhombat, yes: Yes) {
    const address = item.address as string;
    await pace(2, yes);
    lasts(yes);
    edit(item.key, { is: 'working', at: 'reach' });
    const renews = item.renews ? item.home : null;
    const draft = await reach(item, family, address, renews, yes);
    if (!draft) return;
    let open: string | null = draft.draft;
    try {
      edit(item.key, { answered: draft.identity, at: 'login' });
      const seen = draft.identity.kind === 'certificate' ? draft.identity.fingerprint : null;
      // The Whombat pins a certificate there and another one answers Home: no lock is asked for and no login leaves.
      if (item.certificate !== null && seen !== item.certificate) stop('certificate');
      if (draft.identityChanged) oneStep('identity');
      const signedIn = await signIn(item, draft, seen, whombat, yes);
      edit(item.key, { at: 'check' });
      const settings = renews ? await asBefore(renews, signedIn) : chosen(signedIn);
      edit(item.key, { at: 'save' });
      const done = await inTurn(() =>
        save({ kind: 'save', draft: draft.draft, settings }, { family, address, renews }),
      );
      if (done.here) return await isHere(item, done.connection);
      open = null;
      // By this app's own clock, as the box's may be off. Whether it is still in time, the box says when it comes to it.
      const until = new Date(now() + CONNECTION_UNDO_MINUTES * 60_000).toISOString();
      const row = done.connection;
      const cameras = settings.items.length;
      // The old login is no use to go back to, and taking the connection away would be more than undoing this.
      const undo: Undoing | null =
        renews || !row
          ? null
          : {
              kind: 'connection',
              undo: done.undo,
              connection: row.connection,
              node:
                row.via?.push === 'esphome'
                  ? { ref: row.via.node, brought: { parts: new Set(), asked: 0 } }
                  : null,
            };
      came(
        item,
        { home: row?.connection ?? null, things: isCameraFamily(family) ? cameras : null },
        undo,
        until,
      );
      if (family === 'esphome' && !renews) {
        edit(item.key, { is: 'working', at: 'devices' });
        try {
          await devices(item, row?.via?.push === 'esphome' ? row.via.node : null);
        } catch (error) {
          // It is connected by now, so whatever came between, choosing its devices is what is left.
          throw error instanceof BringStopped && 'step' in error.end
            ? error
            : new BringStopped({ step: 'devices' });
        }
      }
    } finally {
      // A draft with a login in it doesn't wait in the box for its quarter of an hour.
      if (open) void setup({ action: 'cancel', draft: open }).catch(() => {});
    }
  }

  /** Home reaches the address and says who answers. No secret goes anywhere. Null: Home has it already. */
  async function reach(
    item: BringItem,
    family: BringLoginFamily,
    address: string,
    connection: string | null,
    yes: Yes,
  ): Promise<ConnectionDraft | null> {
    for (let i = 0; ; i++) {
      const out = await twice(() =>
        setup({ action: 'begin', target: { family, address }, ...(connection && { connection }) }),
      );
      if (out.status === 'draft') return out.draft;
      if (out.status === 'refused') {
        // Added by another tab, or by hand, since the list was read.
        if (out.why === 'already_added') {
          await isHere(item, (await twin(family, address)).connection);
          return null;
        }
        if (out.why === 'full' || out.why === 'no_room') oneStep('full');
        if (out.why === 'not_offered') oneStep('not_offered');
        stop(out.why === 'paused_restore' ? 'restoring' : 'failed');
      }
      if (out.status === 'failed') {
        if (out.problem === 'too_old') oneStep('too_old');
        if (out.problem !== 'busy' || i >= BUSY_TRIES) stop(DRAFT_PROBLEMS[out.problem] ?? 'failed');
        await rest(BUSY_WAIT_MS, yes);
      } else stop('failed');
    }
  }

  /** The box's lock, the Whombat's seal for it, and the sign-in. The seal is in these lines and nowhere else. */
  async function signIn(
    item: BringItem,
    draft: ConnectionDraft,
    seen: string | null,
    whombat: BringWhombat,
    yes: Yes,
  ): Promise<ConnectionDraft> {
    let waits = 0;
    let refusedLock = false;
    for (;;) {
      lasts(yes);
      const locked = await twice(() => setup({ action: 'lock', draft: draft.draft }));
      if (locked.status !== 'lock') {
        if (locked.status === 'refused' && isDraftGone(locked.why)) throw new DraftGone();
        return stop('failed');
      }
      const { lock } = locked;
      // The Whombat checks all of this and the signature too. A lock that is off here isn't even shown to it.
      if (
        lock.box !== options.box ||
        lock.family !== draft.family ||
        lock.address !== draft.address ||
        lock.certificate !== seen
      )
        stop('lock');
      const login = await handOver(item, lock, whombat, yes);
      const out = await setup({ action: 'signIn', draft: draft.draft, identity: draft.identity, login });
      if (out.status === 'draft') return out.draft;
      if (out.status === 'refused') {
        if (isDraftGone(out.why)) throw new DraftGone();
        // A used or ended lock takes no second try with the same seal: a new lock and a new seal do, once.
        if (out.why !== 'lock') return stop('failed');
        if (refusedLock) return stop('lock');
        refusedLock = true;
        continue;
      }
      if (out.status !== 'failed') return stop('failed');
      if (out.problem === 'too_old') oneStep('too_old');
      const pause = out.problem === 'busy' ? LOGIN_WAITS_MS[waits++] : undefined;
      if (pause === undefined) return stop(DRAFT_PROBLEMS[out.problem] ?? 'failed');
      await rest(pause, yes);
    }
  }

  function lasts(yes: Yes) {
    if (!yes.over && now() >= yes.ends) yes.over = 'yes_ended';
    if (yes.over) stop(yes.over);
  }
  /** Waits for the box, unless the yes is over by then: that is said at once. */
  async function rest(ms: number, yes: Yes) {
    lasts(yes);
    if (now() + ms >= yes.ends) stop('yes_ended');
    await wait(ms);
    lasts(yes);
  }

  /** The first question carries the touch. The others wait for its answer, so the Whombat checks the touch once. */
  let gate: Promise<void> | null = null;
  async function handOver(
    item: BringItem,
    lock: ConnectionLock,
    whombat: BringWhombat,
    yes: Yes,
  ): Promise<SealedLogin> {
    const send = (touch: PasskeyAssertion | null) =>
      whombat.api.call('bring.handOver', {
        ticket: yes.ticket,
        ...(touch && { touch }),
        items: [{ connection: item.connection, ...(item.device && { device: item.device }), lock }],
      });
    const question = async (touch: PasskeyAssertion | null, last = false): ReturnType<typeof send> => {
      try {
        const out = await send(touch);
        if (touch) yes.touch = null;
        return out;
      } catch (error) {
        const e = homeAppError(error);
        if (e?.code === 'bring') {
          if (touch && yes.touchSent && e.problem === 'passkey_failed') {
            // An earlier question took the touch along and only its answer got lost: the yes itself still stands.
            yes.touch = null;
            return question(null, last);
          }
          yes.over = e.problem === 'expired' ? 'yes_ended' : 'passkey';
          return stop(yes.over);
        }
        if (touch) yes.touchSent = true;
        if (!isBringLost(error)) return stop('failed');
        // It may have gone through there, which changes nothing: for the same yes the Whombat gives the same login again.
        if (last) throw new BringLost('whombat');
        await wait(NODE_WAIT_MS);
        return question(touch, true);
      }
    };
    while (yes.touch && gate) await gate;
    lasts(yes);
    let out: HomeCallOutput<'bring.handOver'>;
    if (yes.touch) {
      let opened = () => {};
      gate = new Promise((done) => {
        opened = done;
      });
      try {
        out = await question(yes.touch);
      } finally {
        gate = null;
        opened();
      }
    } else out = await question(null);
    const mine = out.items[0];
    if (mine?.status === 'problem') throw new BringStopped(HANDED[mine.problem]);
    if (mine?.status !== 'sealed' || mine.login.lock !== lock.lock) return stop('lock');
    return mine.login;
  }

  /** The setup guide's own start: what the box suggests. Cameras with their events, and pictures for nobody. */
  function chosen(draft: ConnectionDraft): ConnectionSettings {
    const { suggested, protection, family } = draft;
    if (!suggested) return stop('failed');
    if (connectionNeedsUnderstood(protection)) oneStep('understood');
    if (suggested.items.some((i) => i.kind === 'player')) oneStep('room');
    if (isCameraFamily(family) && !suggested.items.length) oneStep('choose');
    if (family === 'frigate' && !suggested.broker) oneStep('broker');
    const names = new Set<string>();
    const items = suggested.items.flatMap((i) => {
      if (i.kind !== 'camera') return [];
      // Two cameras with one name are told apart by a number, as Home takes each name once.
      let name = i.name.trim();
      for (let n = 2; names.has(name.toLocaleLowerCase()); n++) name = `${i.name.trim().slice(0, 74)} ${n}`;
      names.add(name.toLocaleLowerCase());
      return [{ ...i, name, snapshot: false, stream: [], liveView: [] }];
    });
    return { ...suggested, on: true, items };
  }

  /** A login that stopped working is replaced and nothing else changes: the choices stay the saved ones. */
  async function asBefore(connection: string, draft: ConnectionDraft): Promise<ConnectionSettings> {
    if (connectionNeedsUnderstood(draft.protection)) oneStep('understood');
    const items: ConnectionSettings['items'] = [];
    let settings: SetupOut<'connection'>['settings'] | null = null;
    let after: string | undefined;
    for (let i = 0; i < BRING_PAGES; i++) {
      const out = await twice(() => setup({ action: 'connection', connection, ...(after && { after }) }));
      if (out.status !== 'connection') return stop('failed');
      ({ settings } = out);
      items.push(...out.items.map(connectionSavedChoice));
      after = out.next ?? undefined;
      if (!after) break;
    }
    if (!settings) return stop('failed');
    const still = new Set(draft.suggested?.items.map((i) => i.item));
    const kept = items.filter((i) => still.has(i.item));
    if (items.length && !kept.length) oneStep('choose');
    return { ...settings, items: kept };
  }

  const savedNow = async () => (await twice(() => readBringConnections({ call: home }))).connections;
  async function savedRow(family: ConnectionFamily, address: string): Promise<ConnectionRow | null> {
    return (await savedNow()).find((r) => r.family === family && r.address === address) ?? null;
  }
  /** Home has it already. An ESPHome device of which nothing was chosen yet isn't done: that is the step left. */
  async function isHere(item: BringItem, { connection: home, via }: ConnectionRow) {
    edit(item.key, { home });
    if (via?.push === 'esphome' && !(await endpointsOf(via.node)).length) oneStep('devices');
    edit(item.key, { is: 'here', at: null });
  }
  /** Home says that it has something at this address: the same thing, or something of another kind that is in the way. */
  async function twin(family: ConnectionFamily, address: string): Promise<Here> {
    return { here: true, connection: (await savedRow(family, address)) ?? oneStep('taken') };
  }

  /**
   * One change, previewed and confirmed. Another tab may have saved the same one since the draft began: the list is read
   * first, and the save names that list's revision, which the box refuses once anything changed.
   *
   * It came only when the box says that this request saved it. A request whose answer got lost goes again as it was, and the
   * box answers it the same. When no answer comes at all, the list says that it is there but not whose doing that is, so
   * it is `here`, and there is no Undo that could take somebody else's away.
   */
  async function save(
    change: ConnectionChange,
    at: { family: ConnectionFamily; address: string; renews: string | null },
  ): Promise<Here | { here?: never; connection: ConnectionRow | null; undo: string }> {
    const { family, address, renews } = at;
    for (let i = 0; i < SAVE_TRIES; i++) {
      const { connections, revision } = await twice(() => readBringConnections({ call: home }));
      const row = connections.find((r) => r.family === family && r.address === address);
      if (row && !renews) return { here: true, connection: row };
      const shown = await twice(() => setup({ action: 'preview', revision, change }));
      if (shown.status === 'refused') {
        if (shown.why === 'stale') continue;
        if (shown.why === 'already_added') return twin(family, address);
        if (isDraftGone(shown.why)) throw new DraftGone();
        if (shown.why === 'needs_understood') oneStep('understood');
        if (shown.why === 'invalid_choice') oneStep('choose');
        if (shown.why === 'full' || shown.why === 'no_room') oneStep('full');
        return stop(shown.why === 'paused_restore' ? 'restoring' : 'failed');
      }
      if (shown.status !== 'preview') return stop('failed');
      const confirm = {
        action: 'confirm',
        confirm: shown.confirm,
        request: newControlRequest(),
      } as const;
      let out: ConnectionsSetupOutput;
      try {
        out = await twice(() => setup(confirm));
      } catch (error) {
        const there = error instanceof BringLost && !renews ? await savedRow(family, address) : null;
        if (there) return { here: true, connection: there };
        throw error;
      }
      // The second time the box names no connection. The list does.
      if (out.status === 'saved')
        return { connection: out.connection ?? (await savedRow(family, address)), undo: out.undo };
      if (out.status !== 'refused') return stop('failed');
      if (out.why === 'already_added') return twin(family, address);
      // Somebody else previewed or changed something in this moment: show it to the box again.
      if (out.why !== 'stale' && out.why !== 'unknown_confirm' && out.why !== 'expired')
        return stop('failed');
      await aside();
    }
    return stop('busy');
  }

  /* What an ESPHome device has */

  /**
   * Everything on it that Home can use as it is: readings, and what can be switched at Ask me, the least that can be used
   * at all. What is unclear, or more than Home has room for, is the person's to choose.
   */
  async function devices(item: BringItem, node: PushNodeRef | null) {
    if (!node) return oneStep('devices');
    let found: PushCandidate[] = [];
    for (let i = 0; i < NODE_TRIES; i++) {
      found = (await candidates(node)).rows;
      if (found.some((c) => c.status !== 'unavailable' && c.status !== 'stale')) break;
      if (i < NODE_TRIES - 1) await wait(NODE_WAIT_MS);
    }
    const unclear = found.filter((c) => c.status === 'ambiguous').length;
    const ready = found.filter((c) => c.status === 'ready');
    if (!ready.length) return oneStep('devices');
    const how = undoing.get(item.key);
    const brought = how?.kind === 'connection' ? how.node?.brought : undefined;
    for (let i = 0; i < ready.length; i += PUSH_CHANGE_MAX) {
      const some = ready.slice(i, i + PUSH_CHANGE_MAX);
      if (brought) Object.assign(brought, { parts: null, asked: brought.asked + some.length });
      await inTurn(() => add(node, some));
    }
    // What is there now is what came. Whatever the person adds later is theirs, and an undo leaves it alone.
    if (brought)
      brought.parts = await endpointsOf(node).then(
        (all) => new Set(all.map((e) => e.endpoint)),
        () => null,
      );
    edit(item.key, { is: 'came', at: null, things: ready.length, left: unclear });
    saved();
  }

  async function candidates(node: PushNodeRef) {
    const rows: PushCandidate[] = [];
    let revision = 0;
    let after: string | undefined;
    for (let i = 0; i < BRING_PAGES; i++) {
      const out = await twice(() =>
        home('push.setup', {
          action: 'candidates',
          family: 'esphome',
          node,
          limit: PUSH_PAGE_MAX,
          ...(after && { after }),
        }),
      );
      if (out.status !== 'candidates') break;
      rows.push(...out.candidates);
      ({ revision } = out);
      after = out.next ?? undefined;
      if (!after) break;
    }
    return { rows, revision };
  }

  const add = (node: PushNodeRef, ready: readonly PushCandidate[]) =>
    push(
      {
        kind: 'add',
        candidates: ready.map((c) => ({ candidate: c.candidate, write: c.canWrite })),
      },
      async () => (await candidates(node)).revision,
    );

  /**
   * One change of push devices, previewed and confirmed once. A request without an answer goes again as it was. It takes
   * nothing away that a routine uses: then it says which, and changed nothing.
   */
  async function push(change: PushChange, revisionNow: () => Promise<number>): Promise<readonly string[]> {
    let revision = await revisionNow();
    for (let i = 0; i < SAVE_TRIES; i++) {
      const at = revision;
      const shown = await twice(() => home('push.setup', { action: 'preview', revision: at, change }));
      if (shown.status === 'refused' && shown.why === 'stale') {
        ({ revision } = shown);
        continue;
      }
      if (shown.status !== 'preview') return oneStep('devices');
      if (!shown.confirm) return oneStep('devices_full');
      if (change.kind === 'remove' && shown.rules.length) return shown.rules.map((r) => r.name);
      const confirm = {
        action: 'confirm',
        confirm: shown.confirm,
        request: newControlRequest(),
      } as const;
      const out = await twice(() => home('push.setup', confirm));
      if (out.status === 'saved') return [];
      if (out.status !== 'refused') break;
      ({ revision } = out);
    }
    return oneStep('devices');
  }

  /* Taking it back */

  async function takeBack(key: string): Promise<boolean> {
    const row = rowOf(key);
    const how = undoing.get(key);
    if (!row?.undo || !how || row.is === 'undoing' || row.is === 'working') return false;
    const was = row.is;
    const keepUndo = (problem: BringUndoState['problem'], uses: readonly string[] = []) => {
      edit(key, { is: was, undo: { ...(row.undo as BringUndoState), problem, uses } });
      return false;
    };
    // The box knows when its own time is over. For a device it added by its address, this app keeps the time.
    if (how.kind === 'device' && Date.parse(row.undo.until) <= now()) return keepUndo('expired');
    edit(key, { is: 'undoing', undo: { ...row.undo, problem: null, uses: [] } });
    try {
      const uses = await inTurn(() => (how.kind === 'device' ? forget(how) : back(how)));
      if (uses) return keepUndo('in_use', uses);
    } catch (error) {
      const expired = error instanceof BringStopped && 'failed' in error.end && error.end.failed === 'gone';
      return keepUndo(expired ? 'expired' : 'failed');
    }
    undoing.delete(key);
    edit(key, { is: 'undone', undo: null, home: null, step: null, left: 0 });
    saved();
    // Also when others of the same connection failed: the person said no to it.
    const pin = pins.get(key);
    if (pin) await keep(pin, [row.item.connection]).catch(() => {});
    return true;
  }

  /**
   * A device added by its address. Null: gone. Else what in the home uses it by now, which is then left alone. Without an
   * answer about that it stays.
   */
  async function forget(how: Extract<Undoing, { kind: 'device' }>): Promise<readonly string[] | null> {
    const { device, address } = how;
    // Home keeps one GX and one charger, so another one added since has the same name as a device. That isn't this one.
    const there = async () =>
      (await twice(() => readBringSingles({ call: home }))).some(
        (r) => r.deviceIds.includes(device) && r.address === address,
      );
    if (!(await there())) return null;
    const impact = await twice(() => home('devices.impact', { device }));
    if (impact.rules.length || impact.scenes.length) return [];
    try {
      await home('devices.delete', { device });
    } catch (error) {
      // Maybe it went and only the answer didn't come, or somebody else removed it.
      if (await there()) throw error;
    }
    return null;
  }

  /**
   * A saved connection. First everything that can be known without changing anything: whether it is still there, whether more
   * was taken from it since, and what in the home uses it. Then the box takes it back or says that it is too late, and only
   * after that do the devices of an ESPHome node go, as they stay behind without their connection.
   *
   * The box takes an undo only while nothing else changed since, so with several that came it holds for the last alone. The
   * others are removed, which comes to the same for something that wasn't here before.
   */
  async function back(how: Extract<Undoing, { kind: 'connection' }>): Promise<readonly string[] | null> {
    const parts = how.node ? await endpointsOf(how.node.ref) : [];
    const { parts: came = null, asked = 0 } = how.node?.brought ?? {};
    const later = came
      ? parts.filter((p) => !came.has(p.endpoint))
      : parts.length > asked
        ? parts.slice(asked)
        : [];
    if (later.length) return later.map((p) => p.name);
    const change = { kind: 'remove', connection: how.connection } as const;
    for (let i = 0; ; i++) {
      const { connections, revision } = await twice(() => readBringConnections({ call: home }));
      // Gone: also when an earlier try took it and only its answer or its devices didn't follow.
      if (!connections.some((r) => r.connection === how.connection)) break;
      if (i >= SAVE_TRIES) return stop('failed');
      const shown = await twice(() => setup({ action: 'preview', revision, change }));
      if (shown.status === 'refused') {
        if (shown.why === 'in_use') return [];
        if (shown.why !== 'stale' && shown.why !== 'unknown_ref') return stop('failed');
        continue;
      }
      if (shown.status !== 'preview') return stop('failed');
      const uses = shown.uses.filter((u) => u.what !== 'device');
      // The box names so many and counts the rest. Its own devices come first, so what is over is something else.
      const unnamed = shown.usesMore - (parts.length - (shown.uses.length - uses.length));
      if (uses.length || unnamed > 0) return uses.map((u) => u.name);
      let out: ConnectionsSetupOutput;
      try {
        out = await setup({ action: 'undo', undo: how.undo });
      } catch (error) {
        if (!(error instanceof BringLost)) throw error;
        await wait(NODE_WAIT_MS);
        continue;
      }
      if (out.status === 'undone') break;
      if (out.status !== 'refused') return stop('failed');
      // The box forgets an undo that ended.
      if (out.why === 'expired' || out.why === 'unknown_ref') return stop('gone');
      if (out.why !== 'stale') return stop('failed');
      const { confirm } = shown;
      const done = await twice(() => setup({ action: 'confirm', confirm, request: newControlRequest() }));
      if (done.status === 'saved') break;
      if (done.status !== 'refused') return stop('failed');
      await aside();
    }
    return how.node ? dropEndpoints(parts.map((p) => p.endpoint)) : null;
  }

  async function endpointsOf(node: PushNodeRef): Promise<PushEndpointRow[]> {
    const rows: PushEndpointRow[] = [];
    let after: string | undefined;
    for (let i = 0; i < BRING_PAGES; i++) {
      const out = await twice(() =>
        home('push.setup', {
          action: 'endpoints',
          family: 'esphome',
          node,
          limit: PUSH_PAGE_MAX,
          ...(after && { after }),
        }),
      );
      if (out.status !== 'endpoints') return stop('failed');
      rows.push(...out.endpoints);
      after = out.next ?? undefined;
      if (!after) break;
    }
    return rows;
  }

  /** The devices of a node whose connection went. Null: gone. Else what uses one after all, since it was looked at. */
  async function dropEndpoints(parts: readonly string[]): Promise<readonly string[] | null> {
    const revisionNow = async () => {
      const out = await twice(() => home('push.setup', { action: 'summary' }));
      return out.status === 'summary' ? out.summary.revision : stop('failed');
    };
    for (let i = 0; i < parts.length; i += PUSH_CHANGE_MAX) {
      const endpoints = parts.slice(i, i + PUSH_CHANGE_MAX);
      const uses = await push({ kind: 'remove', endpoints }, revisionNow);
      if (uses.length) return uses;
    }
    return null;
  }

  /** Resolves once nothing is going on, or this run ended. */
  const waiting = new Set<() => void>();
  async function quiet() {
    while (busy() && !ended) await new Promise<void>((done) => waiting.add(done));
  }

  /** What the last visit's Whombat has, to look again at what is offered of it. */
  let offered: { whombat: BringWhombat; theirs: readonly BringCandidate[] } | null = null;
  /** What of it is new now: the home and what it remembers are read at this moment. Null: it isn't to come along. */
  async function news(whombat: BringWhombat, theirs: readonly BringCandidate[]): Promise<BringItem[] | null> {
    const [memory, ours] = await Promise.all([
      home('assistant.choice', { action: 'read' }).then(bringMemoryOf),
      readBringHome({ call: home }),
    ]);
    if (!memory.bring?.on || !isBringChosen(memory, whombat)) return null;
    return matchBring(theirs, ours, memory.bring.handled);
  }
  function offer(whombat: BringWhombat, items: readonly BringItem[]) {
    const { device, name } = whombat;
    const offers = bringOffers(items);
    put({ offer: offers.length ? { whombat: { device, name }, items: offers } : null });
  }

  /**
   * Once a visit, with both sessions open and coming along switched on: what is new and takes no login comes by itself, and
   * what does is offered. Quiet about everything else, a box that didn't answer included.
   */
  async function later(whombat: BringWhombat): Promise<void> {
    const visit = `${whombat.appliance}|${whombat.account}`;
    if (!owner || !options.app() || visited.has(visit)) return;
    visited.add(visit);
    try {
      const memory = bringMemoryOf(await home('assistant.choice', { action: 'read' }));
      if (!memory.bring?.on || !isBringChosen(memory, whombat)) return;
      const { candidates: theirs } = await whombat.api.call('bring.candidates', {});
      had.set(
        visit,
        theirs.map((c) => c.connection),
      );
      // The Whombat tries each of them to answer, which takes a while. What the person did meanwhile counts, so the home is
      // read after that, and after whatever is still coming in.
      let items: BringItem[] | null;
      do {
        await quiet();
        items = await news(whombat, theirs);
      } while (busy());
      if (!items) return;
      // Added by hand, or by a run whose app was closed too early: once the person removes it, it stays away.
      const all = items;
      const here = theirs
        .map((c) => all.filter((i) => i.connection === c.connection))
        .filter((parts) => parts.length > 0 && parts.every((i) => i.home && !i.handled))
        .map((parts) => (parts[0] as BringItem).connection);
      offered = { whombat, theirs };
      offer(whombat, items);
      const alone = bringByDefault(items).filter((i) => i.login === 'none');
      if (alone.length) await start({ whombat, items: alone }, 'itself');
      if (here.length) await keep(whombat, here).catch(() => {});
    } catch {
      // One of the two went away: a later opening of this visit asks again.
      visited.delete(visit);
    }
  }

  /** Something of the home changed: what is here by now, or was put away elsewhere, is no offer any more. */
  async function offerAgain(): Promise<void> {
    const about = offered;
    if (!state.offer || !about) return;
    const items = await news(about.whombat, about.theirs).catch(() => undefined);
    if (items === undefined || !state.offer || offered !== about) return;
    const still = new Set(state.offer.items.map((i) => i.key));
    offer(
      about.whombat,
      (items ?? []).filter((i) => still.has(i.key)),
    );
  }

  return {
    state: () => state,
    end() {
      ended = true;
      for (const go of waiting) go();
    },
    offerAgain,
    use(next: { homeName: string; passkeys: BringPasskeys }) {
      ({ homeName, passkeys } = next);
    },
    start: (input: BringStart) => start(input),
    later,
    async putOffersAway(whombat: BringKept): Promise<void> {
      const { offer } = state;
      if (!offer) return;
      put({ offer: null });
      await keep(whombat, [...new Set(offer.items.map((i) => i.connection))]).catch(() => {});
    },
    async touch(): Promise<boolean> {
      if (state.phase !== 'touch' || state.prompt || !pending) return false;
      if (pending.yes && now() < pending.yes.ends) return (await prompt()) && go();
      return ask();
    },
    cancel,
    undo: takeBack,
    async undoAll(keys?: readonly string[]): Promise<void> {
      const rows = state.rows.filter((r) => r.undo && (!keys || keys.includes(r.item.key)));
      for (const r of rows.reverse()) await takeBack(r.item.key);
    },
    clear(keys?: readonly string[]) {
      const goes = (r: BringRow) => !STILL_GOING.has(r.is) && (!keys || keys.includes(r.item.key));
      for (const r of state.rows) if (goes(r)) undoing.delete(r.item.key);
      const rows = state.rows.filter((r) => !goes(r));
      put({ rows, problem: null, ...(state.phase === 'done' && !rows.length && { phase: 'idle' }) });
    },
    async remember(whombat: BringKept, change: { handled?: readonly string[]; on?: boolean }) {
      await keep(whombat, change.handled ?? [], change.on);
    },
  };

  function cancel(): false {
    return state.phase === 'asking' || state.phase === 'touch' ? giveUp(null) : false;
  }
}

const runs = new WeakMap<HomeConnection, BringRun>();
/** The one run of a Home box in this app, whichever page looks at it. */
export function bringRunFor(connection: HomeConnection): BringRun {
  let run = runs.get(connection);
  if (!run) {
    const app = homeConnectionApi(connection);
    const person = () => {
      const state = connection.state();
      return state.phase === 'open' ? state.you.person : null;
    };
    run = createBringRun({
      box: connection.box,
      app: () => app,
      person,
      // The page's own copy of the choice names a revision the box just replaced.
      remembered: () => {
        const who = person();
        if (who) homeAgentChoicesFor(connection).refresh(who);
      },
    });
    runs.set(connection, run);
  }
  return run;
}
