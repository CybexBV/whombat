/**
 * The made-up Home box's home modes and who's home (Home API 2.8), for fixture mode, the phone's demo and tests: the
 * home starts in Home mode, set by who's home an hour ago, without guests; Mara and Teo share whether they're home
 * (Mara home, Teo away), Ines doesn't. Whoever asks may set the mode or the guests switch, report their own home or
 * away and turn their own sharing on or off, as a real Home box allows; turning sharing off forgets their state at
 * once. Each change says `changed` with `mode` or `presence`, as the Home box does. Times follow the fake's clock.
 */
import { sha256Hex } from '@whombat/core/audit';
import type {
  HomeError,
  HomeLiveMessage,
  ModeSetBy,
  PlaceMode,
  PlaceModeState,
  PlacePreferences,
  PresenceLocation,
  PresenceOutput,
  PresencePerson,
  PresencePlacesOutput,
  PresenceState,
} from '@whombat/home-api/v2';
import {
  HOME_API,
  HOME_PLACES_MINOR,
  HOME_PRESENCE_LOCATION_MINOR,
  PresenceInputsSetInput,
  PresenceLocationInput,
  PresencePlacesInput,
} from '@whombat/home-api/v2';
import { demoInputs } from '../homeBoxApp/fakeIncidents';

export type FakeModesAnswer = { ok: true; output: unknown } | { ok: false; error: HomeError };

/** Who asks: a person on the Home box (a wall screen or an assistant may only read the mode). */
export interface FakeModesAsker {
  person: string;
  name: string;
  /** A screen or an assistant: it reads, never sets. */
  readOnly?: boolean;
}

export interface FakeHomeModes {
  /** Answers `mode`, `mode.set`, `presence`, `presence.report` and `presence.share.set`; undefined for any other. */
  answer(call: string, input: Record<string, unknown>, who: FakeModesAsker): FakeModesAnswer | undefined;
  forget(person: string): void;
  /** An automation sets the mode, as a rule's step would (for the demo and tests). */
  setByRule(mode: PlaceMode, rule: { rule: string; name: string }): void;
  /** The mode as it is now, for tests. */
  mode(): PlaceModeState;
}

export interface FakeHomeModesOptions {
  minor?: number;
  /** A made-up private pin for the family dashboard fixture. No device input. */
  samplePin?: boolean;
  /** Made-up places for the family dashboard fixture: whoever is away left School and is almost home. */
  samplePlaces?: boolean;
  now: () => Date;
  emit?: (message: HomeLiveMessage) => void;
  /** The people of the made-up home, and whether each starts sharing (and home or away). */
  people: { person: string; name: string; shares: PresenceState | null }[];
}

const MIN = 60_000;
const SCHOOL = 'pl_aaaaaaaaaaaaaaaa';

interface Shared {
  person: string;
  name: string;
  sharing: boolean;
  state: PresenceState;
  since: string | null;
}

export function createFakeHomeModes(options: FakeHomeModesOptions): FakeHomeModes {
  const { now } = options;
  const iso = (ms = 0) => new Date(now().getTime() + ms).toISOString();
  let state: PlaceModeState = { mode: 'home', guests: false, since: iso(-62 * MIN), by: { who: 'presence' } };
  const people: Shared[] = options.people.map((p, i) => ({
    person: p.person,
    name: p.name,
    sharing: p.shares !== null,
    state: p.shares ?? 'unknown',
    // Each one a while apart, so the list reads like a real day.
    since: p.shares === null || p.shares === 'unknown' ? null : iso(-(95 + i * 140) * MIN),
  }));
  const samplePreferences = new Map<string, PlacePreferences>();
  const sampleRecipients = new Map<string, string[]>();
  const checkIns = new Map<string, PresenceLocation & { recipients: string[] }>();
  function revoke(person: string) {
    sampleRecipients.delete(person);
    for (const [sender, ids] of sampleRecipients)
      sampleRecipients.set(
        sender,
        ids.filter((id) => id !== person),
      );
    checkIns.delete(person);
    for (const [sender, row] of checkIns) {
      row.recipients = row.recipients.filter((id) => id !== person);
      if (!row.recipients.length) checkIns.delete(sender);
    }
  }
  const inputs = new Map<string, ReturnType<typeof demoInputs>>();
  function forPerson(row: Shared) {
    let bound = inputs.get(row.person);
    if (!bound) {
      bound = demoInputs((kind) => `pi_${sha256Hex(row.person + kind).slice(0, 22)}`, row.sharing, iso);
      inputs.set(row.person, bound);
    }
    return bound;
  }
  const changed = (what: 'mode' | 'presence') => options.emit?.({ kind: 'changed', what: [what] });

  const set = (next: Partial<Pick<PlaceModeState, 'mode' | 'guests'>>, by: ModeSetBy) => {
    const mode = next.mode ?? state.mode;
    const guests = next.guests ?? state.guests;
    if (mode === state.mode && guests === state.guests) return;
    state = { mode, guests, since: iso(), by };
    changed('mode');
  };

  const own = (who: FakeModesAsker): Shared => {
    let row = people.find((p) => p.person === who.person);
    if (!row) {
      row = { person: who.person, name: who.name, sharing: false, state: 'unknown', since: null };
      people.push(row);
    }
    return row;
  };

  const samplePlaces = (who: FakeModesAsker) =>
    !who.readOnly && !!options.samplePlaces && (options.minor ?? HOME_API.minor) >= HOME_PLACES_MINOR;
  const placesRead = (who: FakeModesAsker): PresencePlacesOutput => ({
    now: iso(),
    revision: 1,
    canEdit: false,
    places: [
      { id: 'home', name: 'Home', icon: 'home', latitude: 52.375, longitude: 4.9, radiusM: 150 },
      { id: SCHOOL, name: 'School', icon: 'school', latitude: 52.39, longitude: 4.95, radiusM: 150 },
    ],
    settings: samplePreferences.get(who.person) ?? {
      sharing: true,
      history: false,
      device: false,
      arrival: true,
    },
    source: 'other',
    people: people
      .filter((p) => p.sharing && p.state !== 'unknown')
      .map((p) =>
        p.state === 'home'
          ? { person: p.person, place: 'home', since: p.since ?? iso() }
          : {
              person: p.person,
              place: 'away' as const,
              since: iso(-18 * MIN),
              left: SCHOOL,
              expected: iso(8 * MIN),
            },
      ),
    visits: [],
  });

  const presence = (who: FakeModesAsker): PresenceOutput => ({
    ...(!who.readOnly &&
      (options.minor ?? HOME_API.minor) >= HOME_PRESENCE_LOCATION_MINOR && { location: true as const }),
    ...(!who.readOnly &&
      options.samplePin &&
      (options.minor ?? HOME_API.minor) >= HOME_PRESENCE_LOCATION_MINOR && { liveLocation: true as const }),
    ...(samplePlaces(who) && { places: true as const }),
    sharing: people.find((p) => p.person === who.person)?.sharing ?? false,
    people: people
      .filter((p) => p.sharing)
      .map((p): PresencePerson => ({ person: p.person, name: p.name, state: p.state, since: p.since })),
  });

  const notAllowed: FakeModesAnswer = {
    ok: false,
    error: { code: 'not_allowed', need: 'member' } as HomeError,
  };

  return {
    answer(call, input, who) {
      switch (call) {
        case 'mode':
          return { ok: true, output: state };
        case 'mode.set': {
          if (who.readOnly) return notAllowed;
          set(
            {
              ...(typeof input.mode === 'string' && { mode: input.mode as PlaceMode }),
              ...(typeof input.guests === 'boolean' && { guests: input.guests }),
            },
            { who: 'person', person: who.person, name: who.name },
          );
          return { ok: true, output: state };
        }
        case 'presence':
          return { ok: true, output: presence(who) };
        case 'presence.live': {
          if (!presence(who).liveLocation || (input.action !== 'read' && input.action !== 'share'))
            return notAllowed;
          if (input.action === 'share') {
            const ids = input.recipients;
            if (
              !Array.isArray(ids) ||
              !own(who).sharing ||
              ids.some((id) => id === who.person || !people.some((p) => p.person === id && p.sharing))
            )
              return notAllowed;
            sampleRecipients.set(who.person, [...ids]);
          }
          return {
            ok: true,
            output: {
              now: iso(),
              recipients: sampleRecipients.get(who.person) ?? [],
              locations: [
                {
                  person: who.person,
                  at: iso(-2 * MIN),
                  point: { latitude: 52.375, longitude: 4.9, accuracyM: 18 },
                },
              ],
            },
          };
        }
        case 'presence.places': {
          if (!samplePlaces(who)) return notAllowed;
          const request = PresencePlacesInput.parse(input);
          if (request.action === 'settings') {
            samplePreferences.set(who.person, request.settings);
            changed('presence');
          } else if (request.action !== 'read') return notAllowed;
          return { ok: true, output: placesRead(who) };
        }
        case 'presence.photo':
          return samplePlaces(who) ? { ok: true, output: { jpeg: null } } : notAllowed;
        case 'presence.location': {
          if (who.readOnly) return notAllowed;
          const request = PresenceLocationInput.parse(input);
          const at = iso();
          for (const [id, row] of checkIns) {
            if (Date.parse(row.expiresAt) <= Date.parse(at) || Date.parse(at) < Date.parse(row.at))
              checkIns.delete(id);
          }
          const sharing = (id: string) => people.some((p) => p.person === id && p.sharing);
          if (request.action === 'clear') checkIns.delete(who.person);
          if (request.action === 'set') {
            const { recipients, durationMinutes, place, point, etaMinutes } = request;
            if (!sharing(who.person) || recipients.includes(who.person) || !recipients.every(sharing))
              return notAllowed;
            checkIns.set(who.person, {
              person: who.person,
              at,
              expiresAt: new Date(Date.parse(at) + durationMinutes * MIN).toISOString(),
              recipients,
              ...(place && { place }),
              ...(point && { point }),
              ...(etaMinutes && { etaMinutes }),
            });
          }
          const locations: PresenceLocation[] = [];
          if (sharing(who.person)) {
            for (const { recipients, ...row } of checkIns.values()) {
              if (row.person === who.person) locations.push({ ...row, recipients: [...recipients] });
              else if (recipients.includes(who.person)) locations.push(row);
            }
          }
          return { ok: true, output: { now: at, locations } };
        }
        case 'presence.inputs':
        case 'presence.inputs.set': {
          if (who.readOnly) return notAllowed;
          const bound = forPerson(own(who));
          return {
            ok: true,
            output:
              call === 'presence.inputs'
                ? bound.read()
                : bound.set(PresenceInputsSetInput.parse(input), () => changed('presence')),
          };
        }
        case 'presence.report': {
          if (who.readOnly) return notAllowed;
          const row = own(who);
          // While the person doesn't share, the Home box keeps nothing of a report.
          if (!row.sharing) return { ok: true, output: { sharing: false, state: 'unknown', since: null } };
          const at = input.at === 'away' ? 'away' : 'home';
          if (row.state !== at) {
            row.state = at;
            row.since = iso();
            changed('presence');
          }
          return { ok: true, output: { sharing: true, state: row.state, since: row.since } };
        }
        case 'presence.share.set': {
          if (who.readOnly) return notAllowed;
          const row = own(who);
          const sharing = input.sharing === true;
          if (row.sharing !== sharing) {
            if (!sharing) revoke(who.person);
            forPerson(row).share(sharing);
            row.sharing = sharing;
            // Turning it on starts unknown until the first report; off forgets at once.
            row.state = 'unknown';
            row.since = null;
            changed('presence');
          }
          return { ok: true, output: { sharing: row.sharing, state: row.state, since: row.since } };
        }
        default:
          return undefined;
      }
    },
    forget(person) {
      const index = people.findIndex((row) => row.person === person);
      if (index !== -1) people.splice(index, 1);
      inputs.delete(person);
      revoke(person);
    },
    setByRule(mode, rule) {
      set({ mode }, { who: 'rule', rule: rule.rule as never, name: rule.name });
    },
    mode: () => state,
  };
}
