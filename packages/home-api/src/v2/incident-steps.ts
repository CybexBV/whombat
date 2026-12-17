/**
 * Home API 2.30: the parts of a rule that make a phone message an incident alert, and the trigger that hears its answer.
 *
 * An incident is one situation a rule reports (water in the cellar, a freezer warming up): it opens, may change and is
 * resolved. A rule's `notify` step says which with its `incident` part (`RuleIncident`); its `to`, `title`, `says` and
 * `urgent` stay as 2.8 has them. Each change is a new revision of the same incident, and replaces the earlier one on
 * each phone. The Home box decides the recipients itself whenever a revision goes, and again before each held copy and
 * each answer: the audience (`to`, narrowed by `roles`), nobody below `minRole` even when named, each person's own
 * consent (`notify.settings`' `rules`) and only the phones and browsers they registered themselves.
 *
 * - `quiet`: a revision waits for a recipient's quiet hours (`notify.settings`' `quiet`) to end, unless the step is
 *   urgent and says `break_through`. An ordinary step can't break through.
 * - `actions`: besides `acknowledge`, which every open revision offers, up to three answers of the rule's own, each
 *   with a label and optionally the least role that may give it. A resolution offers none.
 * - `expiresInS`: how long the revision's answers work and a held copy may still go; past it nothing goes and every
 *   answer is `expired`.
 *
 * A rule hears an answer only through its own `alert_answer` trigger (`RuleAlertAnswerWhen`): the exact incident key of
 * one of its own incident steps and the exact answer that step offers. It fires once for each answer the Home box
 * authorised (the answerer still bound, the answer offered to their role, on time, the first for that revision), never
 * for a refused, late or repeated one, and never for another rule's incident.
 *
 * None of this is free text the Home box evaluates: keys, answers and roles are fixed words, and the labels are text
 * the app shows. Nothing here carries a person's device, a push handle or token.
 */
import { z } from 'zod';
import { HomeRole } from './people.js';

/** The minor of major 2 that brings incident alerts, quiet hours and consent to presence inputs. */
export const HOME_INCIDENT_ALERTS_MINOR = 30;

/** The incident within its rule (`garage_freezer`): the same key opens, updates and resolves it. */
export const INCIDENT_KEY_RE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
export const IncidentKey = z.string().regex(INCIDENT_KEY_RE);
export type IncidentKey = z.infer<typeof IncidentKey>;

/** The answer every open revision offers. */
export const INCIDENT_ACKNOWLEDGE = 'acknowledge';
/** A rule's own answer (`close_valve`); never `acknowledge`, which is always there. */
export const INCIDENT_ACTION_ID_RE = /^[a-z][a-z0-9_]{0,31}$/;
export const IncidentActionId = z
  .string()
  .regex(INCIDENT_ACTION_ID_RE)
  .refine((id) => id !== INCIDENT_ACKNOWLEDGE, 'acknowledge is always offered');
/** An answer a person may give: `acknowledge` or one of the rule's own. */
export const IncidentAnswer = z.string().regex(INCIDENT_ACTION_ID_RE);
export type IncidentAnswer = z.infer<typeof IncidentAnswer>;

export const INCIDENT_ACTIONS_MAX = 3;
export const INCIDENT_ACTION_LABEL_MAX = 32;
/** A revision's answers and its held copies last at least a minute and at most a day. */
export const INCIDENT_EXPIRY_MIN_S = 60;
export const INCIDENT_EXPIRY_MAX_S = 86_400;

export const INCIDENT_CHANGES = ['open', 'update', 'resolved'] as const;
export const IncidentChange = z.enum(INCIDENT_CHANGES);
export type IncidentChange = z.infer<typeof IncidentChange>;

/** Whether an urgent revision may go during a recipient's quiet hours (`break_through`) or waits (`respect`). */
export const INCIDENT_QUIET = ['respect', 'break_through'] as const;
export const IncidentQuiet = z.enum(INCIDENT_QUIET);
export type IncidentQuiet = z.infer<typeof IncidentQuiet>;

/** A label the app shows on the answer's button: one line, never an instruction. */
export const IncidentActionLabel = z
  .string()
  .trim()
  .min(1)
  .max(INCIDENT_ACTION_LABEL_MAX)
  .regex(/^[^\p{Cc}]*$/u, 'one line');

/** One of a rule's own answers, and the least role that may give it (default: anyone the revision went to). */
export const RuleIncidentAction = z.strictObject({
  id: IncidentActionId,
  label: IncidentActionLabel,
  minRole: HomeRole.optional(),
});
export type RuleIncidentAction = z.infer<typeof RuleIncidentAction>;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;

/**
 * The incident part of a `notify` step. Every field is explicit, so what a person saw is what is kept: no default
 * stands in for `quiet`, `minRole` or the answers.
 */
export const RuleIncident = z
  .strictObject({
    key: IncidentKey,
    change: IncidentChange,
    quiet: IncidentQuiet,
    /** Narrows `to: {everyone: true}` to the people holding one of these roles; named people are already exact. */
    roles: z.array(HomeRole).min(1).max(HomeRole.options.length).refine(unique, 'each role once').optional(),
    /** Nobody below this role receives it, even when named. */
    minRole: HomeRole,
    actions: z
      .array(RuleIncidentAction)
      .max(INCIDENT_ACTIONS_MAX)
      .refine((all) => unique(all.map((a) => a.id)), 'each answer once'),
    expiresInS: z.int().min(INCIDENT_EXPIRY_MIN_S).max(INCIDENT_EXPIRY_MAX_S),
  })
  .refine((i) => i.change !== 'resolved' || i.actions.length === 0, 'a resolution offers no answers');
export type RuleIncident = z.infer<typeof RuleIncident>;

/** What a `notify` step holds that its incident part is checked against. */
interface NotifyShape {
  readonly to: { readonly everyone: true } | { readonly people: readonly string[] };
  readonly urgent: boolean;
  readonly incident?: RuleIncident | undefined;
}

/**
 * Why a `notify` step's incident part doesn't fit the step, by field; empty when it does or there is none. Only an
 * urgent step breaks through quiet hours, and `roles` narrows only `everyone`.
 */
export function notifyIncidentProblems(step: NotifyShape): ('quiet' | 'roles')[] {
  const incident = step.incident;
  if (!incident) return [];
  const out: ('quiet' | 'roles')[] = [];
  if (incident.quiet === 'break_through' && !step.urgent) out.push('quiet');
  if (incident.roles && !('everyone' in step.to)) out.push('roles');
  return out;
}

/**
 * From 2.30, a rule acts on an answer to one of its own incidents: `incident` is the key of one of its incident steps
 * that opens or updates it, and `action` is `acknowledge` or one of the answers that step offers. Checked against the
 * whole rule (`alertAnswerProblems`), so a trigger can never wait for an answer nobody is offered.
 */
export const RuleAlertAnswerWhen = z.strictObject({
  on: z.literal('alert_answer'),
  incident: IncidentKey,
  action: IncidentAnswer,
});
export type RuleAlertAnswerWhen = z.infer<typeof RuleAlertAnswerWhen>;

/** What `alertAnswerProblems` reads of a rule of steps. */
interface BodyShape {
  readonly when: readonly { readonly on: string }[];
  readonly do: readonly { readonly do: string }[];
  readonly until: {
    readonly when: { readonly on: string };
    readonly do: readonly { readonly do: string }[];
  } | null;
}

/** The answers each of the rule's incidents offers: `acknowledge` and every own answer of an `open` or `update`. */
export function offeredAnswers(body: BodyShape): Map<string, Set<string>> {
  const offered = new Map<string, Set<string>>();
  for (const step of [...body.do, ...(body.until?.do ?? [])]) {
    const incident = (step as { incident?: RuleIncident }).incident;
    if (step.do !== 'notify' || !incident || incident.change === 'resolved') continue;
    const answers = offered.get(incident.key) ?? new Set([INCIDENT_ACKNOWLEDGE]);
    for (const action of incident.actions) answers.add(action.id);
    offered.set(incident.key, answers);
  }
  return offered;
}

/**
 * Where a rule's `alert_answer` triggers wait for an answer the rule never offers (`when.<i>`, `until.when`): an
 * incident key none of its steps opens or updates, or an answer none of them offers. Empty when every trigger is exact.
 */
export function alertAnswerProblems(body: BodyShape): string[] {
  const offered = offeredAnswers(body);
  const fits = (when: { readonly on: string }) => {
    if (when.on !== 'alert_answer') return true;
    const w = when as RuleAlertAnswerWhen;
    return offered.get(w.incident)?.has(w.action) === true;
  };
  const out: string[] = [];
  body.when.forEach((w, i) => {
    if (!fits(w)) out.push(`when.${i}`);
  });
  if (body.until && !fits(body.until.when)) out.push('until.when');
  return out;
}
