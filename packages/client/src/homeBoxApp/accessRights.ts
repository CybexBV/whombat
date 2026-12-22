/** Who may open a gate, garage door or lock (Home API 2.55): a row per person and per screen, and what a choice sends. */
import { formatLocaleOf } from '@whombat/core/i18n';
import type { AccessRights, AccessRightsSetInput, AccessScreenRight } from '@whombat/home-api/v2';
import { type HomeViewOptions, homeSince } from '../homeBox/when';
import { homeAccessWords } from './accessView';
import { fillWords } from './words';

export type { AccessRights, AccessScreenRight } from '@whombat/home-api/v2';

export type AccessFrom = 'no' | 'home' | 'anywhere';
export const ACCESS_FROMS: readonly AccessFrom[] = ['no', 'home', 'anywhere'];
/** How long a right may last, as the page offers it; null: for good. */
export const ACCESS_DAYS = [null, 1, 7, 30, 365] as const;
export type AccessDays = (typeof ACCESS_DAYS)[number];

export interface AccessPersonRow {
  person: string;
  name: string;
  role: AccessRights['people'][number]['role'];
  /** What holds now: an ended right is none. */
  from: AccessFrom;
  /** “Until 24 December”, or why it ended; null for good. */
  line: string | null;
  ended: boolean;
}

export interface AccessScreenRow {
  screen: string;
  name: string;
  right: AccessScreenRight;
  canHold: boolean;
}

/** A day ahead by its date: a weekday alone would read as the last one. */
function dayText(iso: string, o: HomeViewOptions): string {
  const now = (o.now ?? new Date()).getTime();
  if (Date.parse(iso) <= now) return homeSince(iso, o);
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(o.timeZone && { timeZone: o.timeZone }),
  }).format(new Date(iso));
}

export function accessPeopleRows(rights: AccessRights, o: HomeViewOptions): AccessPersonRow[] {
  const w = homeAccessWords(o.locale).rights;
  return rights.people.map((p) => {
    const until = p.right?.until ?? null;
    const line = p.ended
      ? p.ended === 'role'
        ? w.endedRole
        : p.ended === 'restore'
          ? w.endedRestore
          : until
            ? fillWords(w.ended, { when: dayText(until, o) })
            : null
      : until
        ? fillWords(w.until, { when: dayText(until, o) })
        : null;
    return {
      person: p.person,
      name: p.name,
      role: p.role,
      from: p.right && !p.ended ? p.right.from : 'no',
      line,
      ended: p.ended !== null,
    };
  });
}

export function accessScreenRows(rights: AccessRights, o: HomeViewOptions): AccessScreenRow[] {
  const w = homeAccessWords(o.locale).history.who;
  return rights.screens.map((s) => ({ ...s, name: s.name ?? w.aScreen }));
}

export function accessPersonSet(
  rights: Pick<AccessRights, 'revision' | 'device'>,
  person: string,
  from: AccessFrom,
  days: AccessDays,
): AccessRightsSetInput {
  return {
    revision: rights.revision,
    device: rights.device,
    set: { who: 'person', person, right: from === 'no' ? null : { from, days } },
  };
}

export function accessScreenSet(
  rights: Pick<AccessRights, 'revision' | 'device'>,
  screen: string,
  right: AccessScreenRight,
): AccessRightsSetInput {
  return { revision: rights.revision, device: rights.device, set: { who: 'screen', screen, right } };
}

export function accessDaysText(days: AccessDays, o: HomeViewOptions): string {
  const w = homeAccessWords(o.locale).rights;
  return days === null ? w.forGood : w.days[`d${days}`];
}

/** “Driveway gate: At home, until 24 December”; null when this person may not open it. */
export function accessPersonLine(
  rights: AccessRights,
  person: string,
  door: string,
  o: HomeViewOptions,
): string | null {
  const row = accessPeopleRows(rights, o).find((r) => r.person === person);
  if (!row || row.from === 'no') return null;
  const w = homeAccessWords(o.locale).rights;
  return `${door}: ${[w[row.from], row.line].filter(Boolean).join(' · ')}`;
}
