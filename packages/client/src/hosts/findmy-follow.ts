/**
 * Following one person in Find My, in words both apps share (docs/decisions/findmy-follow.md): what the open view says
 * about the picture it shows. It never says live: every line carries the time of Find My's own words and map, says when
 * nothing got newer, and turns the picture down once it is no longer of now. Pure; the hook is `findmy-follow-react.ts`.
 */
import { FIND_MY_FOLLOW_STALE_MS, type FindMyFollowMode, type HostFindMyFollow } from '@whombat/core/domain';
import { interpolate } from '@whombat/core/i18n';
import { formatClock } from '@whombat/core/text';
import { clientTree } from '../i18n/catalog';
import { HOSTS_FIND_MY_WORDS } from '../i18n/messages/connectionsHosts/findMy';
import { findMyProblem, findMySeenText, findMyWhereText } from './findmy';

/** “14:02:35”: seconds are the same in every zone. */
const clockSeconds = (at: string, timeZone: string) =>
  `${formatClock(at, timeZone)}:${String(new Date(at).getUTCSeconds()).padStart(2, '0')}`;

/** The last minute, in which the view offers to go on (ms). */
const LAST_MS = 60_000;

/** This long without anything newer in Find My is worth saying (ms). */
const SAME_MS = 60_000;

export interface FindMyFollowView {
  kind: 'opening' | 'following' | 'ended';
  title: string;
  /** Where Find My has them and how long ago it saw them there; null until it is known. */
  where: string | null;
  /** The picture's own line: when Find My's map was looked at and when following stops, or that it is of a while ago. */
  map: string | null;
  /** What to know besides: that nothing got newer, or why it ended and what Find My had meanwhile. */
  more: string[];
  /** The picture isn't of now. */
  old: boolean;
  /** Asking again gives more time, and there is little left. */
  canGoOn: boolean;
  /** It ended for a reason that Show exactly doesn't have. */
  offerExact: boolean;
}

export interface FindMyFollowInput {
  /** The person's name, as the list has it. */
  name: string;
  /** The Mac's name as the page shows it. */
  server: string;
  /** What following shows now, and what it showed last while it ran (its words and map go when it ends). */
  state: HostFindMyFollow | undefined;
  last: HostFindMyFollow | null;
  /** When the state came in and what time it is, by the app's clock (ms). */
  answeredAt: number;
  now: number;
  /** The box didn't answer the last ask. */
  lost: boolean;
  /** What Follow may do on this Mac. */
  mode: FindMyFollowMode | null | undefined;
  timeZone: string;
  locale?: string | null;
}

/** The view of someone being followed. */
export function findMyFollowView(input: FindMyFollowInput): FindMyFollowView {
  const { name, server, state, last, lost, timeZone, locale } = input;
  const w = clientTree(locale, HOSTS_FIND_MY_WORDS);
  const f = w.follow;
  // The box's own clock, moved on by what passed here since it answered: a phone's clock may be minutes off.
  const passed = Math.max(0, input.now - input.answeredAt);
  const now = state ? Date.parse(state.asOf) + passed : input.now;
  const clock = (at: string) => formatClock(at, timeZone);
  const exact = (at: string) => clockSeconds(at, timeZone);
  const ended = state?.state === 'ended' || state?.state === 'none';
  const shown = ended ? last : (state ?? null);
  const row = shown?.row ?? null;
  const where = row
    ? [findMyWhereText(row, locale), findMySeenText({ ...row, rowAt: row.at }, now, locale)]
        .filter(Boolean)
        .join(' · ')
    : null;
  const base = {
    title: interpolate(ended ? f.over : f.title, { name }),
    where,
    canGoOn: false,
    offerExact: false,
  };
  const map = shown?.map ?? null;

  if (ended && state) {
    const end = state.end;
    const more = [
      end
        ? endText(end.code)
        : // The box has nothing of it any more: it restarted, or this view was away for minutes.
          f.ends.none,
      ...(last?.map && end && end.code !== 'switched' ? [newsText(state.news.count, state.news.everyS)] : []),
    ];
    return {
      ...base,
      kind: 'ended',
      map: map ? interpolate(f.lastMap, { time: exact(map.at) }) : null,
      more,
      old: true,
      offerExact: end?.code === 'locked' && !map,
    };
  }

  if (!state || !map)
    return {
      ...base,
      kind: 'opening',
      map: interpolate(f.opening, { server }),
      more: [],
      old: false,
    };

  const quiet = now - Date.parse(map.at) > FIND_MY_FOLLOW_STALE_MS;
  const since = state.news.at ?? state.startedAt;
  return {
    ...base,
    kind: 'following',
    map:
      quiet || lost
        ? interpolate(lost ? f.lost : f.quiet, { time: exact(map.at) })
        : interpolate(f.mapAt, { time: exact(map.at), until: state.until ? clock(state.until) : '' }),
    more: since && now - Date.parse(since) >= SAME_MS ? [interpolate(f.same, { time: exact(since) })] : [],
    old: quiet || lost,
    canGoOn: state.more && !!state.until && Date.parse(state.until) - now <= LAST_MS,
  };

  function endText(code: NonNullable<HostFindMyFollow['end']>['code']): string {
    const end = state?.end;
    switch (code) {
      case 'failed':
        return findMyProblem(end?.problem?.code ?? 'failed', server, end?.problem?.message, locale);
      case 'locked':
        return interpolate(input.mode === 'unlocked' ? f.ends.lockedOnly : f.ends.locked, { server });
      default:
        return interpolate(f.ends[code], {
          name,
          server,
          other: state?.person?.name ?? '',
          time: end?.again ? clock(end.again) : '',
        });
    }
  }

  function newsText(count: number, everyS: number | null): string {
    if (count === 0) return f.news.none;
    return count === 1 || !everyS
      ? f.news.once
      : interpolate(f.news.times, { count, seconds: Math.round(everyS) });
  }
}

/** The words of following that aren't built from what it shows. */
export function findMyFollowWords(locale?: string | null) {
  const f = clientTree(locale, HOSTS_FIND_MY_WORDS).follow;
  return {
    note: f.note,
    more: f.more,
    stop: f.stop,
    again: f.again,
    alt: (name: string) => interpolate(f.alt, { name }),
  };
}
