/**
 * Keeps the phone's Home widget up to date while a Whombat Home box's pages are open (docs/decisions/home.md): reads the
 * person's favourites when the session opens, again when the Home box says they or its devices changed, and patches
 * their states from its live readings, then writes the snapshot the widget draws. A Home box that doesn't speak 2.8
 * gets no widget, and one that turned the person away or was removed takes its widget with it.
 *
 * And the other half: a tap on the widget opened the app with a link (`homeWidget.ts`); `runHomeWidgetTap` does what
 * that tile says in the person's own session with the Home box, then tells them in a short line how it went.
 */

import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import { homeAppErrorText } from '@whombat/client/home-box-app';
import { mobileTranslator } from '../i18n/translate';
import {
  type HomeWidgetFavourite,
  type HomeWidgetReading,
  homeWidgetCall,
  homeWidgetDoneText,
  homeWidgetSnapshot,
  homeWidgetSpeaks,
  homeWidgetTapOf,
  homeWidgetWithValues,
  newHomeWidgetKey,
  parseHomeWidgetTap,
  readHomeWidgetSnapshot,
} from './homeWidget';

/** What the sync and the taps read of a Home box's connection (`HomeConnection`). */
export interface HomeWidgetConnection {
  state():
    | { phase: 'open'; api: { major: number; minor: number } }
    | { phase: 'refused' }
    | { phase: 'closed'; why: string }
    | { phase: 'connecting' };
  subscribe(listener: () => void): () => void;
  session(): {
    // biome-ignore lint/suspicious/noExplicitAny: the Home API's own call types live in the client; the widget passes them through
    call(call: any, input: any): Promise<any>;
  } | null;
  onLive(listener: (event: HomeWidgetLiveEvent) => void): () => void;
}

export type HomeWidgetLiveEvent =
  | {
      type: 'message';
      message:
        | { kind: 'values'; changes: readonly { value: string; reading: HomeWidgetReading | null }[] }
        | { kind: 'changed'; what: readonly string[] }
        | { kind: string };
    }
  | { type: 'read_again' };

/** Where the snapshot is kept for the widget (`WhombatLive`). */
export interface HomeWidgetStore {
  save(json: string): Promise<void>;
  clear(box: string): Promise<void>;
  saved(): string | null;
}

/** What makes the Home box read the favourites again. */
const READ_AGAIN_ON = new Set(['favourites', 'devices', 'rooms', 'scenes', 'you']);

const refreshListeners = new Set<(box: string) => void>();

/** Read the favourites again now (after a tap on the widget changed something). */
export function refreshHomeWidget(box: string): void {
  for (const listener of [...refreshListeners]) listener(box);
}

export interface HomeWidgetSyncOptions {
  box: string;
  connection: HomeWidgetConnection;
  boxName: () => string;
  locale: () => string | null;
  store: HomeWidgetStore;
  now?: () => number;
  newKey?: () => string;
  /** How long to gather changes before reading again. */
  settleMs?: number;
}

interface ActiveSync {
  box: string;
  store: HomeWidgetStore;
  refs: number;
  boxName: () => string;
  locale: () => string | null;
  stop: () => void;
}

/** Stacked Home screens sharing one connection share one foreground widget writer. */
const activeByConnection = new WeakMap<HomeWidgetConnection, ActiveSync>();
/** Per-store serial write chain so snapshots and clears never overtake each other. */
const storeInFlight = new WeakMap<HomeWidgetStore, Promise<void>>();

function enqueueStoreWrite(store: HomeWidgetStore, work: () => Promise<void>): void {
  const prev = storeInFlight.get(store);
  const run = prev
    ? prev.then(work, work)
    : (() => {
        try {
          return work();
        } catch (err) {
          return Promise.reject(err);
        }
      })();
  const settled = run
    .catch(() => {})
    .finally(() => {
      if (storeInFlight.get(store) === settled) storeInFlight.delete(store);
    });
  storeInFlight.set(store, settled);
}

/** Starts keeping the widget up to date for one Home box; returns the stop. */
export function startHomeWidgetSync(options: HomeWidgetSyncOptions): () => void {
  const { box, connection, store } = options;
  const existing = activeByConnection.get(connection);
  if (existing && existing.box === box && existing.store === store) {
    existing.refs += 1;
    existing.boxName = options.boxName;
    existing.locale = options.locale;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      existing.refs -= 1;
      if (existing.refs === 0) {
        activeByConnection.delete(connection);
        existing.stop();
      }
    };
  }

  const now = options.now ?? Date.now;
  const settleMs = options.settleMs ?? 400;
  let rows: readonly HomeWidgetFavourite[] | null = null;
  let lastWritten: string | null = null;
  let key: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reads = 0;
  let stopped = false;

  const active: ActiveSync = {
    box,
    store,
    refs: 1,
    boxName: options.boxName,
    locale: options.locale,
    stop: () => {},
  };

  const speaks = (): boolean => {
    const state = connection.state();
    return state.phase === 'open' && homeWidgetSpeaks(state.api);
  };

  const write = (): void => {
    if (stopped || !rows) return;
    const saved = readHomeWidgetSnapshot(store.saved());
    key = saved?.key ?? key ?? (options.newKey ?? newHomeWidgetKey)();
    const snapshot = homeWidgetSnapshot({
      box,
      boxName: active.boxName(),
      key,
      rows,
      locale: active.locale(),
      now: now(),
    });
    const same = JSON.stringify({ ...snapshot, updatedAt: 0 });
    if (same === lastWritten && saved?.box === box) return;
    lastWritten = same;
    const json = JSON.stringify(snapshot);
    enqueueStoreWrite(store, () => store.save(json));
  };

  const read = async (): Promise<void> => {
    if (stopped || !speaks()) return;
    const session = connection.session();
    if (!session) return;
    const mine = ++reads;
    try {
      const answer = (await session.call('favourites', {})) as { items: HomeWidgetFavourite[] };
      if (stopped || mine !== reads) return;
      rows = answer.items;
      write();
    } catch {
      // Not now (the session dropped, say): the next open or change reads again.
    }
  };

  const soon = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void read();
    }, settleMs);
  };

  const forget = (): void => {
    rows = null;
    lastWritten = null;
    enqueueStoreWrite(store, () => store.clear(box));
  };

  const onState = (): void => {
    const state = connection.state();
    if (state.phase === 'open') {
      if (homeWidgetSpeaks(state.api)) void read();
      else forget();
    } else if (state.phase === 'refused' || (state.phase === 'closed' && state.why === 'removed')) {
      forget();
    }
  };

  const offState = connection.subscribe(onState);
  const offLive = connection.onLive((event) => {
    if (event.type === 'read_again') return soon();
    const message = event.message;
    if (message.kind === 'values' && 'changes' in message && rows) {
      const next = homeWidgetWithValues(rows, message.changes);
      if (next !== rows) {
        rows = next;
        write();
      }
    } else if (message.kind === 'changed' && 'what' in message) {
      if (message.what.some((w) => READ_AGAIN_ON.has(w))) soon();
    }
  });
  const onRefresh = (which: string) => {
    if (which === box) soon();
  };
  refreshListeners.add(onRefresh);
  active.stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    offState();
    offLive();
    refreshListeners.delete(onRefresh);
  };
  activeByConnection.set(connection, active);
  onState();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    active.refs -= 1;
    if (active.refs === 0) {
      if (activeByConnection.get(connection) === active) activeByConnection.delete(connection);
      active.stop();
    }
  };
}

/**
 * The Home box the saved widget shows when this phone no longer has it (removed here, or elsewhere in the app): its
 * widget goes with it. Null when the widget shows nothing or a Home box the phone still has.
 */
export function homeWidgetLeftBehind(saved: string | null, own: readonly { box: string }[]): string | null {
  const snapshot = readHomeWidgetSnapshot(saved);
  if (!snapshot) return null;
  return own.some((b) => b.box === snapshot.box) ? null : snapshot.box;
}

export interface HomeWidgetTapDeps {
  /** The snapshot the app saved for the widget. */
  saved(): string | null;
  /** The Home box's connection, shared with its pages while they are open; `release` when done. */
  hold(box: string): { connection: HomeWidgetConnection; release(): void };
  locale(): string | null;
  /** Says how it went, in one short line. */
  say(text: string): void;
  /** A new request id for the call. */
  request(): string;
  /** How long to wait for the session to open. */
  openWithinMs?: number;
  now?: () => Date;
}

/** Waits until the connection is open, turned away, or the time is up. */
function whenOpen(connection: HomeWidgetConnection, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    let off: () => void = () => {};
    const finish = (open: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      off();
      resolve(open);
    };
    const check = () => {
      const phase = connection.state().phase;
      if (phase === 'open') finish(true);
      else if (phase === 'refused') finish(false);
    };
    const timer = setTimeout(() => finish(false), ms);
    off = connection.subscribe(check);
    check();
  });
}

/**
 * Does what a widget tap's link says, in the person's own session: `ignored` when the link isn't a tap of this phone's
 * widget (it only opens the Home box's page), `done` or `failed` otherwise.
 */
export async function runHomeWidgetTap(
  url: string | null | undefined,
  deps: HomeWidgetTapDeps,
): Promise<'ignored' | 'done' | 'failed'> {
  const tap = parseHomeWidgetTap(url);
  if (!tap) return 'ignored';
  const tile = homeWidgetTapOf(readHomeWidgetSnapshot(deps.saved()), tap);
  if (!tile?.act) return 'ignored';
  const locale = deps.locale();
  const now = deps.now ?? (() => new Date());
  const held = deps.hold(tap.box);
  try {
    const open = await whenOpen(held.connection, deps.openWithinMs ?? 20_000);
    const state = held.connection.state();
    const session = held.connection.session();
    if (!open || state.phase !== 'open' || !session) {
      deps.say(
        homeAppErrorText(new HomeBoxV2Error({ code: 'unreachable', since: now().toISOString() }), { locale }),
      );
      return 'failed';
    }
    if (!homeWidgetSpeaks(state.api)) {
      deps.say(mobileTranslator(locale).t('homeWidget.older'));
      return 'failed';
    }
    const { call, input } = homeWidgetCall(tile.act, deps.request());
    try {
      const answer = (await session.call(call, input)) as { failed?: readonly unknown[] } | null;
      deps.say(homeWidgetDoneText(tile, answer, locale));
      return 'done';
    } catch (error) {
      const code = error instanceof HomeBoxV2Error ? error.error.code : null;
      deps.say(
        code === 'not_found'
          ? mobileTranslator(locale).t('homeWidget.gone')
          : homeAppErrorText(error, { locale }),
      );
      return 'failed';
    } finally {
      refreshHomeWidget(tap.box);
    }
  } finally {
    held.release();
  }
}
