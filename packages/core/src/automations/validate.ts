/**
 * Definition validation beyond the Zod shape: size, unique step ids, references only to earlier steps,
 * forward-only skips (so a definition cannot loop), parseable conditions and schedules. Import, the editor's
 * JSON view, the structured form, `draft_automation` and publish all go through `validateDefinition`.
 */
import type { z } from 'zod';
import {
  AUTOMATION_DEFINITION_MAX_BYTES,
  AutomationDefinition,
  AutomationExport,
  type AutomationStep,
  type AutomationTrigger,
  EXTERNAL_STEP_KINDS,
  stepKindLabel,
} from '../domain/automation.js';
import { coreTranslator } from '../i18n/catalog.js';
import { directActionProblem, directDraftProblems, homeWhenText, protectWhenText } from './direct.js';
import { ExprError, parseExpr, referencedSteps } from './expr.js';
import { findMyWhenText } from './findmy.js';
import { helpdeskSummary, helpdeskTriggerProblems } from './helpdesk.js';
import { houseWhenText } from './house.js';
import { houseProgramProblems } from './house-program.js';
import { mailTriggerProblems, mailWhenText } from './mail.js';
import { checkSchedule, describeSchedule, ScheduleError } from './schedule.js';
import { templatePaths } from './template.js';
import { thingWhenText } from './thing.js';

export type ValidationResult =
  | { ok: true; definition: AutomationDefinition; problems: [] }
  | { ok: false; definition: null; problems: string[] };

function issuePath(path: readonly PropertyKey[]): string {
  return path
    .map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`))
    .join('')
    .replace(/^\./, '');
}

export function zodProblems(error: z.ZodError): string[] {
  return error.issues.slice(0, 20).map((i) => {
    const where = issuePath(i.path);
    if (i.code === 'unrecognized_keys')
      return `${where ? `${where}: ` : ''}unknown field ${i.keys.map((k) => `“${k}”`).join(', ')}.`;
    if (i.code === 'invalid_union' && i.path.at(-1) !== undefined)
      return `${where}: not a kind of step or trigger Whombat knows.`;
    return `${where ? `${where}: ` : ''}${i.message}`;
  });
}

/** Size of a value's JSON in bytes (UTF-8). */
export function jsonBytes(value: unknown): number {
  const text = JSON.stringify(value) ?? '';
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      bytes += 4; // a surrogate pair: one 4-byte character
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/** The triggers outsiders start: what they wrote reaches the run, so it is held to the same rules as mail. */
export type OutsiderTriggerKind = 'mail' | 'helpdesk';

const OUTSIDER_NAMES: Record<OutsiderTriggerKind, string> = { mail: 'mail', helpdesk: 'help desk' };

/** Which outsiders' trigger a definition has (mail first), or null. */
export function outsiderTriggerKind(def: Pick<AutomationDefinition, 'triggers'>): OutsiderTriggerKind | null {
  if (def.triggers.some((t) => t.kind === 'mail')) return 'mail';
  if (def.triggers.some((t) => t.kind === 'helpdesk')) return 'helpdesk';
  return null;
}

/** Which outsiders' rules a run follows: its trigger's, else its definition's (a run started by hand, a test run). */
export function outsiderRunKind(run: {
  trigger: { kind: string };
  definition: Pick<AutomationDefinition, 'triggers'>;
}): OutsiderTriggerKind | null {
  if (run.trigger.kind === 'mail' || run.trigger.kind === 'helpdesk') return run.trigger.kind;
  return outsiderTriggerKind(run.definition);
}

/**
 * Plain-English problem when a step is disallowed in an automation outsiders start (incoming mail, a help desk's new
 * ticket or a customer's answer): what they wrote reaches the run, so it may never check out a repository
 * (`workspace`) or run any external-effect step other than `connection_actions` (which always asks a person on a card
 * first).
 */
export function outsiderStepProblem(step: AutomationStep, kind: OutsiderTriggerKind = 'mail'): string | null {
  const what = OUTSIDER_NAMES[kind];
  if (step.kind === 'dispatch_agent' && step.workspace) {
    return `A ${what} automation can’t give the agent a repository checkout.`;
  }
  if (step.kind !== 'connection_actions' && EXTERNAL_STEP_KINDS.includes(step.kind)) {
    return `A ${what} automation can’t use “${stepKindLabel(step.kind)}” steps; use approved connection actions instead.`;
  }
  return null;
}

/** `outsiderStepProblem` of a mail automation. */
export function mailStepProblem(step: AutomationStep): string | null {
  return outsiderStepProblem(step, 'mail');
}

/** Validation problems for definitions that include a trigger outsiders start (`mail`, `helpdesk`). */
export function outsiderDefinitionProblems(def: AutomationDefinition): string[] {
  const kind = outsiderTriggerKind(def);
  if (!kind) return [];
  const problems: string[] = [];
  def.steps.forEach((s, i) => {
    const err = outsiderStepProblem(s, kind);
    if (err) problems.push(`steps[${i}]: ${err}`);
  });
  return problems;
}

/** Validation problems for definitions that include a `mail` trigger (`outsiderDefinitionProblems`). */
export function mailDefinitionProblems(def: AutomationDefinition): string[] {
  return outsiderDefinitionProblems(def);
}

/** Semantic checks of a definition that already matches the schema. */
export function definitionProblems(def: AutomationDefinition, now = Date.now()): string[] {
  const problems: string[] = [];
  if (!def.house) {
    if (def.triggers.length < 1) problems.push('triggers: choose at least one trigger.');
    if (def.steps.length < 1) problems.push('steps: add at least one step.');
  } else {
    // One place for what it starts on and does: a house automation's triggers and steps live in its program, so
    // where it runs is decided by the program alone (server-only parts are foreign steps there).
    if (def.triggers.length > 0)
      problems.push('triggers: a house automation keeps its triggers in house.triggers.');
    if (def.steps.length > 0) problems.push('steps: a house automation keeps its steps in house.steps.');
    problems.push(...houseProgramProblems(def.house));
  }
  const ids = new Map<string, number>();
  def.steps.forEach((s, i) => {
    if (ids.has(s.id)) problems.push(`steps[${i}]: the id “${s.id}” is used twice.`);
    else ids.set(s.id, i);
  });
  const count = (kind: AutomationTrigger['kind']) => def.triggers.filter((t) => t.kind === kind).length;
  if (count('schedule') > 1) problems.push('triggers: only one schedule per automation.');
  if (count('webhook') > 1) problems.push('triggers: only one webhook per automation.');
  if (count('manual') && def.triggers.length > 1)
    problems.push('triggers: “Only when started by hand” can’t be combined with other triggers.');

  def.triggers.forEach((t, i) => {
    if (t.kind === 'github' && t.event === 'issue_opened' && t.branch)
      problems.push(`triggers[${i}].branch: issues have no branch.`);
    if (t.kind === 'tracker' && t.itemKinds && new Set(t.itemKinds).size !== t.itemKinds.length)
      problems.push(`triggers[${i}].itemKinds: each kind of report only once.`);
    if (t.kind === 'mail') {
      for (const err of mailTriggerProblems(t)) problems.push(`triggers[${i}].${err}`);
    }
    if (t.kind === 'helpdesk') {
      for (const err of helpdeskTriggerProblems(t)) problems.push(`triggers[${i}].${err}`);
    }
    if (t.kind === 'schedule') {
      try {
        checkSchedule(t.schedule, t.timeZone, now);
      } catch (err) {
        if (err instanceof ScheduleError) problems.push(`triggers[${i}].schedule: ${err.message}`);
        else throw err;
      }
    }
  });

  const earlier = (i: number, ref: string, where: string) => {
    const at = ids.get(ref);
    if (at === undefined) problems.push(`${where}: there is no step “${ref}”.`);
    else if (at >= i) problems.push(`${where}: “${ref}” doesn’t come before this step.`);
  };
  const checkTemplate = (i: number, text: string, where: string) => {
    for (const path of templatePaths(text)) {
      const [root, step] = path.split('.');
      if (root === 'steps' && step) earlier(i, step, where);
      else if (root !== 'trigger' && root !== 'steps' && root !== 'run')
        problems.push(`${where}: {{${path}}} is not something a step can use.`);
    }
  };

  def.steps.forEach((s, i) => {
    const at = `steps[${i}]`;
    switch (s.kind) {
      case 'dispatch_agent':
        checkTemplate(i, s.prompt, `${at}.prompt`);
        if (s.workspace?.branch) checkTemplate(i, s.workspace.branch, `${at}.workspace.branch`);
        if (s.workspace?.pullRequest) {
          checkTemplate(i, s.workspace.pullRequest, `${at}.workspace.pullRequest`);
          if (s.workspace.access !== 'read')
            problems.push(`${at}.workspace: a pull request's checkout is only for reading.`);
          if (s.workspace.branch)
            problems.push(`${at}.workspace: a checkout is of a branch or of a pull request, not both.`);
        }
        if (s.workspace?.access === 'write' && !s.workspace.branch)
          problems.push(`${at}.workspace: an agent that writes code needs a branch of its own.`);
        if (s.assessment && s.verdict)
          problems.push(`${at}: an agent gives a verdict or an assessment, not both.`);
        if (s.proposeActions && (s.verdict || s.assessment))
          problems.push(`${at}: an agent can’t combine proposeActions with verdict or assessment.`);
        // `trackerAccess` is ignored since 0.71 (TA-23): looking inside the organization follows the tracker's token.
        break;
      case 'post_message':
        checkTemplate(i, s.text, `${at}.text`);
        for (const ref of s.attachFrom) earlier(i, ref, `${at}.attachFrom`);
        break;
      case 'request_approval':
        checkTemplate(i, s.title, `${at}.title`);
        checkTemplate(i, s.details, `${at}.details`);
        if (s.bindBranch) checkTemplate(i, s.bindBranch.branch, `${at}.bindBranch.branch`);
        break;
      case 'condition':
        try {
          for (const ref of referencedSteps(parseExpr(s.if))) earlier(i, ref, `${at}.if`);
        } catch (err) {
          if (err instanceof ExprError) problems.push(`${at}.if: ${err.message}`);
          else throw err;
        }
        if (s.else !== 'stop') {
          const target = ids.get(s.else.skipTo);
          if (target === undefined) problems.push(`${at}.else: there is no step “${s.else.skipTo}”.`);
          else if (target <= i) problems.push(`${at}.else: a condition can only skip ahead.`);
        }
        break;
      case 'open_pull_request':
        checkTemplate(i, s.branch, `${at}.branch`);
        checkTemplate(i, s.title, `${at}.title`);
        checkTemplate(i, s.body, `${at}.body`);
        break;
      case 'http_callback':
        checkTemplate(i, s.body, `${at}.body`);
        break;
      case 'github_comment':
        checkTemplate(i, s.number, `${at}.number`);
        checkTemplate(i, s.text, `${at}.text`);
        break;
      case 'merge_pull_request':
        checkTemplate(i, s.number, `${at}.number`);
        break;
      case 'tracker_update':
      case 'tracker_reply':
      case 'tracker_decision': {
        checkTemplate(i, s.report, `${at}.report`);
        earlier(i, s.from, `${at}.from`);
        // It writes what that step's agent reported (0.69, TA-11; 0.75, TA-25: its reply; 3.12, TA-44: what is put to
        // the person): an agent step that reports an assessment.
        const from = def.steps[ids.get(s.from) ?? -1];
        if (from && ids.get(s.from) !== undefined && (ids.get(s.from) as number) < i)
          if (from.kind !== 'dispatch_agent' || !from.assessment)
            problems.push(`${at}.from: “${s.from}” isn’t an agent step that reports an assessment.`);
        // A reply that tells a decision (3.12, TA-46): an earlier `tracker_decision` step.
        if (s.kind === 'tracker_reply' && s.decision) {
          earlier(i, s.decision, `${at}.decision`);
          const decision = def.steps[ids.get(s.decision) ?? -1];
          if (decision && (ids.get(s.decision) as number) < i && decision.kind !== 'tracker_decision')
            problems.push(`${at}.decision: “${s.decision}” isn’t a step that asks about a feature request.`);
        }
        break;
      }
      case 'connection_actions': {
        earlier(i, s.from, `${at}.from`);
        const from = def.steps[ids.get(s.from) ?? -1];
        if (from && ids.get(s.from) !== undefined && (ids.get(s.from) as number) < i)
          if (from.kind !== 'dispatch_agent' || !from.proposeActions)
            problems.push(`${at}.from: “${s.from}” isn’t an agent step that proposes actions.`);
        break;
      }
      case 'run_action': {
        const problem = directActionProblem(s);
        if (problem) problems.push(`${at}: ${problem}`);
        break;
      }
      case 'house':
        // Only a move off Home Assistant writes house steps: an `on`/`off` on one device, as the step it replaced did.
        if (s.step.command.kind !== 'turn_on' && s.step.command.kind !== 'turn_off')
          problems.push(`${at}: a house step turns a device on or off.`);
        break;
      case 'wait':
        break;
    }
  });
  if (
    def.triggers.some((t) => t.kind === 'home_state' && t.from && t.from.toLowerCase() === t.to.toLowerCase())
  )
    problems.push('triggers: a change of state goes from one state to another.');
  // The server follows a device's own state for these (what a moved `home_state` trigger read), not one attribute.
  if (def.triggers.some((t) => t.kind === 'house' && t.trigger.attribute !== undefined))
    problems.push('triggers: a house trigger follows the device’s own state, without an attribute.');
  if (
    def.triggers.some(
      (t) =>
        t.kind === 'house' && t.trigger.from && t.trigger.from.toLowerCase() === t.trigger.to.toLowerCase(),
    )
  )
    problems.push('triggers: a change of state goes from one state to another.');
  problems.push(...outsiderDefinitionProblems(def));
  return problems;
}

/** Validates a definition from any source (form, JSON, import, an agent's draft). */
export function validateDefinition(value: unknown, now = Date.now()): ValidationResult {
  if (jsonBytes(value) > AUTOMATION_DEFINITION_MAX_BYTES)
    return { ok: false, definition: null, problems: ['This automation is too big (64 KB at most).'] };
  // An action that is never a step on its own is said in plain words, not as an option the schema doesn't know.
  const refused = directDraftProblems(value);
  if (refused.length) return { ok: false, definition: null, problems: refused };
  const parsed = AutomationDefinition.safeParse(value);
  if (!parsed.success) return { ok: false, definition: null, problems: zodProblems(parsed.error) };
  const problems = definitionProblems(parsed.data, now);
  return problems.length
    ? { ok: false, definition: null, problems }
    : { ok: true, definition: parsed.data, problems: [] };
}

/** Parses an exported file (`{whombat: "automation", name, definition}`). */
export function parseAutomationExport(
  value: unknown,
  now = Date.now(),
): { ok: true; file: AutomationExport } | { ok: false; problems: string[] } {
  if (jsonBytes(value) > AUTOMATION_DEFINITION_MAX_BYTES)
    return { ok: false, problems: ['This file is too big (64 KB at most).'] };
  const parsed = AutomationExport.safeParse(value);
  if (!parsed.success) return { ok: false, problems: zodProblems(parsed.error) };
  const problems = definitionProblems(parsed.data.definition, now);
  return problems.length ? { ok: false, problems } : { ok: true, file: parsed.data };
}

/** Which reports a tracker trigger listens to: any (`report`), only bugs (`bug`) or only feature requests (`feature`). */
export function trackerItemKind(kinds: readonly string[] | undefined): 'report' | 'bug' | 'feature' {
  const set = new Set(kinds ?? ['bug', 'feature']);
  if (set.size !== 1) return 'report';
  return set.has('bug') ? 'bug' : 'feature';
}

/**
 * “Message in #bugs · 🐛 in #bugs · Every day at 09:00 · Europe/Amsterdam”. A tracker trigger names its connection's
 * label (0.69), “a tracker connection” when the viewer can't see it. In the viewer's locale when one is given.
 */
export function triggerSummary(
  triggers: readonly AutomationTrigger[],
  conversationTitle: (id: string) => string | undefined = () => undefined,
  connectionLabel: (id: string) => string | undefined = () => undefined,
  locale?: string | null,
): string {
  const tr = coreTranslator(locale);
  const room = (id: string) => conversationTitle(id) ?? tr.t('trigger.privateRoom');
  return triggers
    .map((t) => {
      switch (t.kind) {
        case 'message_posted': {
          const where = room(t.conversationId);
          return t.contains.length
            ? tr.t('trigger.messageWith', {
                word: t.contains[0] ?? '',
                more: t.contains.length > 1 ? '…' : '',
                room: where,
              })
            : tr.t('trigger.message', { room: where });
        }
        case 'reaction_added':
          return tr.t('trigger.reaction', { value: t.value, room: room(t.conversationId) });
        case 'schedule':
          return describeSchedule(t.schedule, t.timeZone, locale);
        case 'github': {
          const what = tr.t(`trigger.github.${t.event}`);
          const failed = t.event === 'checks_completed' && t.checksState === 'failed';
          return tr.t('trigger.github', {
            what: failed ? tr.t('trigger.github.failed', { what }) : what,
            repo: t.repo,
          });
        }
        case 'webhook':
          return tr.t('trigger.webhook');
        case 'manual':
          return tr.t('trigger.manual');
        case 'tracker':
          // “Customer replies in Acme Desk dev” (0.75, TA-31).
          return tr.t('trigger.tracker', {
            what:
              t.event === 'reporter_replied'
                ? tr.t('trigger.tracker.replied')
                : tr.t(`trigger.tracker.${trackerItemKind(t.itemKinds)}`),
            connection: connectionLabel(t.connectionId) ?? tr.t('recipe.tracker.unknown'),
          });
        case 'mail':
          return mailWhenText(t, connectionLabel(t.connectionId), locale);
        case 'thing':
          return thingWhenText(t, locale);
        case 'findmy':
          return findMyWhenText(t, locale);
        case 'home_state':
          return homeWhenText(t, locale);
        case 'protect':
          return protectWhenText(t, locale);
        case 'helpdesk':
          return helpdeskSummary(t, connectionLabel(t.connectionId), locale);
        case 'house':
          return houseWhenText(t, locale);
      }
      return '';
    })
    .join(' · ');
}
