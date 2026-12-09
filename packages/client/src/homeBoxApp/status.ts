/**
 * What the Home screens read as the Home box's state (docs/decisions/home.md), from what the app knows itself: the Home
 * box from the person's list, and whether the person's sealed session with it is up. The screens show “Live” while it
 * is, and the last values “as of” when it dropped.
 */
import type { BoxStatus } from '@whombat/home-api';
import type { HomeBoxEntry } from '../homeBox/v2/boxes';
import type { HomeConnectionState } from './connection';
import { fillWords, homeBoxAppWords } from './words';

/** The Home box as the Home screens read `box.status`. */
export function homeBoxStatus(
  entry: Pick<HomeBoxEntry, 'box' | 'fingerprint' | 'you' | 'name'>,
  state: HomeConnectionState,
  options: { openedAt: string | null; version?: string | null; now?: () => Date } = { openedAt: null },
): BoxStatus {
  const now = options.now ?? (() => new Date());
  const connected = state.phase === 'open';
  const since = connected
    ? (options.openedAt ?? now().toISOString())
    : state.phase === 'closed'
      ? state.since
      : (options.openedAt ?? now().toISOString());
  const you = state.phase === 'open' ? state.you : entry.you;
  return {
    paired: true,
    homeBox: {
      key: entry.box as never,
      fingerprint: entry.fingerprint as never,
      version: (options.version ?? null) as never,
      api: null,
    },
    pairedAt: since,
    pairedBy: you?.name ?? entry.name ?? '',
    link: { state: connected ? 'connected' : 'unreachable', since },
    // Home API 2 has control from its start, as 1.2: a shared Home box switches, unless its owner paused it.
    mode: 'switching',
  } as BoxStatus;
}

/** Every state but a refused device: it belongs, only the way there is in question. */
const BELONGS = { notYours: false, detail: null } as const;

export interface HomeConnectionView {
  tone: 'ok' | 'wait' | 'warn' | 'bad';
  /** One line for the top of the Home box's pages. */
  line: string;
  /** Whether a Try again button helps. */
  retry: boolean;
  /** The pages can show what they read (open, or dropped after it was open). */
  readable: boolean;
  /**
   * The Home box doesn't know this device: it isn't one of the person's ways in yet. Trying again can't change that,
   * so the pages show one state saying why and what to do (`detail`) instead of their tabs.
   */
  notYours: boolean;
  /** What to do about it, under the line; null when the line says enough. */
  detail: string | null;
}

/**
 * The connection in a line: connecting, through which Whombat, can't reach it (and trying again), or why the Home box
 * turned the person away. `viaName` names a Whombat of the person's by its device.
 */
export function homeConnectionView(
  state: HomeConnectionState,
  input: {
    home: string;
    viaName: (device: string) => string | null;
    hadOpen: boolean;
    /** How many ways the app has to try now: none means none of the person's Whombats reaches it. */
    ways: number;
    /** The app it runs in, so it names the device: this phone, or this browser. */
    app: 'phone' | 'web';
  },
  locale?: string | null,
): HomeConnectionView {
  const w = homeBoxAppWords(locale).session;
  const home = input.home;
  switch (state.phase) {
    case 'connecting':
      return {
        tone: 'wait',
        line: fillWords(w.connecting, { home }),
        retry: false,
        readable: input.hadOpen,
        ...BELONGS,
      };
    case 'open': {
      const reach = state.reach;
      const line =
        reach?.route === 'whombat'
          ? fillWords(w.throughWhombat, { whombat: input.viaName(reach.device) ?? home })
          : reach?.route === 'home_network'
            ? w.homeNetwork
            : reach?.route === 'own_link'
              ? w.ownLink
              : '';
      return { tone: 'ok', line, retry: false, readable: true, ...BELONGS };
    }
    case 'refused': {
      const r = state.refusal;
      if (r.reason === 'unknown_key')
        return {
          tone: 'bad',
          line: fillWords(w.notYours[input.app], { home }),
          retry: false,
          readable: false,
          notYours: true,
          detail: fillWords(w.notYoursDo[input.app], { home }),
        };
      const line =
        r.reason === 'waiting_approval'
          ? w.waitingApproval
          : r.reason === 'removed'
            ? fillWords(w.removed, { home })
            : r.reason === 'passkey'
              ? w.passkey
              : r.reason === 'full'
                ? fillWords(w.full, { home })
                : r.whoMustUpdate === 'whombat'
                  ? homeBoxAppWords(locale).errors.appUpdate
                  : homeBoxAppWords(locale).errors.homeBoxUpdate;
      return {
        tone: r.reason === 'waiting_approval' ? 'wait' : 'bad',
        line,
        retry: true,
        readable: false,
        ...BELONGS,
      };
    }
    case 'closed':
      if (state.why === 'removed')
        return {
          tone: 'bad',
          line: fillWords(w.removed, { home }),
          retry: false,
          readable: false,
          ...BELONGS,
        };
      return {
        tone: 'warn',
        line: fillWords(input.ways > 0 ? w.unreachable : w.noRoute, { home }),
        retry: true,
        readable: input.hadOpen,
        ...BELONGS,
      };
  }
}
