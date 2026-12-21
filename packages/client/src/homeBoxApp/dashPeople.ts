/** People on a dashboard. Only the opt-in presence list supplies names and home/away states. */
import {
  APP_SENSOR_FRESH_SECONDS,
  type AppSensorShared,
  appSensorFresh,
  type PresenceLocation,
  PresenceLocationInput,
  type PresenceLocationOutput,
  type PresenceOutput,
  type SavedPlace,
} from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { type HomePresenceRow, homePresenceView } from './modes';

type SetLocation = Extract<PresenceLocationInput, { action: 'set' }>;
export type DashPeopleDraft = Omit<SetLocation, 'action'>;

export interface DashPeopleLocation extends PresenceLocation {
  remainingMinutes: number;
  /** Zero once the estimate has passed. An estimate never makes someone home. */
  etaRemainingMinutes: number | null;
}

export interface DashPeopleRow extends HomePresenceRow {
  since: string | null;
  photo?: string;
  place?: SavedPlace;
  placeSince?: string;
  device?: string;
  placeUpdated?: string;
  /** A missing measurement is different from zero percent or a phone that isn't charging. */
  battery: number | null;
  charging: boolean | null;
  location: DashPeopleLocation | null;
}

/** Check the exact input both platforms will send, including the point's accuracy and the complete audience. */
export function dashPeopleSetInput(draft: DashPeopleDraft): SetLocation | null {
  const { place, ...fields } = draft;
  const trimmed = place?.trim();
  const parsed = PresenceLocationInput.safeParse({
    ...fields,
    action: 'set',
    ...(trimmed ? { place: trimmed } : {}),
  });
  return parsed.success && parsed.data.action === 'set' ? parsed.data : null;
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

export function dashPeopleCanShare(draft: DashPeopleDraft, rows: readonly DashPeopleRow[]): boolean {
  const input = dashPeopleSetInput(draft);
  return !!input && dashPeopleAudience(input.recipients, rows, rows.find((r) => r.you)?.person ?? null);
}

export interface DashPeopleRead {
  locations: PresenceLocation[];
  boxMs: number;
  startedAt: number;
}

export function dashPeopleNow(read: DashPeopleRead | null, elapsed: number, fallback: number): number {
  return read ? read.boxMs + Math.max(0, elapsed - read.startedAt) : fallback;
}

/** Count from the request so a slow answer or a clock correction can never extend a sharing. */
export function dashPeopleRead(
  out: PresenceLocationOutput,
  startedAt: number,
  previous: DashPeopleRead | null = null,
): DashPeopleRead {
  const answered = Date.parse(out.now);
  // The box clock can step back. Keep the earlier deadline only while an existing check-in survives.
  const continuing = previous?.locations.some((old) =>
    out.locations.some((row) => row.person === old.person && row.at === old.at),
  );
  const boxMs = continuing ? Math.max(answered, dashPeopleNow(previous, startedAt, answered)) : answered;
  return { locations: out.locations, startedAt, boxMs };
}

/** A check-in belongs only to a current sharing person. Only its sender can see its audience. */
export function dashPeopleCurrent(
  read: DashPeopleRead | null,
  presence: PresenceOutput | null,
  person: string | null,
  now: number,
): DashPeopleRead | null {
  if (!read || !presence?.sharing || !presence.people.some((p) => p.person === person)) return null;
  const locations = read.locations.filter(
    (row) =>
      Date.parse(row.at) <= now &&
      now < Date.parse(row.expiresAt) &&
      presence.people.some((p) => p.person === row.person) &&
      (!row.recipients ||
        (row.person === person && dashPeopleAudience(row.recipients, presence.people, person))),
  );
  return locations.length === read.locations.length ? read : { ...read, locations };
}

const MINUTE = 60_000;

/** The next instant to forget a check-in or a battery reading, even if the next read takes a while. */
export function dashPeopleExpiry(
  read: DashPeopleRead | null,
  phones: readonly AppSensorShared[],
  now: number,
): number | null {
  let next = Number.POSITIVE_INFINITY;
  for (const location of read?.locations ?? []) {
    const end = Date.parse(location.expiresAt);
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

function checkIn(location: PresenceLocation, now: number, home: boolean): DashPeopleLocation {
  const end = Date.parse(location.expiresAt);
  const at = Date.parse(location.at);
  return {
    ...location,
    remainingMinutes: Math.ceil((end - now) / MINUTE),
    etaRemainingMinutes:
      home || location.etaMinutes === undefined
        ? null
        : Math.max(0, Math.ceil((at + location.etaMinutes * MINUTE - now) / MINUTE)),
  };
}

export function dashPeopleRows(
  presence: PresenceOutput,
  person: string | null,
  phones: readonly AppSensorShared[],
  read: DashPeopleRead | null,
  now: number,
  o: HomeViewOptions,
): DashPeopleRow[] {
  const { rows } = homePresenceView(presence, { ...o, person });
  const current = dashPeopleCurrent(read, presence, person, now);
  return rows.map((row) => {
    const location = current?.locations.find((l) => l.person === row.person);
    return {
      ...row,
      since:
        row.state === 'unknown'
          ? null
          : (presence.people.find((p) => p.person === row.person)?.since ?? null),
      ...batteryOf(row.person, phones, now),
      location: location ? checkIn(location, now, row.state === 'home') : null,
    };
  });
}
