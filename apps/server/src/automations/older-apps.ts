/**
 * What an older app can't read of automations (docs/decisions/automation-recipes.md, findmy-connection.md): an app
 * below session protocol minor 3 parses automations with contracts that have no `mail` trigger or source, no
 * `connection_actions` step and no `proposeActions`, and one below minor 4 has no `findmy` trigger, source or run
 * trigger, and one below minor 28 no `helpdesk` trigger or run trigger, and one below minor 122 no quiet agent step. It drops a run whose trigger it doesn't know
 * from the run history and refuses the live update of one, and refuses a whole automation whose definition has any of
 * them (the definition's members are strict). So such an app gets a form it reads — the run's trigger as a message, such a step as an earlier step, the automation without that
 * definition (its summary and glance still say what it does) — and a newer app gets everything.
 */
import type {
  Approval,
  Automation,
  AutomationDefinition,
  AutomationExport,
  AutomationRun,
  AutomationSample,
  InboxItem,
  Message,
  RealtimeEvent,
  TrackerItemView,
} from '@whombat/core';
import { hasDirectParts } from '@whombat/core';
import {
  AUTOMATIONS_WITHOUT_AI_MINOR,
  FIND_MY_MINOR,
  HELPDESK_MINOR,
  QUIET_AUTOMATIONS_MINOR,
  T3_REVIEW_MORE_ROUNDS_MINOR,
  T3_REVIEW_ROUNDS_MINOR,
  THING_AUTOMATIONS_MINOR,
  TRACKER_FINDINGS_MINOR,
} from '@whombat/protocol/session';
import { knowsHomeConnectorHelp, messageForMinor } from '../chats/home-help';
import { ApiError } from '../lib/errors';
import { newerDefinition, setsQuiet, startedByFindMy } from './release-gate';

/** The protocol minor that reads automations started by mail and their `connection_actions` steps. */
export const MAIL_AUTOMATIONS_MINOR = 3;

/** The protocol minor that reads automations started when someone arrives or leaves on Find My. */
export const FIND_MY_AUTOMATIONS_MINOR = FIND_MY_MINOR;

/** The protocol minor that accepts `t3Review.maxRounds` on a recipe's strict `t3Review` object. */
export const T3_REVIEW_ROUNDS_AUTOMATIONS_MINOR = T3_REVIEW_ROUNDS_MINOR;

/** The protocol minor that accepts `t3Review.maxRounds` up to 10; the two minors before it take 1–3. */
export const T3_REVIEW_MORE_ROUNDS_AUTOMATIONS_MINOR = T3_REVIEW_MORE_ROUNDS_MINOR;

/** The most review rounds an app below `T3_REVIEW_MORE_ROUNDS_AUTOMATIONS_MINOR` accepts. */
const ROUNDS_BEFORE_MORE = 3;

/** Whether a session at `minor` reads mail automations; outside a session (`undefined`), it does. */
export const readsMailAutomations = (minor: number | undefined) =>
  minor === undefined || minor >= MAIL_AUTOMATIONS_MINOR;

/** Whether a session at `minor` reads every automation (Find My's too); outside a session, it does. */
export const readsFindMyAutomations = (minor: number | undefined) =>
  minor === undefined || minor >= FIND_MY_AUTOMATIONS_MINOR;

export const readsThingAutomations = (minor: number | undefined) =>
  minor === undefined || minor >= THING_AUTOMATIONS_MINOR;

export const readsT3ReviewRounds = (minor: number | undefined) =>
  minor === undefined || minor >= T3_REVIEW_ROUNDS_AUTOMATIONS_MINOR;

/** Whether a session at `minor` reads every automation (up to 10 review rounds too); outside a session, it does. */
export const readsMoreT3ReviewRounds = (minor: number | undefined) =>
  minor === undefined || minor >= T3_REVIEW_MORE_ROUNDS_AUTOMATIONS_MINOR;

/** Whether a session at `minor` reads automations that act without AI; outside a session, it does. */
export const readsDirectAutomations = (minor: number | undefined) =>
  minor === undefined || minor >= AUTOMATIONS_WITHOUT_AI_MINOR;

/** The protocol minor that reads automations started by a help desk (Freshdesk, Freshservice). */
export const HELPDESK_AUTOMATIONS_MINOR = HELPDESK_MINOR;

/** Whether a session at `minor` reads automations a help desk starts; outside a session, it does. */
export const readsHelpdeskAutomations = (minor: number | undefined) =>
  minor === undefined || minor >= HELPDESK_AUTOMATIONS_MINOR;

/** Whether a session at `minor` reads quiet agent steps (and a recipe's `quiet`); outside a session, it does. */
export const readsQuietAutomations = (minor: number | undefined) =>
  minor === undefined || minor >= QUIET_AUTOMATIONS_MINOR;

/** The protocol minor that reads monitoring findings (`itemKinds: ['finding']`, `TrackerItemView.finding`, approval `yes`). */
export const TRACKER_FINDINGS_AUTOMATIONS_MINOR = TRACKER_FINDINGS_MINOR;

/** Whether a session at `minor` reads monitoring findings and approval `yes`; outside a session, it does. */
export const readsTrackerFindings = (minor: number | undefined) =>
  minor === undefined || minor >= TRACKER_FINDINGS_AUTOMATIONS_MINOR;

/** Whether a definition (or draft) listens for monitoring findings. */
function hasTrackerFinding(definition: unknown): boolean {
  const def = definition as {
    triggers?: { kind?: string; itemKinds?: unknown[] }[];
    recipe?: { when?: { kind?: string; itemKinds?: unknown[] } };
  } | null;
  if (
    Array.isArray(def?.triggers) &&
    def.triggers.some(
      (t) => t?.kind === 'tracker' && Array.isArray(t.itemKinds) && t.itemKinds.includes('finding'),
    )
  )
    return true;
  const when = def?.recipe?.when;
  return when?.kind === 'tracker' && Array.isArray(when.itemKinds) && when.itemKinds.includes('finding');
}

/** Whether a definition (or draft) has a `request_approval` step with `yes: 'fix'`. */
function hasFixApprovalYes(definition: unknown): boolean {
  const steps = (definition as { steps?: { kind?: string; yes?: unknown }[] } | null)?.steps;
  return Array.isArray(steps) && steps.some((s) => s?.kind === 'request_approval' && s.yes === 'fix');
}

/** Older apps' strict `RequestApprovalStep` rejects `yes`, so strip the default `yes: 'approve'` below minor 131. */
function stripDefaultApprovalYes(definition: AutomationDefinition | null): AutomationDefinition | null {
  if (!definition) return null;
  if (!definition.steps.some((s) => s.kind === 'request_approval' && 'yes' in s)) return definition;
  return {
    ...definition,
    steps: definition.steps.map((s) => {
      if (s.kind !== 'request_approval' || !('yes' in s)) return s;
      const { yes: _yes, ...rest } = s;
      return rest as typeof s;
    }),
  };
}

/** Older apps below minor 131 don't know `Approval.yes`. */
function stripApprovalYes(approval: Approval): Approval {
  if (approval.yes === undefined) return approval;
  const { yes: _yes, ...rest } = approval;
  return rest;
}

/** Older apps below minor 131 don't know `TrackerItemView.finding` or `type: 'finding'`. */
function trackerItemFor(report: TrackerItemView): TrackerItemView {
  if (report.finding === undefined && report.type !== 'finding') return report;
  const { finding: _finding, ...rest } = report;
  return rest.type === 'finding' ? { ...rest, type: 'bug' } : rest;
}

/** Whether a definition (or draft) has a help desk trigger. */
function hasHelpdeskTrigger(definition: unknown): boolean {
  const triggers = (definition as { triggers?: { kind?: string }[] } | null)?.triggers;
  return Array.isArray(triggers) && triggers.some((t) => t?.kind === 'helpdesk');
}

/** Whether an app at `minor` can't read this many review rounds: none before rounds came, at most three after. */
function unreadableRounds(definition: unknown, minor: number | undefined): boolean {
  const recipe = (definition as { recipe?: { t3Review?: { maxRounds?: unknown } } } | null)?.recipe;
  const rounds = recipe?.t3Review?.maxRounds;
  if (rounds === undefined || readsMoreT3ReviewRounds(minor)) return false;
  return !readsT3ReviewRounds(minor) || typeof rounds !== 'number' || rounds > ROUNDS_BEFORE_MORE;
}

/** Whether an app at `minor` can't read this definition (or draft). */
function unreadable(definition: unknown, minor: number | undefined): boolean {
  if (!readsTrackerFindings(minor) && (hasTrackerFinding(definition) || hasFixApprovalYes(definition)))
    return true;
  if (!readsQuietAutomations(minor) && setsQuiet(definition)) return true;
  if (!readsHelpdeskAutomations(minor) && hasHelpdeskTrigger(definition)) return true;
  if (unreadableRounds(definition, minor)) return true;
  if (!readsDirectAutomations(minor) && hasDirectParts(definition)) return true;
  const triggers = (definition as { triggers?: { kind?: string }[] } | null)?.triggers;
  if (!readsThingAutomations(minor) && Array.isArray(triggers) && triggers.some((t) => t?.kind === 'thing'))
    return true;
  return (
    !readsFindMyAutomations(minor) &&
    (readsMailAutomations(minor) ? startedByFindMy(definition) : newerDefinition(definition))
  );
}

/** An automation as an app at `minor` reads it. */
export function automationFor(automation: Automation, minor: number | undefined): Automation {
  if (readsTrackerFindings(minor)) return automation;
  const definition = unreadable(automation.definition, minor)
    ? null
    : stripDefaultApprovalYes(automation.definition);
  const draft = unreadable(automation.draft, minor) ? null : stripDefaultApprovalYes(automation.draft);
  if (readsQuietAutomations(minor)) return { ...automation, definition, draft };
  if (readsHelpdeskAutomations(minor)) return { ...automation, definition, draft };
  // Its glance's source is a tracker's, which every app reads: only the definition is new to it.
  if (readsDirectAutomations(minor)) return { ...automation, definition, draft };
  // An older app knows no `act` tag: the glance says the rest.
  const glance = automation.glance
    ? { ...automation.glance, does: automation.glance.does.filter((d) => d.id !== 'act') }
    : automation.glance;
  automation = glance ? { ...automation, glance } : automation;
  if (readsMoreT3ReviewRounds(minor)) return { ...automation, definition, draft };
  const source = automation.glance?.source;
  const older =
    (source === 'thing' && !readsThingAutomations(minor)) ||
    (source === 'findmy' && !readsFindMyAutomations(minor)) ||
    (source === 'mail' && !readsMailAutomations(minor));
  return {
    ...automation,
    definition,
    draft,
    ...(older && automation.glance ? { glance: { ...automation.glance, source: 'message' } } : {}),
  };
}

/** A run as an app at `minor` reads it. */
export function runFor(run: AutomationRun, minor: number | undefined): AutomationRun {
  if (readsHelpdeskAutomations(minor)) return run;
  // Started by a help desk: an older app reads the trigger as a message (its summary still names the ticket).
  if (run.trigger.kind === 'helpdesk') run = { ...run, trigger: { ...run.trigger, kind: 'message_posted' } };
  if (readsDirectAutomations(minor)) return run;
  // Started by Home Assistant or UniFi Protect: an older app reads the trigger as a message; a direct step is an
  // earlier step to it (its run step kind falls back by itself).
  if (run.trigger.kind === 'home_state' || run.trigger.kind === 'protect')
    run = { ...run, trigger: { ...run.trigger, kind: 'message_posted' } };
  if (readsThingAutomations(minor)) return run;
  const beforeMail = !readsMailAutomations(minor);
  const kind = run.trigger.kind;
  return {
    ...run,
    trigger:
      kind === 'thing' ||
      (kind === 'findmy' && !readsFindMyAutomations(minor)) ||
      (beforeMail && kind === 'mail')
        ? { ...run.trigger, kind: 'message_posted' }
        : run.trigger,
    // An app from before mail automations knows neither step kind, and has no fallback of its own for them.
    steps: beforeMail
      ? run.steps.map((s) =>
          s.kind === 'connection_actions' || s.kind === 'run_action' ? { ...s, kind: 'unknown' } : s,
        )
      : run.steps,
  };
}

type Answer = Record<string, unknown>;
const withAutomation = (body: Answer, minor: number | undefined) =>
  body.automation ? { ...body, automation: automationFor(body.automation as Automation, minor) } : body;
/** A message as an app at `minor` reads it: no card of a watched thing, no question asked on a connector's page. */
const messageFor = (message: Message, minor: number | undefined): Message =>
  !readsThingAutomations(minor) && message.card?.kind === 'thing_watch'
    ? { ...message, card: null }
    : messageForMinor(message, minor);

function messagesFor(op: string, body: Answer, minor: number | undefined): Answer {
  if (op === 'messages.thread') {
    const thread = body as unknown as { root: Message; replies: Message[] };
    return {
      ...body,
      root: messageFor(thread.root, minor),
      replies: thread.replies.map((m) => messageFor(m, minor)),
    };
  }
  if (op === 'messages.list' || op === 'conversations.pins')
    return { ...body, messages: (body.messages as Message[]).map((m) => messageFor(m, minor)) };
  if (op.startsWith('messages.') && body.message)
    return { ...body, message: messageFor(body.message as Message, minor) };
  return body;
}

const withRun = (body: Answer, minor: number | undefined) =>
  body.run ? { ...body, run: runFor(body.run as AutomationRun, minor) } : body;

const withApproval = (body: Answer, minor: number | undefined) =>
  !readsTrackerFindings(minor) && body.approval
    ? { ...body, approval: stripApprovalYes(body.approval as Approval) }
    : body;

const withReport = (body: Answer, minor: number | undefined) =>
  !readsTrackerFindings(minor) && body.report
    ? { ...body, report: trackerItemFor(body.report as TrackerItemView) }
    : body;

/** Each automation, approval and tracker op's answer, as an app at `minor` reads it. */
const ANSWERS: Record<string, (body: Answer, minor: number | undefined) => Answer> = {
  'automations.list': (body, minor) => ({
    ...body,
    automations: (body.automations as Automation[]).map((a) => automationFor(a, minor)),
  }),
  'automations.runs': (body, minor) => ({
    ...body,
    runs: (body.runs as AutomationRun[]).map((r) => runFor(r, minor)),
  }),
  'automations.samples': (body, minor) =>
    readsTrackerFindings(minor) || !Array.isArray(body.samples)
      ? body
      : {
          ...body,
          samples: (body.samples as AutomationSample[]).filter(
            (s) => !(s.kind === 'report' && s.type === 'finding'),
          ),
        },
  'automations.export': (body, minor) => {
    const exp = body as unknown as AutomationExport;
    if (unreadable(exp.definition, minor))
      throw new ApiError('conflict', 'Update the app to export this automation.');
    if (!readsTrackerFindings(minor)) return { ...body, definition: stripDefaultApprovalYes(exp.definition) };
    return body;
  },
  'tracker.item': withReport,
  'tracker.update': withReport,
  'approvals.list': (body, minor) =>
    readsTrackerFindings(minor) || !Array.isArray(body.approvals)
      ? body
      : { ...body, approvals: (body.approvals as Approval[]).map(stripApprovalYes) },
  'approvals.get': withApproval,
  'approvals.decide': withApproval,
  'approvals.undo': withApproval,
  'prs.list': (body, minor) =>
    !readsTrackerFindings(minor) && body.staging
      ? { ...body, staging: stripApprovalYes(body.staging as Approval) }
      : body,
  'notifications.inbox': (body, minor) => {
    if (readsTrackerFindings(minor) || !Array.isArray(body.sections)) return body;
    return {
      ...body,
      sections: (body.sections as { items: InboxItem[]; [k: string]: unknown }[]).map((section) => ({
        ...section,
        items: section.items.map((item) =>
          item.approval ? { ...item, approval: stripApprovalYes(item.approval) } : item,
        ),
      })),
    };
  },
};
for (const op of [
  'automations.create',
  'automations.get',
  'automations.saveDraft',
  'automations.discardDraft',
  'automations.publish',
  'automations.setEnabled',
  'automations.setKeys',
  'automations.webhook',
  'automations.acceptPlan',
])
  ANSWERS[op] = withAutomation;
for (const op of [
  'automations.runNow',
  'automations.run',
  'automations.pauseRun',
  'automations.resumeRun',
  'automations.cancelRun',
  'automations.reviewStep',
])
  ANSWERS[op] = (body, minor) => withRun(withAutomation(body, minor), minor);

/** An op's answer as an app at `minor` reads it (every other op's as it is). */
export function answerFor(op: string, body: unknown, minor: number | undefined): unknown {
  if (knowsHomeConnectorHelp(minor) || !body || typeof body !== 'object') return body;
  const to = ANSWERS[op];
  if (!to) return messagesFor(op, body as Answer, minor);
  return readsTrackerFindings(minor) ? body : to(body as Answer, minor);
}

/** A live update as an app at `minor` reads it. */
export function eventFor(event: RealtimeEvent, minor: number | undefined): RealtimeEvent {
  if (event.type === 'message.created' || event.type === 'message.updated') {
    const message = messageFor(event.message, minor);
    return message === event.message ? event : { ...event, message };
  }
  if (readsTrackerFindings(minor)) return event;
  if (event.type === 'approval.updated') return { ...event, approval: stripApprovalYes(event.approval) };
  if (event.type === 'notification.created' && event.item.approval)
    return { ...event, item: { ...event.item, approval: stripApprovalYes(event.item.approval) } };
  if (event.type === 'automation.updated')
    return { ...event, automation: automationFor(event.automation, minor) };
  if (event.type === 'automation.run.updated') return { ...event, run: runFor(event.run, minor) };
  return event;
}
