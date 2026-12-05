/**
 * What an older app can't read of automations (docs/decisions/automation-recipes.md, findmy-connection.md): an app
 * below session protocol minor 3 parses automations with contracts that have no `mail` trigger or source, no
 * `connection_actions` step and no `proposeActions`, and one below minor 4 has no `findmy` trigger, source or run
 * trigger, and one below minor 28 no `helpdesk` trigger or run trigger. It drops a run whose trigger it doesn't know
 * from the run history and refuses the live update of one, and refuses a whole automation whose definition has any of
 * them (the definition's members are strict). So such an app gets a form it reads — the run's trigger as a message, such a step as an earlier step, the automation without that
 * definition (its summary and glance still say what it does) — and a newer app gets everything.
 */
import type { Automation, AutomationExport, AutomationRun, Message, RealtimeEvent } from '@whombat/core';
import {
  hasDirectParts,
  hasExtendedHouseAutomationParts,
  hasHouseAutomationParts,
  hasImportLeftoversHouseAutomationParts,
} from '@whombat/core';
import {
  AUTOMATIONS_WITHOUT_AI_MINOR,
  FIND_MY_MINOR,
  HELPDESK_MINOR,
  HOUSE_AUTOMATIONS_EXTENDED_MINOR,
  HOUSE_AUTOMATIONS_MINOR,
  HOUSE_IMPORT_LEFTOVERS_MINOR,
  HOUSE_MOVING_MINOR,
  T3_REVIEW_MORE_ROUNDS_MINOR,
  T3_REVIEW_ROUNDS_MINOR,
  THING_AUTOMATIONS_MINOR,
} from '@whombat/protocol/session';
import { ApiError } from '../lib/errors';
import { carriesHouseProgram, newerDefinition, startedByFindMy } from './release-gate';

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

/** Whether a session at `minor` reads automations with a moved device's `house` triggers or steps; outside a session, it does. */
export const readsHouseParts = (minor: number | undefined) =>
  minor === undefined || minor >= HOUSE_MOVING_MINOR;

/** Whether a session at `minor` reads house automations (a house program); outside a session, it does. */
export const readsHouseAutomations = (minor: number | undefined) =>
  minor === undefined || minor >= HOUSE_AUTOMATIONS_MINOR;

/** Whether a session at `minor` reads extended house automations (trigger ids, months, reading alerts, light white, media source). */
export const readsExtendedHouseAutomations = (minor: number | undefined) =>
  minor === undefined || minor >= HOUSE_AUTOMATIONS_EXTENDED_MINOR;

/** Whether a session at `minor` reads house automations with trigger-device alert parts and expanded helper kinds. */
export const readsImportLeftoversHouseAutomations = (minor: number | undefined) =>
  minor === undefined || minor >= HOUSE_IMPORT_LEFTOVERS_MINOR;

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
  if (!readsImportLeftoversHouseAutomations(minor) && hasImportLeftoversHouseAutomationParts(definition))
    return true;
  if (!readsExtendedHouseAutomations(minor) && hasExtendedHouseAutomationParts(definition)) return true;
  if (!readsHouseAutomations(minor) && carriesHouseProgram(definition)) return true;
  if (!readsHouseParts(minor) && hasHouseAutomationParts(definition)) return true;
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
  if (readsImportLeftoversHouseAutomations(minor)) return automation;
  if (readsHouseAutomations(minor)) {
    return {
      ...automation,
      ...(unreadable(automation.definition, minor) ? { definition: null } : {}),
      ...(unreadable(automation.draft, minor) ? { draft: null } : {}),
    };
  }
  // Older apps below `HOUSE_AUTOMATIONS_MINOR` do not know `Automation.house`, `definition.house`, or `glance.source = 'house'`.
  const { house: _house, ...withoutHouse } = automation;
  automation = withoutHouse;
  if (automation.glance?.source === 'house') {
    automation = {
      ...automation,
      glance: { ...automation.glance, source: readsThingAutomations(minor) ? 'thing' : 'message' },
    };
  }
  if (readsHelpdeskAutomations(minor)) {
    return {
      ...automation,
      ...(unreadable(automation.definition, minor) ? { definition: null } : {}),
      ...(unreadable(automation.draft, minor) ? { draft: null } : {}),
    };
  }
  // Its glance's source is a tracker's, which every app reads: only the definition is new to it.
  if (readsDirectAutomations(minor))
    return {
      ...automation,
      ...(unreadable(automation.definition, minor) ? { definition: null } : {}),
      ...(unreadable(automation.draft, minor) ? { draft: null } : {}),
    };
  // An older app knows no `act` tag: the glance says the rest.
  const glance = automation.glance
    ? { ...automation.glance, does: automation.glance.does.filter((d) => d.id !== 'act') }
    : automation.glance;
  automation = glance ? { ...automation, glance } : automation;
  if (readsMoreT3ReviewRounds(minor))
    return {
      ...automation,
      ...(unreadable(automation.definition, minor) ? { definition: null } : {}),
      ...(unreadable(automation.draft, minor) ? { draft: null } : {}),
    };
  const source = automation.glance?.source;
  const older =
    (source === 'thing' && !readsThingAutomations(minor)) ||
    (source === 'findmy' && !readsFindMyAutomations(minor)) ||
    (source === 'mail' && !readsMailAutomations(minor));
  return {
    ...automation,
    ...(unreadable(automation.definition, minor) ? { definition: null } : {}),
    ...(unreadable(automation.draft, minor) ? { draft: null } : {}),
    ...(older && automation.glance ? { glance: { ...automation.glance, source: 'message' } } : {}),
  };
}

/** A run as an app at `minor` reads it. */
export function runFor(run: AutomationRun, minor: number | undefined): AutomationRun {
  // From `HOUSE_MOVING_MINOR` an app knows `house` triggers and steps, which a house program's runs use too.
  if (readsHouseParts(minor)) return run;
  if (run.trigger.kind === 'house') {
    run = {
      ...run,
      trigger: { ...run.trigger, kind: 'message_posted' },
      steps: run.steps.map((s) => (s.kind === 'house' ? { ...s, kind: 'unknown' } : s)),
    };
  }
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
          s.kind === 'connection_actions' || s.kind === 'run_action' || s.kind === 'house'
            ? { ...s, kind: 'unknown' }
            : s,
        )
      : run.steps,
  };
}

type Answer = Record<string, unknown>;
const withAutomation = (body: Answer, minor: number | undefined) =>
  body.automation ? { ...body, automation: automationFor(body.automation as Automation, minor) } : body;
const messageFor = (message: Message): Message =>
  message.card?.kind === 'thing_watch' ? { ...message, card: null } : message;

function messagesFor(op: string, body: Answer): Answer {
  if (op === 'messages.thread') {
    const thread = body as unknown as { root: Message; replies: Message[] };
    return { ...body, root: messageFor(thread.root), replies: thread.replies.map(messageFor) };
  }
  if (op === 'messages.list' || op === 'conversations.pins')
    return { ...body, messages: (body.messages as Message[]).map(messageFor) };
  if (op.startsWith('messages.') && body.message)
    return { ...body, message: messageFor(body.message as Message) };
  return body;
}

const withRun = (body: Answer, minor: number | undefined) =>
  body.run ? { ...body, run: runFor(body.run as AutomationRun, minor) } : body;

/** Each automation op's answer, as an app at `minor` reads it. */
const ANSWERS: Record<string, (body: Answer, minor: number | undefined) => Answer> = {
  'automations.list': (body, minor) => ({
    ...body,
    automations: (body.automations as Automation[]).map((a) => automationFor(a, minor)),
  }),
  'automations.runs': (body, minor) => ({
    ...body,
    runs: (body.runs as AutomationRun[]).map((r) => runFor(r, minor)),
  }),
  'automations.export': (body, minor) => {
    if (unreadable((body as unknown as AutomationExport).definition, minor))
      throw new ApiError('conflict', 'Update the app to export this automation.');
    return body;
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
  if (readsImportLeftoversHouseAutomations(minor) || !body || typeof body !== 'object') return body;
  if (readsHouseAutomations(minor)) {
    const to = ANSWERS[op];
    return to ? to(body as Answer, minor) : body;
  }
  if (readsHelpdeskAutomations(minor)) {
    const to = ANSWERS[op];
    return to ? to(body as Answer, minor) : body;
  }
  if (readsDirectAutomations(minor)) {
    const to = ANSWERS[op];
    return to ? to(body as Answer, minor) : body;
  }
  if (readsMoreT3ReviewRounds(minor)) {
    const to = ANSWERS[op];
    return to ? to(body as Answer, minor) : body;
  }
  const to = ANSWERS[op];
  return to
    ? to(body as Answer, minor)
    : readsThingAutomations(minor)
      ? body
      : messagesFor(op, body as Answer);
}

/** A live update as an app at `minor` reads it. */
export function eventFor(event: RealtimeEvent, minor: number | undefined): RealtimeEvent {
  if (readsImportLeftoversHouseAutomations(minor)) return event;
  if (readsHouseAutomations(minor)) {
    if (event.type === 'automation.updated')
      return { ...event, automation: automationFor(event.automation, minor) };
    return event;
  }
  if (readsHelpdeskAutomations(minor)) {
    if (event.type === 'automation.updated')
      return { ...event, automation: automationFor(event.automation, minor) };
    if (event.type === 'automation.run.updated') return { ...event, run: runFor(event.run, minor) };
    return event;
  }
  if (readsMoreT3ReviewRounds(minor)) {
    if (event.type === 'automation.updated')
      return { ...event, automation: automationFor(event.automation, minor) };
    if (event.type === 'automation.run.updated') return { ...event, run: runFor(event.run, minor) };
    return event;
  }
  if (!readsThingAutomations(minor) && (event.type === 'message.created' || event.type === 'message.updated'))
    return { ...event, message: messageFor(event.message) };
  if (event.type === 'automation.updated')
    return { ...event, automation: automationFor(event.automation, minor) };
  if (event.type === 'automation.run.updated') return { ...event, run: runFor(event.run, minor) };
  return event;
}
