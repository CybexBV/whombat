/** People on a dashboard. Only the opt-in presence list supplies names and home/away states. */
import {
  APP_SENSOR_FRESH_SECONDS,
  type AppSensorShared,
  appSensorFresh,
  HOME_ARRIVAL_GRACE_MINUTES,
  type PresenceOutput,
  type PresencePlacesOutput,
  type SavedPlace,
} from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { type HomePresenceRow, homePresenceView } from './modes';

const GRACE_MS = HOME_ARRIVAL_GRACE_MINUTES * 60_000;

export interface DashPeopleRow extends HomePresenceRow {
  since: string | null;
  photo?: string;
  place?: SavedPlace;
  placeSince?: string;
  device?: string;
  placeUpdated?: string;
  /** On the way home: the saved place they left, and when. */
  left?: SavedPlace;
  leftAt?: string;
  /** About when their phone expects them home. An estimate never makes someone home. */
  expected?: string;
  /** A missing measurement is different from zero percent or a phone that isn't charging. */
  battery: number | null;
  charging: boolean | null;
}

export function dashPeopleAudience(
  recipients: readonly string[],
  people: readonly { person: string }[],
  person: string | null,
): boolean {
  return (
    !!person &&
    people.some((p) => p.person === person) &&
    recipients.every((id) => id !== person && people.some((p) => p.person === id))
  );
}

/** The Home box's clock, counted on from its last answer: the phone's own may be wrong. */
export interface DashPeopleClock {
  boxMs: number;
  startedAt: number;
}

export function dashPeopleNow(clock: DashPeopleClock | null, elapsed: number, fallback: number): number {
  return clock ? clock.boxMs + Math.max(0, elapsed - clock.startedAt) : fallback;
}

/** The next instant a battery reading or an expected arrival goes, even if the next read takes a while. */
export function dashPeopleExpiry(
  places: PresencePlacesOutput | null,
  phones: readonly AppSensorShared[],
  now: number,
): number | null {
  let next = Number.POSITIVE_INFINITY;
  for (const row of places?.people ?? []) {
    const end = row.expected ? Date.parse(row.expected) + GRACE_MS : 0;
    if (end > now) next = Math.min(next, end);
  }
  for (const phone of phones) {
    for (const r of phone.readings) {
      // The exact last millisecond is still fresh.
      if (r.fresh && appSensorFresh(r.at, now))
        next = Math.min(next, Date.parse(r.at) + APP_SENSOR_FRESH_SECONDS * 1000 + 1);
    }
  }
  return Number.isFinite(next) ? next : null;
}

/** Prefer the newest fresh level. Never combine one phone's percent with a different phone's charging state. */
function batteryOf(person: string, phones: readonly AppSensorShared[], now: number) {
  let battery: number | null = null;
  let charging: boolean | null = null;
  let newest = Number.NEGATIVE_INFINITY;
  for (const phone of phones) {
    if (phone.person !== person) continue;
    const fresh = phone.readings.filter((r) => r.fresh && appSensorFresh(r.at, now));
    const level = fresh.find((r) => r.sensor === 'battery_level');
    const charge = fresh.find((r) => r.sensor === 'battery_charging');
    if (level && (battery === null || Date.parse(level.at) > newest)) {
      newest = Date.parse(level.at);
      battery = level.percent;
      charging = charge?.charging ?? null;
    } else if (battery === null && charge && Date.parse(charge.at) > newest) {
      newest = Date.parse(charge.at);
      charging = charge.charging;
    }
  }
  return { battery, charging };
}

function placeOf(places: PresencePlacesOutput, person: string, now: number): Partial<DashPeopleRow> {
  const info = places.people.find((p) => p.person === person);
  if (!info) return {};
  const at = (id: string | undefined) => (id ? places.places.find((p) => p.id === id) : undefined);
  const place = at(info.place);
  // A trip is only about someone who is away. The presence list may already say they're home.
  const away = info.place === 'away';
  const expected = away && info.expected ? info.expected : undefined;
  // Once the time is long past, where they left says nothing about where they are.
  const lapsed = !!expected && Date.parse(expected) + GRACE_MS <= now;
  const left = away && !lapsed ? at(info.left) : undefined;
  return {
    ...(place && { place, placeSince: info.since }),
    ...(left && { left, leftAt: info.since }),
    ...(expected && !lapsed && { expected }),
    device: info.device,
    placeUpdated: info.updated,
  };
}

export function dashPeopleRows(
  presence: PresenceOutput,
  person: string | null,
  phones: readonly AppSensorShared[],
  places: PresencePlacesOutput | null,
  now: number,
  o: HomeViewOptions,
): DashPeopleRow[] {
  const { rows } = homePresenceView(presence, { ...o, person });
  return rows.map((row) => {
    const { left, leftAt, expected, ...at } = (
      places ? placeOf(places, row.person, now) : {}
    ) as Partial<DashPeopleRow>;
    return {
      ...row,
      since:
        row.state === 'unknown'
          ? null
          : (presence.people.find((p) => p.person === row.person)?.since ?? null),
      ...batteryOf(row.person, phones, now),
      ...at,
      ...(row.state === 'away' && { ...(left && { left, leftAt }), ...(expected && { expected }) }),
    };
  });
}
