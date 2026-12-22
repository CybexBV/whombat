/**
 * An automation's step that closes or locks a gate, garage door or lock, or opens a gate its owner allowed it to (Home
 * API 2.55): its words, and what the owner is asked before it may open one.
 */
import type { AccessAutomation, RuleBody, RuleDo } from '@whombat/home-api/v2';
import { HOME_ACCESS_MINOR } from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_ACCESS_WORDS } from '../i18n/messages/homeAccess';
import type { HomeWeekday } from './ruleForm';

export type { RuleBody } from '@whombat/home-api/v2';
export type RuleAccessDo = Extract<RuleDo, { do: 'access' }>;
export type HomeAccessStepForm = {
  do: 'access';
  device: string | null;
  action: RuleAccessDo['action'] | null;
};

const wordsOf = (locale?: string | null) => clientTree(locale, HOME_ACCESS_WORDS).automation;

/** Whether a Home box at this minor of Home API 2 takes the step. */
export function homeAccessStepSpoken(minor: number | null | undefined): boolean {
  return (minor ?? 0) >= HOME_ACCESS_MINOR;
}

/** “Close Driveway gate”; a door the page doesn't know goes by its own id. */
export function homeAccessRuleText(
  step: RuleAccessDo,
  locale?: string | null,
  name?: (device: string) => string | null | undefined,
): string {
  const w = wordsOf(locale);
  const what = { close: w.sayClose, lock: w.sayLock, open: w.sayOpen }[step.action];
  return what.replace('{name}', () => name?.(step.device) ?? step.device);
}

/** What a step may do with each kind: never open a garage door or a lock. */
export function homeAccessStepActions(kind: string): readonly RuleAccessDo['action'][] {
  return kind === 'lock' ? ['lock'] : kind === 'gate' ? ['close', 'open'] : ['close'];
}

/** `later`: in what an automation undoes later. `presence`: on who is home. `answer`: on an answer to an alert. */
export type HomeNoDoor = 'door_later' | 'door_presence' | 'door_answer';

type Asks = { readonly if: string; readonly of?: readonly { readonly if: string }[] };
/**
 * Why no step may move a gate, garage door or lock here; null where one may. A form and a saved automation alike. Who
 * is home counts as a condition too: a phone that is missing says nothing about who stands in the way.
 */
export function homeNoDoor(
  rule: { readonly when: readonly { readonly on: string }[]; readonly onlyIf: readonly Asks[] },
  later = false,
): HomeNoDoor | null {
  if (later) return 'door_later';
  if (rule.when.some((w) => w.on === 'alert_answer')) return 'door_answer';
  const asks = (c: Asks): boolean => c.if === 'presence' || !!c.of?.some(asks);
  return rule.when.some((w) => w.on === 'presence') || rule.onlyIf.some(asks) ? 'door_presence' : null;
}

/** The kinds of step to offer there. One that is a door's already keeps its own name in the list. */
export function homeStepKinds<K extends string>(
  kinds: readonly K[],
  no: HomeNoDoor | null,
  own: K,
): readonly K[] {
  return no && own !== 'access' ? kinds.filter((k) => k !== 'access') : kinds;
}

/** The first part of an automation a Home box refuses for what it does with a door, or null. */
export function homeAccessRefused(
  body: Extract<RuleBody, { kind: 'steps' }>,
  problem?: (step: RuleAccessDo) => 'device' | 'action' | null,
): string | null {
  for (const [at, steps, later] of [
    ['body.do', body.do, false],
    ['body.until.do', body.until?.do ?? [], true],
  ] as const)
    for (const [n, step] of steps.entries()) {
      if (step.do !== 'access') continue;
      if (homeNoDoor(body, later)) return `${at}.${n}.do`;
      const field = problem?.(step);
      if (field) return `${at}.${n}.${field}`;
    }
  return null;
}

/** The gates an automation's own steps open; what it does afterwards (`until`) never opens one. */
export function homeRuleOpens(body: RuleBody): string[] {
  if (body.kind !== 'steps') return [];
  return [...new Set(body.do.flatMap((d) => (d.do === 'access' && d.action === 'open' ? [d.device] : [])))];
}

export type AccessWindow = Pick<AccessAutomation, 'days' | 'from' | 'to'>;
/** The longest window the owner may give. */
export const ACCESS_WINDOW_MAX_MINUTES = 120;
const MARGIN = 15;
const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const clock = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function accessWindowFits(w: AccessWindow): boolean {
  if (!w.days.length || !/^\d\d:\d\d$/.test(w.from) || !/^\d\d:\d\d$/.test(w.to)) return false;
  const long = minutesOf(w.to) - minutesOf(w.from);
  return long > 0 && long <= ACCESS_WINDOW_MAX_MINUTES;
}

/**
 * The window to start from: a quarter of an hour around the times it runs, on its own days. Null when anything but a
 * time of day starts it, because then it may never open a gate.
 */
export function accessWindowOf(body: RuleBody): AccessWindow | null {
  if (body.kind !== 'steps' || !body.when.length) return null;
  const times: number[] = [];
  const days = new Set<number>();
  for (const x of body.when) {
    if (x.on !== 'time') return null;
    times.push(minutesOf(x.at));
    const own = x.days?.length ? x.days : WEEK;
    for (const d of own) days.add(WEEK.indexOf(d) + 1);
  }
  return {
    days: [...days].sort((a, b) => a - b),
    from: clock(Math.max(0, Math.min(...times) - MARGIN)),
    to: clock(Math.min(23 * 60 + 59, Math.max(...times) + MARGIN)),
  };
}

/** The window's days as the editors' own row has them: none marked there is every day. */
export function accessWindowWeekdays(days: readonly number[]): HomeWeekday[] {
  return days.length === 7 ? [] : days.flatMap((d) => WEEK[d - 1] ?? []);
}
export function accessWindowDays(days: readonly HomeWeekday[]): number[] {
  return (days.length ? days : WEEK).map((d) => WEEK.indexOf(d) + 1).sort((a, b) => a - b);
}
