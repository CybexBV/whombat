/**
 * Home modes and who's home on a Whombat Home (Home API 2.8; docs/decisions/home.md), the part the web and the phone
 * share: whether the Home box speaks them, the mode card's words (the mode, since when and who or what set it) and the
 * list of who's home, with the person themselves first.
 */
import {
  HOME_MODE_MINOR,
  HOME_PRESENCE_MINOR,
  type HomeApiVersion,
  PLACE_MODES,
  type PlaceMode,
  type PlaceModeState,
  type PresenceOutput,
  type PresenceState,
} from '@whombat/home-api/v2';
import { type HomeViewOptions, homeSince } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_MODES_WORDS } from '../i18n/messages/homeModes';

type Api = Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;

/** Whether a Home box has home modes and the guests switch: Home API 2 from the minor that brought them. */
export function homeModesSpoken(api: Api): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_MODE_MINOR;
}

/** Whether a Home box has who's home (opt-in presence). */
export function homePresenceSpoken(api: Api): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_PRESENCE_MINOR;
}

export function homeModesWords(locale?: string | null) {
  return clientTree(locale, HOME_MODES_WORDS);
}

export interface HomeModeOption {
  mode: PlaceMode;
  label: string;
  current: boolean;
}

export interface HomeModeView {
  mode: PlaceMode;
  label: string;
  /** “Since 22:10, by Mara Okafor”. */
  line: string;
  guests: boolean;
  options: HomeModeOption[];
}

/** The mode card: the mode, since when and who or what set it, and the four modes to pick from. */
export function homeModeView(
  state: PlaceModeState,
  /** `person`: who is asking, so their own change reads “by you”. */
  o: HomeViewOptions & { person?: string | null } = {},
): HomeModeView {
  const w = homeModesWords(o.locale).mode;
  const when = homeSince(state.since, o);
  const by = state.by;
  const line =
    by === null
      ? w.since.replace('{when}', when)
      : by.who === 'person'
        ? o.person && by.person === o.person
          ? w.byYou.replace('{when}', when)
          : w.byPerson.replace('{when}', when).replace('{name}', by.name)
        : by.who === 'rule'
          ? w.byRule.replace('{when}', when).replace('{name}', by.name)
          : w.byPresence.replace('{when}', when);
  return {
    mode: state.mode,
    label: w.modes[state.mode],
    line,
    guests: state.guests,
    options: PLACE_MODES.map((mode) => ({ mode, label: w.modes[mode], current: mode === state.mode })),
  };
}

export interface HomePresenceRow {
  person: string;
  /** The name as the Home box writes it (for the face's initials). */
  name: string;
  /** The name to show, with “(you)” for the person themselves. */
  label: string;
  state: PresenceState;
  /** “Home since 08:10”; “Not known yet” before a first report. */
  line: string;
  you: boolean;
}

export interface HomePresenceView {
  /** Whether the person themselves shares. */
  sharing: boolean;
  /** Their own state while they share; null when they don't. */
  own: PresenceState | null;
  rows: HomePresenceRow[];
}

/** Who's home: the person themselves first, then home before away before not known, each by name. */
export function homePresenceView(
  out: PresenceOutput,
  o: HomeViewOptions & { person?: string | null } = {},
): HomePresenceView {
  const w = homeModesWords(o.locale).presence;
  const order: Record<PresenceState, number> = { home: 0, away: 1, unknown: 2 };
  const rows = out.people
    .map((p): HomePresenceRow => {
      const you = !!o.person && p.person === o.person;
      const state = w.states[p.state];
      return {
        person: p.person,
        name: p.name,
        label: you ? w.you.replace('{name}', p.name) : p.name,
        state: p.state,
        line:
          p.state === 'unknown' || p.since === null
            ? state
            : w.since.replace('{state}', state).replace('{when}', homeSince(p.since, o)),
        you,
      };
    })
    .sort(
      (a, b) =>
        Number(b.you) - Number(a.you) || order[a.state] - order[b.state] || a.name.localeCompare(b.name),
    );
  return {
    sharing: out.sharing,
    own: out.sharing ? (out.people.find((p) => p.person === o.person)?.state ?? 'unknown') : null,
    rows,
  };
}
