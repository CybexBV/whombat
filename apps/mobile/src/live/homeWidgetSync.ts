/**
 * Keeps the phone's Home widget up to date while a Whombat Home box's pages are open (docs/decisions/home.md): reads the
 * person's favourites when the session opens, again when the Home box says they or its devices changed, and patches
 * their states from its live readings, then writes the snapshot the widget draws. A Home box that doesn't speak 2.8
 * gets no widget, and one that turned the person away or was removed takes its widget with it.
 *
 * A Home box at 2.13 gives the widget its own shared view instead (`targets.shared`): read when the session opens, again
 * when Home says its targets or the person changed and before the view expires; once it has expired with no new read,
 * the widget is written again without tiles. An iPhone build without a checked App Group writes nothing at all.
 *
 * And the other half: a tap on the widget opened the app with a link (`homeWidget.ts`); `runHomeWidgetTap` does what
 * that tile says in the person's own session with the Home box, then tells them in a short line how it went.
 */

import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import { homeAppErrorText, RoomReadError, readSharedTargets } from '@whombat/client/home-box-app';
import { mobileTranslator } from '../i18n/translate';
import {
  HOME_WIDGET_SHARED_REF,
  type HomeWidgetAnswer,
  type HomeWidgetFavourite,
  type HomeWidgetReading,
  type HomeWidgetSharedRead,
  homeWidgetCall,
  homeWidgetDoneText,
  homeWidgetRunOut,
  homeWidgetShared,
  homeWidgetSharedSnapshot,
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
/** What makes a 2.13 Home box's shared view read again. */
const SHARED_READ_AGAIN_ON = new Set(['targets', 'decisions', 'rooms', 'devices', 'you']);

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
  /** Whether this phone may write the widget at all (`homeWidgetWritable`); false writes and reads nothing. */
  writable?: boolean;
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
  // An iPhone build whose widget isn't checked yet: no snapshot is ever written for it.
  if (options.writable === false) return () => {};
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
  /** A 2.13 Home box's shared view, once read; the favourites stay null then. */
  let shared: HomeWidgetSharedRead | null = null;
  let lastWritten: string | null = null;
  let key: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let expiry: ReturnType<typeof setTimeout> | null = null;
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
  const speaksShared = (): boolean => {
    const state = connection.state();
    return state.phase === 'open' && homeWidgetShared(state.api);
  };

  const write = (): void => {
    if (stopped || (!rows && !shared)) return;
    const saved = readHomeWidgetSnapshot(store.saved());
    key = saved?.key ?? key ?? (options.newKey ?? newHomeWidgetKey)();
    const at = now();
    const snapshot = shared
      ? homeWidgetSharedSnapshot({
          box,
          boxName: active.boxName(),
          key,
          shared,
          locale: active.locale(),
          now: at,
        })
      : homeWidgetSnapshot({
          box,
          boxName: active.boxName(),
          key,
          rows: rows ?? [],
          locale: active.locale(),
          now: at,
        });
    // The shared view's time is when it was read, so a new read is a new snapshot; the favourites' time is not.
    const same = JSON.stringify(shared ? snapshot : { ...snapshot, updatedAt: 0 });
    if (same === lastWritten && saved?.box === box) return;
    lastWritten = same;
    const json = JSON.stringify(snapshot);
    enqueueStoreWrite(store, () => store.save(json));
  };

  /**
   * The shared view is read again a second before it expires while the session is open; when it can't be, the widget
   * is written again as it expires, without its tiles.
   */
  const untilExpiry = (): void => {
    if (expiry) clearTimeout(expiry);
    expiry = null;
    if (stopped || !shared) return;
    const left = Date.parse(shared.page.expires) - now();
    if (left <= 0) {
      write();
      return;
    }
    const open = speaksShared();
    expiry = setTimeout(
      () => {
        expiry = null;
        if (speaksShared()) void read();
        else untilExpiry();
      },
      open ? Math.min(60_000, Math.max(2_000, left - 1_000)) : left,
    );
  };

  const readShared = async (
    session: NonNullable<ReturnType<HomeWidgetConnection['session']>>,
  ): Promise<void> => {
    const mine = ++reads;
    try {
      const page = await readSharedTargets((after) =>
        session.call(
          'targets.shared',
          after ? { ref: HOME_WIDGET_SHARED_REF, after } : { ref: HOME_WIDGET_SHARED_REF },
        ),
      );
      if (stopped || mine !== reads) return;
      rows = null;
      shared = { page, receivedAt: now() };
      write();
    } catch (error) {
      if (stopped || mine !== reads) return;
      // Home took the view away or answered with an invalid shared projection: fail closed and clear the widget.
      if (
        (error instanceof HomeBoxV2Error && error.error.code === 'not_allowed') ||
        error instanceof RoomReadError
      )
        return forget();
      // Not now (the session dropped, say): the next open, change or the expiry reads again.
    }
    untilExpiry();
  };

  /**
   * After the pages close, the widget still empties when the shared view it shows expires, unless something else
   * (another read, a sign-out, another Home box) wrote it meanwhile.
   */
  const emptyAtExpiry = (last: HomeWidgetSharedRead): void => {
    const left = Date.parse(last.page.expires) - now();
    if (left <= 0) return;
    setTimeout(() => {
      const raw = store.saved();
      const saved = readHomeWidgetSnapshot(raw);
      if (saved?.box !== box || saved.updatedAt !== last.receivedAt) return;
      const json = homeWidgetRunOut(raw, now());
      if (json) enqueueStoreWrite(store, () => store.save(json));
    }, left);
  };

  const read = async (): Promise<void> => {
    if (stopped) return;
    if (speaksShared()) {
      const session = connection.session();
      if (session) await readShared(session);
      return;
    }
    if (!speaks()) return;
    const session = connection.session();
    if (!session) return;
    const mine = ++reads;
    try {
      const answer = (await session.call('favourites', {})) as { items: HomeWidgetFavourite[] };
      if (stopped || mine !== reads) return;
      shared = null;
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
    shared = null;
    if (expiry) clearTimeout(expiry);
    expiry = null;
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
    } else if (shared) {
      // Closed for now: the shared view can't be read again, so the widget empties as it expires.
      untilExpiry();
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
      const on = speaksShared() ? SHARED_READ_AGAIN_ON : READ_AGAIN_ON;
      if (message.what.some((w) => on.has(w))) soon();
    } else if (message.kind === 'control' && speaksShared()) {
      soon();
    }
  });
  const onRefresh = (which: string) => {
    if (which === box) soon();
  };
  refreshListeners.add(onRefresh);
  active.stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (expiry) clearTimeout(expiry);
    if (shared) emptyAtExpiry(shared);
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
      const answer = (await session.call(call, input)) as HomeWidgetAnswer | null;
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
