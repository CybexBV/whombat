/**
 * Pure schedule, DST, restart/grace, dedupe and copy helpers for the opt-in Projects daily morning briefing.
 * No database, network or model calls.
 */
import {
  addDays,
  dayOf,
  instantsForLocal,
  offsetAt,
  type ProjectMorning,
  usableTimeZone,
} from '@whombat/core';
import { tpServer, tServer } from '../i18n/catalog';
import type { BriefingProjectRow, ProjectBriefingEntry } from './briefing';

export const MORNING_DAY_MS = 24 * 3_600_000;
/**
 * Catch-up window on the same local day after the chosen hour: absorbs restarts, updates and a DST fall-back
 * duplicate hour without firing a surprise briefing hours later after multi-day downtime.
 */
export const MORNING_GRACE_MS = 2 * 3_600_000;
/**
 * Maximum lookback from `lastCheckedAt`: covers a 25-hour DST fall-back day plus the restart grace window
 * without missing changes, while resetting to 24 hours after multi-day outages or being disabled.
 */
export const MORNING_MAX_LOOKBACK_MS = 28 * 3_600_000;
/** At most this many projects are listed individually in one morning briefing message. */
export const MORNING_MESSAGE_PROJECTS_MAX = 10;

export const DEFAULT_PROJECT_MORNING: ProjectMorning = {
  enabled: false,
  hour: 8,
  revision: 0,
};

export interface MorningScheduleState {
  enabled: boolean;
  hour: number;
  /** Raw `burrows.time_zone` stored alongside `nextAt`. */
  timeZone: string | null;
  nextAt: Date | null;
  lastDay: string | null;
  lastCheckedAt: Date | null;
}

export type MorningScheduleDecision =
  | { action: 'wait' }
  | { action: 'reschedule'; nextAt: Date; rawTimeZone: string; lastDay: string | null }
  | { action: 'run'; day: string; since: Date; nextAt: Date; rawTimeZone: string };

/**
 * The UTC instant of `hour:00` on local calendar day `YYYY-MM-DD` in `timeZone`.
 * - Fall-back repeated hour: returns the first occurrence (runs once).
 * - Spring-forward skipped hour: shifts by the pre-gap offset, landing at the end of the gap on the same day.
 */
export function scheduledInstantForDay(day: string, hour: number, timeZone: string): Date {
  const tz = usableTimeZone(timeZone);
  const [year, month, d] = day.split('-').map(Number) as [number, number, number];
  const local = { year, month, day: d, hour, minute: 0 };
  const found = instantsForLocal(local, tz);
  if (found[0] !== undefined) return new Date(found[0]);
  const guess = Date.UTC(year, month - 1, d, hour, 0);
  const before = offsetAt(guess - MORNING_DAY_MS, tz);
  return new Date(guess - before);
}

/**
 * The next scheduled briefing instant strictly after `now`, never on a local day already covered (`lastDay`).
 */
export function nextMorningAt(
  now: Date,
  hour: number,
  timeZone: string | null | undefined,
  lastDay: string | null,
): Date {
  const tz = usableTimeZone(timeZone);
  const today = dayOf(now, tz);
  const tomorrow = addDays(today, 1);
  if (lastDay !== today && lastDay !== tomorrow) {
    const todayAt = scheduledInstantForDay(today, hour, tz);
    if (todayAt.getTime() > now.getTime()) return todayAt;
  }
  const nextDay = lastDay === tomorrow ? addDays(tomorrow, 1) : tomorrow;
  return scheduledInstantForDay(nextDay, hour, tz);
}

/** Start of the briefing's shipped/failed window: continuous across normal/DST days, capped at 24 h on gaps. */
export function morningLookbackSince(now: Date, lastCheckedAt: Date | null): Date {
  if (lastCheckedAt) {
    const elapsed = now.getTime() - lastCheckedAt.getTime();
    if (elapsed > 0 && elapsed <= MORNING_MAX_LOOKBACK_MS) return lastCheckedAt;
  }
  return new Date(now.getTime() - MORNING_DAY_MS);
}

/**
 * Decides whether a burrow's morning briefing should wait, silently reschedule (timezone change or missed past
 * slot), or run now for `today`. Pure so restarts, DST transitions and multi-day gaps are deterministic.
 */
export function evaluateMorningSchedule(
  state: MorningScheduleState,
  now: Date,
  rawTimeZone: string | null | undefined,
): MorningScheduleDecision {
  if (!state.enabled) return { action: 'wait' };
  const storedZone = rawTimeZone ?? 'UTC';
  const tz = usableTimeZone(rawTimeZone);
  const zoneMatches = state.timeZone === storedZone;

  if (zoneMatches && state.nextAt !== null && state.nextAt.getTime() > now.getTime()) {
    return { action: 'wait' };
  }

  const today = dayOf(now, tz);
  const tomorrow = addDays(today, 1);
  const todayAt = scheduledInstantForDay(today, state.hour, tz);
  const afterToday = scheduledInstantForDay(
    state.lastDay === tomorrow ? addDays(tomorrow, 1) : tomorrow,
    state.hour,
    tz,
  );

  // Already handled today (or one day ahead after shifting west across the date line).
  if (state.lastDay === today || state.lastDay === tomorrow) {
    if (zoneMatches && state.nextAt?.getTime() === afterToday.getTime()) return { action: 'wait' };
    return { action: 'reschedule', nextAt: afterToday, rawTimeZone: storedZone, lastDay: state.lastDay };
  }

  // Already scheduled past today (for example, enabled after today's chosen hour had passed).
  if (state.nextAt !== null && dayOf(state.nextAt, tz) > today) {
    if (zoneMatches && state.nextAt.getTime() === afterToday.getTime()) return { action: 'wait' };
    return { action: 'reschedule', nextAt: afterToday, rawTimeZone: storedZone, lastDay: state.lastDay };
  }

  // Today's hour has not arrived yet: also collapses any older missed days cleanly to today's hour.
  if (now.getTime() < todayAt.getTime()) {
    if (zoneMatches && state.nextAt?.getTime() === todayAt.getTime()) return { action: 'wait' };
    return { action: 'reschedule', nextAt: todayAt, rawTimeZone: storedZone, lastDay: state.lastDay };
  }

  // Inside today's delivery / restart grace window.
  if (now.getTime() - todayAt.getTime() < MORNING_GRACE_MS) {
    return {
      action: 'run',
      day: today,
      since: morningLookbackSince(now, state.lastCheckedAt),
      nextAt: afterToday,
      rawTimeZone: storedZone,
    };
  }

  // Past today's grace window (box or Projects was off): advance to tomorrow without late or missed-day spam.
  return {
    action: 'reschedule',
    nextAt: afterToday,
    rawTimeZone: storedZone,
    lastDay: state.lastDay,
  };
}

export interface MorningDecisionInput {
  codeProjectId: string;
  inboxCount: number;
  inboxTitle: string | null;
  extra: Array<{ title: string; pausedAt: string | null }>;
}

export interface MorningProjectItem {
  codeProjectId: string;
  name: string;
  favorite: boolean;
  landed: number;
  beta: number;
  finished: number;
  failed: number;
  failedTitle: string | null;
  shippedTitle: string | null;
  decisions: number;
  decisionTitle: string | null;
}

const normalizeTitle = (raw: string): string => raw.replace(/\s+/g, ' ').trim().slice(0, 160).toLowerCase();

/**
 * Merges shipped/failed updates with currently open decisions per project, drops quiet projects, avoids
 * double-counting a job that just failed in `(since, now]` as an extra decision, and sorts most urgent first.
 */
export function mergeMorningItems(
  projects: readonly Pick<BriefingProjectRow, 'id' | 'name' | 'favoriteAt'>[],
  updates: readonly ProjectBriefingEntry[],
  decisions: readonly MorningDecisionInput[],
  since: Date,
  now: Date,
): MorningProjectItem[] {
  const byUpdate = new Map(updates.map((u) => [u.codeProjectId, u]));
  const byDecision = new Map(decisions.map((d) => [d.codeProjectId, d]));
  const items: MorningProjectItem[] = [];

  for (const project of projects) {
    const u = byUpdate.get(project.id);
    const d = byDecision.get(project.id);
    const failedSet = new Set((u?.failedTitles ?? []).map(normalizeTitle));
    const extra = (d?.extra ?? []).filter((e) => {
      if (!e.pausedAt || !failedSet.size) return true;
      const pausedMs = Date.parse(e.pausedAt);
      const inWindow = Number.isFinite(pausedMs) && pausedMs > since.getTime() && pausedMs <= now.getTime();
      return !(inWindow && failedSet.has(normalizeTitle(e.title)));
    });
    const decisionCount = (d?.inboxCount ?? 0) + extra.length;
    const landed = u?.landed ?? 0;
    const beta = u?.beta ?? 0;
    const finished = u?.finished ?? 0;
    const failed = u?.failed ?? 0;
    if (!landed && !beta && !finished && !failed && !decisionCount) continue;
    items.push({
      codeProjectId: project.id,
      name: project.name,
      favorite: project.favoriteAt !== null,
      landed,
      beta,
      finished,
      failed,
      failedTitle: u?.failedTitle ?? null,
      shippedTitle: u?.shippedTitle ?? null,
      decisions: decisionCount,
      decisionTitle: d?.inboxTitle ?? extra[0]?.title ?? null,
    });
  }

  return items.sort(
    (a, b) =>
      b.failed - a.failed ||
      b.decisions - a.decisions ||
      b.beta - a.beta ||
      b.landed - a.landed ||
      b.finished - a.finished ||
      Number(b.favorite) - Number(a.favorite) ||
      a.name.localeCompare(b.name),
  );
}

function cleanSnippet(raw: string | null | undefined, max = 80): string | null {
  if (!raw) return null;
  const flat = raw.replace(/\s+/g, ' ').trim().replace(/\.+$/, '').trim();
  if (!flat) return null;
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

function cleanProjectName(raw: string): string {
  const flat = raw.replace(/\s+/g, ' ').trim();
  if (!flat) return 'Project';
  return flat.length <= 80 ? flat : `${flat.slice(0, 79).trimEnd()}…`;
}

/**
 * Formats the concise daily Projects briefing in the owner's locale (`en` or `nl`).
 * Returns `null` on quiet days so the scheduler skips posting.
 */
export function formatMorningBriefing(
  items: readonly MorningProjectItem[],
  locale: string | null | undefined,
): string | null {
  if (!items.length) return null;
  const lines = [tServer(locale, 'codeProjects.morning.intro')];
  for (const item of items.slice(0, MORNING_MESSAGE_PROJECTS_MAX)) {
    const parts: string[] = [];
    if (item.failed > 0) {
      const title = item.failed === 1 ? cleanSnippet(item.failedTitle) : null;
      parts.push(
        title
          ? tServer(locale, 'codeProjects.morning.failedOne', { title })
          : tpServer(locale, 'codeProjects.morning.failed', item.failed),
      );
    }
    const shippedParts: string[] = [];
    const singleShippedKind =
      Number(item.landed > 0) + Number(item.beta > 0) + Number(item.finished > 0) === 1;
    const shippedTitle = singleShippedKind ? cleanSnippet(item.shippedTitle) : null;
    if (item.landed > 0) {
      shippedParts.push(
        item.landed === 1 && shippedTitle
          ? tServer(locale, 'codeProjects.morning.landedOne', { title: shippedTitle })
          : tpServer(locale, 'codeProjects.morning.landed', item.landed),
      );
    }
    if (item.beta > 0) {
      shippedParts.push(
        item.beta === 1 && shippedTitle
          ? tServer(locale, 'codeProjects.morning.betaOne', { title: shippedTitle })
          : tpServer(locale, 'codeProjects.morning.beta', item.beta),
      );
    }
    if (item.finished > 0) {
      shippedParts.push(
        item.finished === 1 && shippedTitle
          ? tServer(locale, 'codeProjects.morning.finishedOne', { title: shippedTitle })
          : tpServer(locale, 'codeProjects.morning.finished', item.finished),
      );
    }
    if (shippedParts.length) parts.push(shippedParts.join(', '));
    if (item.decisions > 0) {
      const title = item.decisions === 1 ? cleanSnippet(item.decisionTitle) : null;
      parts.push(
        title
          ? tServer(locale, 'codeProjects.morning.decisionOne', { title })
          : tpServer(locale, 'codeProjects.morning.decisions', item.decisions),
      );
    }
    if (!parts.length) continue;
    lines.push(
      tServer(locale, 'codeProjects.morning.projectLine', {
        name: cleanProjectName(item.name),
        summary: parts.join('; '),
      }),
    );
  }
  if (lines.length === 1) return null;
  const remaining = items.length - MORNING_MESSAGE_PROJECTS_MAX;
  if (remaining > 0) lines.push(tpServer(locale, 'codeProjects.morning.moreProjects', remaining));
  return lines.join('\n');
}
