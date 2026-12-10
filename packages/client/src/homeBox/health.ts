/**
 * Whombat Home's device health as the apps show it (Home API 2.8): a small mark on a device's row while it isn't
 * responding or its battery is low, one plain line on its page, the Needs a look card on Rooms (not responding first,
 * then battery low) and the mark on a room's card. A device that is fine, or whose health the Home box can't tell,
 * shows nothing. Pure: the web and the phone read the same words.
 */
import type { DeviceHealth } from '@whombat/home-api';
import {
  type HealthCounts,
  type HealthIssueState,
  type HealthList,
  type HealthRow,
  HOME_HEALTH_MINOR,
  type HomeApiVersion,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_HEALTH_WORDS } from '../i18n/messages/homeHealth';
import { formatHomePercent, type HomeViewOptions, homeSince } from './when';

export type { DeviceHealth } from '@whombat/home-api';
export type { HealthCounts, HealthList, HealthRow } from '@whombat/home-api/v2';

/** Device health's words, in the page's language. */
export function homeHealthWords(locale?: string | null) {
  return clientTree(locale, HOME_HEALTH_WORDS);
}

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);

/** Whether a Home box says how its devices are: Home API 2 from the minor that brought it. */
export function homeHealthSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_HEALTH_MINOR;
}

/** What a device's row says of its health: only while it needs a look. */
export interface HomeHealthMark {
  state: HealthIssueState;
  /** “Not responding”, “Battery 12 %”. */
  label: string;
}

const needsLook = (state: string | undefined): state is HealthIssueState =>
  state === 'not_responding' || state === 'battery_low';

function batteryMark(battery: number | null, o: HomeViewOptions): string {
  const w = homeHealthWords(o.locale).mark;
  return battery === null ? w.batteryLow : fill(w.battery, { percent: formatHomePercent(battery, o.locale) });
}

/** The mark on a device's row; null while it is fine, unknown, or the Home box doesn't say (before 2.8). */
export function homeHealthMark(
  health: Pick<DeviceHealth, 'state' | 'battery'> | null | undefined,
  o: HomeViewOptions = {},
): HomeHealthMark | null {
  if (!health || !needsLook(health.state)) return null;
  if (health.state === 'not_responding')
    return { state: health.state, label: homeHealthWords(o.locale).mark.notResponding };
  return { state: health.state, label: batteryMark(health.battery, o) };
}

/** The line on a device's page. */
export interface HomeHealthLine {
  state: HealthIssueState;
  /** “Not responding since 12:15, last seen Thursday.”, “Battery low: 12 %.” */
  text: string;
  /** The Home box's own words for why, small after it; null when the line already says it (a battery's percent). */
  reason: string | null;
}

/** The plain line on a device's page while it needs a look; null otherwise. */
export function homeHealthLine(
  health: DeviceHealth | null | undefined,
  o: HomeViewOptions = {},
): HomeHealthLine | null {
  if (!health || !needsLook(health.state)) return null;
  const w = homeHealthWords(o.locale).page;
  if (health.state === 'not_responding') {
    const since = homeSince(health.since, o);
    const seen = health.lastSeen ? homeSince(health.lastSeen, o) : null;
    const text =
      seen && health.lastSeen !== health.since && seen !== since
        ? fill(w.notRespondingSeen, { since, seen })
        : fill(w.notResponding, { since });
    return { state: health.state, text, reason: health.reason };
  }
  if (health.battery === null) return { state: health.state, text: w.batteryLow, reason: health.reason };
  return {
    state: health.state,
    text: fill(w.battery, { percent: formatHomePercent(health.battery, o.locale) }),
    reason: null,
  };
}

/** Whether the overview's counts say any device needs a look. */
export function homeHealthNeedsLook(counts: HealthCounts | null | undefined): boolean {
  return !!counts && counts.notResponding + counts.batteryLow > 0;
}

/** Pages of `health` read so far, as one list: rows once each in the order they came, the last page's cursor. */
export function homeHealthPages(pages: readonly (HealthList | undefined)[]): HealthList | null {
  const first = pages[0];
  if (!first) return null;
  const read: HealthList[] = [];
  for (const page of pages) {
    if (!page) break;
    read.push(page);
  }
  const seen = new Set<string>();
  const rows = read.flatMap((p) => p.rows).filter((r) => !seen.has(r.device) && !!seen.add(r.device));
  return { ...first, rows, next: read[read.length - 1]?.next ?? null };
}

/** One device on the Needs a look card. */
export interface HomeHealthRowView {
  device: string;
  name: string;
  state: HealthIssueState;
  /** Its room's name, or “Not in a room”. */
  place: string;
  /** “Not responding since 12:15”, “Battery 12 %”. */
  detail: string;
  /** Everything the row says, for a screen reader. */
  spoken: string;
}

export interface HomeHealthCardView {
  title: string;
  /** “1 not responding · 2 with a low battery”. */
  sub: string;
  rows: HomeHealthRowView[];
}

/** Not responding first, then battery low; the Home box's order inside each. */
export function homeHealthOrder<T extends Pick<HealthRow, 'state'>>(rows: readonly T[]): T[] {
  return [
    ...rows.filter((r) => r.state === 'not_responding'),
    ...rows.filter((r) => r.state === 'battery_low'),
  ];
}

/** The Needs a look card from the overview's counts and the `health` rows read so far; null when nothing needs one. */
export function homeHealthCardView(
  counts: HealthCounts | null | undefined,
  list: Pick<HealthList, 'rows' | 'counts'> | null | undefined,
  o: HomeViewOptions = {},
): HomeHealthCardView | null {
  // The list's counts are newer than the overview's when both are read.
  const now = list?.counts ?? counts;
  if (!homeHealthNeedsLook(now)) return null;
  const w = homeHealthWords(o.locale);
  const c = now as HealthCounts;
  const sub = [
    c.notResponding > 0 ? w.card.notResponding(c.notResponding) : null,
    c.batteryLow > 0 ? w.card.batteryLow(c.batteryLow) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const rows = homeHealthOrder(list?.rows ?? []).map((r) => {
    const place = r.roomName ?? w.card.noRoom;
    const detail =
      r.state === 'not_responding'
        ? `${w.mark.notResponding} ${fill(w.card.since, { since: homeSince(r.since, o) })}`
        : batteryMark(r.battery, o);
    return {
      device: r.device,
      name: r.name,
      state: r.state,
      place,
      detail,
      spoken: [r.name, place, detail].join(', '),
    };
  });
  return { title: w.card.title, sub, rows };
}

/** How many devices need a look in each room, from the rows read so far. */
export function homeHealthRooms(
  rows: readonly Pick<HealthRow, 'room' | 'state'>[],
): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) if (r.room && needsLook(r.state)) out.set(r.room, (out.get(r.room) ?? 0) + 1);
  return out;
}

/** The mark on a room's card: “2 devices need a look”. */
export function homeHealthRoomLabel(count: number, o: HomeViewOptions = {}): string {
  return homeHealthWords(o.locale).room.look(count);
}
