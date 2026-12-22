/**
 * Home API 2.30: what a recipient's own app does with an incident alert it got (`notify.alert.open`,
 * `notify.alert.reply`). Rules raise, update and resolve incidents (`incident-steps.ts`); each person keeps their own
 * quiet hours (`notify.ts`' `quiet`).
 *
 * Four outcomes are kept apart, and none stands in for another:
 * - **Accepted.** Control took the push for a device. That is all a rule's run records (`RunNotified.reached`): never
 *   that anyone has it.
 * - **Delivered.** The recipient's own app, on the device the revision was accepted for, opened it through their own
 *   session (`notify.alert.open`). The first opening there is its delivery; later ones change nothing.
 * - **Answered.** The recipient gave one of the answers offered to them (`notify.alert.reply`), once per revision.
 * - **Late.** A receipt or answer for a revision that was superseded, resolved or past its expiry: recorded as evidence
 *   that it arrived, never acted on.
 *
 * Both calls are answered only for the device (way in) a revision was accepted for, in that person's own session, and
 * only while the person is still bound to it: their role still reaches the alert's, their own setting for it is on
 * (`rules`, or from 2.59 `alarm` or `safety`) and the device is still theirs. Anything else is `unknown`, the same answer as for a ref that never existed, so a
 * call never tells anyone whether an alert exists or what it said. Nobody reads another person's alert, a linked
 * Whombat's screen or assistant never asks either call, and nothing here carries a push handle, a token, a device's
 * name, a rule id or the incident's key: `incident` is an opaque id the Home box keys itself.
 *
 * An answer is checked again when it comes: still bound, the answer offered to their role, the revision current and
 * unexpired, and no answer yet. The first authorised answer starts each of the rule's `alert_answer` triggers for it,
 * exactly once, and the notification leaves the person's other devices. The same answer from the same device again
 * (`again`: a lost answer asked again) answers as the first time and starts nothing; any other is `already_answered`.
 * Refusals are answers of the calls, so no new error reaches an older app; below 2.30 both calls are unknown.
 */
import { z } from 'zod';
import { Timestamp } from '../common.js';
import {
  HOME_INCIDENT_ALERTS_MINOR,
  INCIDENT_ACKNOWLEDGE,
  INCIDENT_ACTIONS_MAX,
  IncidentActionLabel,
  IncidentAnswer,
} from './incident-steps.js';
import { RuleNotifyText, RuleNotifyTitle } from './rules.js';

/** The minor of major 2 that brings `notify.alert.open` and `notify.alert.reply`. */
export const HOME_INCIDENT_ALERT_CALLS_MINOR = HOME_INCIDENT_ALERTS_MINOR;

/**
 * The `ref` the push carried, as the notification hands it to the app: the Home box's keyed hash of the revision
 * (`pushRefFor`, 22 base64url characters). It names nothing outside this Home box and is matched by hashing again.
 */
export const AlertRef = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export type AlertRef = z.infer<typeof AlertRef>;

/** An incident as the Home box names it to its recipients: a keyed hash, never its rule or key. */
export const AlertIncident = z.string().regex(/^[A-Za-z0-9_-]{22,43}$/);
export type AlertIncident = z.infer<typeof AlertIncident>;

export const AlertRevision = z.int().min(1).max(1_000_000_000);

/** From 2.59: whose alert it is. A tap on the alarm's opens the alarm, on a detector's the safety page. */
export const ALERT_ABOUT = ['rule', 'alarm', 'safety'] as const;
export const AlertAbout = z.enum(ALERT_ABOUT);
export type AlertAbout = z.infer<typeof AlertAbout>;

/** One answer the app may offer: `acknowledge` first, then the rule's own the person's role may give. */
export const AlertAnswerOffered = z.strictObject({ id: IncidentAnswer, label: IncidentActionLabel });

export const NotifyAlertOpenInput = z.strictObject({ ref: AlertRef });
export type NotifyAlertOpenInput = z.infer<typeof NotifyAlertOpenInput>;

/**
 * What the recipient's app may show of a revision it opened, never more than the alert said to them. `actions` is
 * empty once the revision was answered, superseded, resolved or expired (`late` when the opened revision is no longer
 * the current one or is past `expires`). `revision`, `state` and `urgency` are the incident's now.
 */
export const OpenedAlert = z
  .strictObject({
    incident: AlertIncident,
    revision: AlertRevision,
    state: z.enum(['open', 'resolved']),
    title: RuleNotifyTitle,
    says: RuleNotifyText,
    urgency: z.enum(['normal', 'urgent']),
    actions: z
      .array(AlertAnswerOffered)
      .max(INCIDENT_ACTIONS_MAX + 1)
      .refine((all) => new Set(all.map((a) => a.id)).size === all.length, 'each answer once')
      .refine((all) => all.length === 0 || all[0]?.id === INCIDENT_ACKNOWLEDGE, 'acknowledge first'),
    /** Someone answered the current revision. */
    answered: z.boolean(),
    expires: Timestamp,
    late: z.boolean(),
    /** From 2.59. Absent from an older Home box, which only has rules' alerts. */
    about: AlertAbout.optional(),
  })
  .refine(
    (a) => a.actions.length === 0 || (!a.late && !a.answered && a.state === 'open'),
    'answers only while it may be answered',
  );
export type OpenedAlert = z.infer<typeof OpenedAlert>;

export const NotifyAlertOpenOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('alert'), alert: OpenedAlert }),
  /** Nothing for this person on this device, whether or not it exists; nothing was recorded. */
  z.strictObject({ status: z.literal('unknown') }),
]);
export type NotifyAlertOpenOutput = z.infer<typeof NotifyAlertOpenOutput>;

export const NotifyAlertReplyInput = z.strictObject({ ref: AlertRef, action: IncidentAnswer });
export type NotifyAlertReplyInput = z.infer<typeof NotifyAlertReplyInput>;

/**
 * Why an answer wasn't taken. Nothing acted on it.
 * - `unknown`: nothing for this person on this device, whether or not it exists.
 * - `not_allowed`: their role or own consent no longer covers it, or the answer needs a higher role.
 * - `superseded`, `resolved`, `expired`: too late; kept as evidence that it arrived.
 * - `unknown_action`: not an answer the revision offers.
 * - `already_answered`: another device or person answered this revision first.
 */
export const ALERT_REPLY_REFUSALS = [
  'unknown',
  'not_allowed',
  'superseded',
  'resolved',
  'expired',
  'unknown_action',
  'already_answered',
] as const;
export const AlertReplyRefusal = z.enum(ALERT_REPLY_REFUSALS);
export type AlertReplyRefusal = z.infer<typeof AlertReplyRefusal>;

export const NotifyAlertReplyOutput = z.discriminatedUnion('status', [
  /** Taken, as the first answer of `revision`; `again` when this device gave it before and nothing acted now. */
  z.strictObject({
    status: z.literal('answered'),
    incident: AlertIncident,
    revision: AlertRevision,
    action: IncidentAnswer,
    again: z.boolean(),
  }),
  z.strictObject({ status: z.literal('refused'), why: AlertReplyRefusal }),
]);
export type NotifyAlertReplyOutput = z.infer<typeof NotifyAlertReplyOutput>;

/* For the apps --------------------------------------------------------------------------------------------------- */

/** Whether an app offers incident alerts, quiet hours and presence inputs on a Home box at the minor agreed with it. */
export function incidentAlertsOffered(minor: number): boolean {
  return Number.isSafeInteger(minor) && minor >= HOME_INCIDENT_ALERTS_MINOR;
}

/**
 * The answer to send for an alert this app opened: only one the opened alert offered, only for the ref it opened,
 * only before it expires; null otherwise, so a button that is gone or stale sends nothing.
 */
export function alertReplyInput(
  opened: { readonly ref: AlertRef; readonly alert: OpenedAlert } | null,
  ref: string,
  action: string,
  now: number,
): NotifyAlertReplyInput | null {
  if (opened === null || opened.ref !== ref || !AlertRef.safeParse(ref).success) return null;
  if (!opened.alert.actions.some((a) => a.id === action)) return null;
  const expires = Date.parse(opened.alert.expires);
  if (!Number.isFinite(now) || !(now < expires)) return null;
  return { ref, action };
}
