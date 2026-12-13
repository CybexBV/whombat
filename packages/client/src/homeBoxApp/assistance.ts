/**
 * Optional help for one light (docs/design-handoff/home-assistance/, docs/decisions/home.md): a person's own permission
 * for Home to use their confirmed on and off choices for one light switch, the light's last decision as Home recorded it,
 * a suggested daily schedule for owners and admins, a separate manual routine, saving either one turned off and turning
 * the saved routine on in its own step. The shapes follow Home's local `assistance` call and its choice editor
 * (whombat-home `docs/runbooks/optional-assistance.md`): `status`, `allow`, `report`, `accept` or `cancel` within 30
 * seconds, `withdraw`, then the ordinary routine switch and removal.
 *
 * Home API 2.13 exposes neither the local help nor the manual editor, so only a made-up source (`fakeAssistance.ts`)
 * supplies one, and the apps offer these pages only where they were handed it: never because of a version, a role, a
 * link or an assistant. Shared screens (the wall, widgets) never read it.
 *
 * Pure, so the web and the phone say the same: they lay out what these helpers return.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { HOME_ASSISTANCE_WORDS } from '../i18n/messages/homeAssistance';
import { clientTree, type ReadTree } from '../i18n/tree';
import type { HomeConnectionState } from './connection';

export type AssistanceWords = ReadTree<typeof HOME_ASSISTANCE_WORDS.tree>;

/** The optional help words in a locale. */
export function homeAssistanceWords(locale?: string | null): AssistanceWords {
  return clientTree(locale, HOME_ASSISTANCE_WORDS);
}

/** How long Home keeps a status revision, a suggestion's review or a manual preview: 30 seconds at most. */
export const ASSISTANCE_REVIEW_MS = 30_000;

/** The one power switch help would be for, as Home names it. */
export interface AssistanceLight {
  /** Home's value id of the switch. */
  value: string;
  room: string;
  name: string;
}

/** The repeats a routine for one light can have here: the editor offers only these. */
export const ASSISTANCE_DAYS = ['every', 'weekdays', 'weekends'] as const;
export type AssistanceDays = (typeof ASSISTANCE_DAYS)[number];

/** A daily schedule for the light: a time in Home's local clock, the days and on or off. */
export interface AssistancePlan {
  at: string;
  days: AssistanceDays;
  on: boolean;
}

/**
 * A routine for the light. Every one here skips while guests stay and waits ten minutes after a manual change; saving
 * leaves it off.
 */
export interface AssistanceRoutine {
  rule: string;
  light: AssistanceLight;
  plan: AssistancePlan;
  enabled: boolean;
}

/** The light's last decision, as Home recorded it then: never rebuilt from today's settings. */
export interface AssistanceDecision {
  trigger: string;
  hold: string | null;
  wanted: boolean;
  confirmed: boolean | null;
  outcome: 'unknown' | 'sent' | 'confirmed' | 'not_confirmed' | 'failed' | 'refused' | 'skipped';
}

/** A suggestion Home offers owners and admins: one review, good until `expires`. */
export interface AssistanceProposal {
  review: string;
  expires: string;
  daysObserved: number;
  plan: AssistancePlan;
}

export interface AssistanceReport {
  light: AssistanceLight;
  conflict: 'another_routine' | 'inconsistent_choices' | null;
  decision: AssistanceDecision | null;
  proposal: AssistanceProposal | null;
}

/** Why a saved routine can't be turned on now: the owner's pause, a restore, or another routine in charge. */
export type AssistanceBlock = 'paused' | 'restore' | 'writer';

type Refused = { kind: 'refused' };
type Expired = { kind: 'expired' };

/** Home's permission for this person: off with the light it would offer (null: none qualifies), or on. */
export type AssistanceStatusAnswer =
  | { kind: 'off'; revision: string; light: AssistanceLight | null }
  | { kind: 'on'; revision: string; light: AssistanceLight; expires: string }
  /** Not here: another way in than the home network, or a Home without local help. */
  | { kind: 'unavailable' }
  | Refused;
export type AssistanceAllowAnswer =
  | { kind: 'on'; revision: string; light: AssistanceLight; expires: string }
  | Expired
  | Refused;
export type AssistanceWithdrawAnswer = { kind: 'withdrawn' } | Refused;
export type AssistanceReportAnswer = { kind: 'report'; report: AssistanceReport } | Expired | Refused;
export type AssistanceSaveAnswer =
  | { kind: 'saved'; routine: AssistanceRoutine }
  | { kind: 'cancelled' }
  | Expired
  | Refused;
export type AssistancePreviewAnswer =
  | {
      kind: 'preview';
      review: string;
      expires: string;
      conflict: 'another_routine' | 'unverified' | null;
    }
  | Refused;
export type AssistanceRoutinesAnswer =
  | { kind: 'routines'; routines: AssistanceRoutine[]; blocked: AssistanceBlock | null }
  | Refused;

/**
 * Optional help the app was handed. Only fixtures make one: Home API 2.13 has no call for it, so a live Home box never
 * offers these pages. A call that rejects got no answer: the apps never send it again, they read instead. A rejection
 * with `AssistanceUnreachable` means Home can't be reached at all.
 */
export interface HomeAssistanceSource {
  status(): Promise<AssistanceStatusAnswer>;
  allow(input: { revision: string; value: string }): Promise<AssistanceAllowAnswer>;
  withdraw(): Promise<AssistanceWithdrawAnswer>;
  report(input: { revision: string }): Promise<AssistanceReportAnswer>;
  /** The suggestion's review: accepting saves it turned off and ends the permission. */
  review(input: { action: 'accept' | 'cancel'; review: string }): Promise<AssistanceSaveAnswer>;
  /** The separate manual editor: a fresh preview of the person's own schedule, then save or cancel. */
  preview(input: { value: string; plan: AssistancePlan }): Promise<AssistancePreviewAnswer>;
  choose(input: { action: 'save' | 'cancel'; review: string }): Promise<AssistanceSaveAnswer>;
  /** The ordinary routine list for the light, its switch and its removal. */
  routines(): Promise<AssistanceRoutinesAnswer>;
  setRoutine(input: { rule: string; on: boolean }): Promise<AssistanceRoutinesAnswer>;
  removeRoutine(input: { rule: string }): Promise<AssistanceRoutinesAnswer>;
}

/** Home can't be reached: the screen says to reconnect, and nothing is sent. */
export class AssistanceUnreachable extends Error {
  constructor() {
    super('Home can’t be reached');
    this.name = 'AssistanceUnreachable';
  }
}

/**
 * Whether the session's state ends the person's access: Home refused them, removed them or changed their role. The page
 * then drops everything private at once. A dropped connection only makes writes unavailable.
 */
export function assistanceAccessEnded(state: HomeConnectionState | null): boolean {
  if (!state) return false;
  return (
    state.phase === 'refused' ||
    (state.phase === 'closed' && (state.why === 'removed' || state.why === 'role_changed'))
  );
}

/** Owners and admins may review suggestions and make routines; members see their own permission and explanation. */
export function assistanceManager(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/* Checking what came in ------------------------------------------------------------------------------------------- */

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
const isTime = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Whether a time of day is one the editor and Home accept (`21:30`). */
export function assistanceClock(at: unknown): at is string {
  return typeof at === 'string' && CLOCK.test(at);
}

export function isAssistanceLight(v: unknown): v is AssistanceLight {
  return isObject(v) && isText(v.value) && isText(v.room) && isText(v.name);
}

export function isAssistancePlan(v: unknown): v is AssistancePlan {
  return (
    isObject(v) &&
    assistanceClock(v.at) &&
    (ASSISTANCE_DAYS as readonly string[]).includes(String(v.days)) &&
    typeof v.on === 'boolean'
  );
}

export function isAssistanceRoutine(v: unknown): v is AssistanceRoutine {
  return (
    isObject(v) &&
    isText(v.rule) &&
    isAssistanceLight(v.light) &&
    isAssistancePlan(v.plan) &&
    typeof v.enabled === 'boolean'
  );
}

const OUTCOMES: ReadonlySet<string> = new Set([
  'unknown',
  'sent',
  'confirmed',
  'not_confirmed',
  'failed',
  'refused',
  'skipped',
]);

function isDecision(v: unknown): v is AssistanceDecision {
  return (
    isObject(v) &&
    isText(v.trigger) &&
    (v.hold === null || isText(v.hold)) &&
    typeof v.wanted === 'boolean' &&
    (v.confirmed === null || typeof v.confirmed === 'boolean') &&
    OUTCOMES.has(String(v.outcome))
  );
}

/**
 * The report when every part of it is whole, else null: a report with a part the apps don't know is never drawn. A
 * suggestion needs a second day and a review with its expiry.
 */
export function parseAssistanceReport(raw: unknown): AssistanceReport | null {
  if (!isObject(raw) || !isAssistanceLight(raw.light)) return null;
  if (raw.conflict !== null && raw.conflict !== 'another_routine' && raw.conflict !== 'inconsistent_choices')
    return null;
  if (raw.decision !== null && !isDecision(raw.decision)) return null;
  const p = raw.proposal;
  if (p !== null) {
    if (!isObject(p) || !isText(p.review) || !isTime(p.expires) || !isAssistancePlan(p.plan)) return null;
    if (typeof p.daysObserved !== 'number' || !Number.isSafeInteger(p.daysObserved) || p.daysObserved < 2)
      return null;
  }
  return raw as unknown as AssistanceReport;
}

/* What the pages say ---------------------------------------------------------------------------------------------- */

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

/** “Living room · Reading lamp”. */
export function assistanceScope(w: AssistanceWords, light: AssistanceLight): string {
  return fill(w.scope, { room: light.room, light: light.name });
}

/** “Until 19 Dec, 20:45”, in Home's clock. */
export function assistanceUntil(w: AssistanceWords, expires: string, o: HomeViewOptions): string {
  const date = new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'short',
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  })
    .format(new Date(expires))
    .replace(/\.$/, '');
  return fill(w.until, { date, time: homeClock(expires, o) });
}

export function assistanceDaysWord(w: AssistanceWords, days: AssistanceDays): string {
  return w.plan[days === 'every' ? 'every' : days];
}

/** “Every day · 21:00 · Turn off”. */
export function assistancePlanSummary(w: AssistanceWords, plan: AssistancePlan): string {
  return `${assistanceDaysWord(w, plan.days)} · ${plan.at} · ${plan.on ? w.act.turnOn : w.act.turnOff}`;
}

/** The days and action beside the time (“Every day · Turn off”). */
export function assistancePlanLine(w: AssistanceWords, plan: AssistancePlan): string {
  return `${assistanceDaysWord(w, plan.days)} · ${plan.on ? w.act.turnOn : w.act.turnOff}`;
}

const TRIGGERS: Record<string, keyof AssistanceWords['decision']['triggers']> = {
  time: 'time',
  sun_event: 'sunEvent',
  device_change: 'deviceChange',
};
const HOLDS: Record<string, keyof AssistanceWords['decision']['holds']> = {
  backed_off: 'manual',
  paused: 'paused',
};

export type AssistanceDecisionView =
  | { kind: 'unknown'; title: string; label: string; text: string }
  | {
      kind: 'facts';
      title: string;
      facts: { label: string; value: string }[];
      note: string;
      /** Whether Home is still waiting for the light's reply. */
      waiting: boolean;
    };

/**
 * The original decision: its trigger, hold, the state it asked for and the reply then. A missing, private or
 * unrecognised explanation stays unknown; a time trigger that asked for On may still be waiting for the light.
 */
export function assistanceDecisionView(
  w: AssistanceWords,
  decision: AssistanceDecision | null,
): AssistanceDecisionView {
  const d = w.decision;
  const trigger = decision ? TRIGGERS[decision.trigger] : undefined;
  const hold = decision?.hold == null ? 'none' : HOLDS[decision.hold];
  if (!decision || !trigger || !hold)
    return { kind: 'unknown', title: d.title, label: d.unknown, text: d.none };
  const r = d.results;
  const result =
    decision.outcome === 'sent'
      ? r.waiting
      : decision.outcome === 'confirmed' && decision.confirmed !== null
        ? decision.confirmed
          ? r.confirmedOn
          : r.confirmedOff
        : decision.outcome === 'skipped'
          ? r.skipped
          : decision.outcome === 'not_confirmed'
            ? r.notConfirmed
            : decision.outcome === 'failed'
              ? r.failed
              : decision.outcome === 'refused'
                ? r.refused
                : r.unknown;
  return {
    kind: 'facts',
    title: d.title,
    facts: [
      { label: d.trigger, value: d.triggers[trigger] },
      { label: d.hold, value: d.holds[hold] },
      { label: d.requested, value: decision.wanted ? d.on : d.off },
      { label: d.result, value: result },
    ],
    note: d.original,
    waiting: decision.outcome === 'sent',
  };
}

/** The line under the light on the report: a conflict, mixed choices, no suggestion yet, or a member's line. */
export function assistanceReason(w: AssistanceWords, report: AssistanceReport, manager: boolean): string {
  if (report.conflict === 'another_routine') return w.report.conflict;
  if (report.conflict === 'inconsistent_choices') return w.report.inconsistent;
  return manager ? w.report.none : w.report.member;
}

const plusQuarter = (at: string) => {
  const [h, m] = at.split(':').map(Number) as [number, number];
  const total = (h * 60 + m + 15) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

/** Why the suggested time: the reported number of days and the quarter hour, never single moments. */
export function assistanceWhy(
  w: AssistanceWords,
  proposal: AssistanceProposal,
): { title: string; days: string; detail: string; explain: string } {
  const p = w.proposal;
  const vars = {
    action: proposal.plan.on ? p.turnedOn : p.turnedOff,
    from: proposal.plan.at,
    to: plusQuarter(proposal.plan.at),
  };
  return {
    title: fill(p.why, { time: proposal.plan.at }),
    days: p.days(proposal.daysObserved),
    detail: fill(proposal.daysObserved === 2 ? p.daysDetail : p.daysDetailMany, vars),
    explain: p.explain,
  };
}

/** The schedule a new manual routine starts from: every day at 20:00, off. */
export function assistanceFreshPlan(): AssistancePlan {
  return { at: '20:00', days: 'every', on: false };
}

/** Why a saved routine can't be turned on now, in words. */
export function assistanceBlockText(w: AssistanceWords, block: AssistanceBlock): string {
  if (block === 'paused') return w.pause.owner;
  if (block === 'restore') return w.pause.restore;
  return w.saved.writer;
}
