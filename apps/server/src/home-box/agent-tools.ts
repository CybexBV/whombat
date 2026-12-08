/**
 * Whombat Home MCP tool handlers for the assistant (docs/decisions/home.md HOM-59, HOM-98, HOM-108):
 * - `homebox_read`: reads the linked Home box's rooms, devices, values, rules, runs and scenes over the link's
 *   `agents` job, strictly read-only.
 * - `homebox_draft_rule`: validates a new or changed rule (`RuleDraftInput`), asks the Home box `rules.draft` over
 *   the link, and posts a server-made `homebox_draft` card with the Home box's own plain sentence (`says`).
 * - `homebox_draft_scene`: validates a new or changed scene (`SceneDraftInput`), asks the Home box `scenes.draft`,
 *   and posts a server-made `homebox_draft` card.
 *
 * The assistant NEVER saves, switches on, deletes or applies rules or scenes: `HOME_CALLS` refuses those calls for
 * `agents`, `HomeBoxService.agentAsk` refuses them before sending a frame, and the Home box itself enforces the same
 * rule. Only the person saves a draft in their own sealed Home box session (`rules.save` / `scenes.save`), where a
 * new rule always starts off.
 */
import {
  HOMEBOX_DRAFT_NOT_HERE,
  HOMEBOX_RULES_AUTHORING_GUIDE,
  type HomeBoxDraftBefore,
  type HomeBoxDraftCard,
  type JsonObject,
} from '@whombat/core';
import {
  HOME_CALLS,
  type HomeCallName,
  type HomeError,
  type Lang,
  RuleDetail,
  RuleDraft,
  RuleDraftInput,
  SceneDraft,
  SceneDraftInput,
  ScenesList,
} from '@whombat/home-api/v2';
import type { z } from 'zod';
import { burrowLocale } from '../i18n/locale';
import { badRequest, forbidden, notFound } from '../lib/errors';
import type { ToolContext, ToolHandler } from '../mcp/tools';
import { askedByMember } from '../runtime/asker';
import { outsidersTurn } from '../runtime/person';
import { postHomeBoxDraftCard } from './drafts';
import { homeBoxOf } from './ref';
import type { AgentHomeBox, HomeBoxService } from './service';

const AGENT_DEADLINE_MS = 10_000;

function homeLang(locale: string | null | undefined): Lang {
  return locale?.toLowerCase().startsWith('nl') ? 'nl' : 'en';
}

function issuesOf(error: z.ZodError): string[] {
  return error.issues.slice(0, 8).map((i) => `${i.path.map(String).join('.') || 'input'}: ${i.message}`);
}

/** Turns a Home API error into a short plain-English message the assistant can fix or explain. */
export function formatHomeBoxError(error: HomeError): string {
  switch (error.code) {
    case 'not_linked':
      return 'No Home box is linked to this Whombat.';
    case 'job_off':
      return `The owner hasn’t turned on the Assistant job for this Whombat on the Home box (${error.job}).`;
    case 'not_allowed':
      return `The person linked to this Whombat needs the ${error.need} role on the Home box to do that.`;
    case 'unreachable':
      return 'Can’t reach the Home box right now. Try again once it is back online.';
    case 'not_found':
      return `The Home box couldn’t find that ${error.what}.`;
    case 'not_controllable':
      return `${error.value} can’t be set (${error.why.replace(/_/g, ' ')}).`;
    case 'out_of_range': {
      const r = error.range;
      const hint =
        r.kind === 'number'
          ? `between ${r.min} and ${r.max} ${r.unit} (step ${r.step})`
          : r.kind === 'state'
            ? `one of: ${r.states.join(', ')}`
            : r.kind;
      return `${error.value} is out of range (allowed: ${hint}).`;
    }
    case 'invalid_input':
      return error.paths.length
        ? `Invalid Home box input at: ${error.paths.join(', ')}.`
        : 'The Home box rejected that input as invalid.';
    case 'unknown_call':
      return 'This Home box doesn’t support rules and scenes yet (it needs Home 2.1 or later).';
    case 'unsupported_version':
      return `Home API version mismatch (${error.whoMustUpdate} must update).`;
    case 'too_big':
      return 'That answer was too big for one message; ask for a smaller page or one room.';
    case 'full':
      return `The Home box is at its limit for ${error.what}.`;
    case 'paused':
      return `Control is paused by ${error.by}.`;
    case 'home_assistant':
      return `Home Assistant problem (${error.problem}).`;
    default:
      return `The Home box answered ${error.code}.`;
  }
}

/** Ensures the call runs in the owner's own turn, never an automation, outsiders' or member's turn. */
async function assertOwnerHomeTurn(ctx: ToolContext): Promise<void> {
  const turn = ctx.dispatch;
  if (
    turn.trigger === 'automation' ||
    turn.trigger === 'feedback' ||
    turn.trigger === 'ahead' ||
    turn.trigger === 'update_note' ||
    turn.trigger === 'finance_read' ||
    turn.capped ||
    outsidersTurn(turn)
  ) {
    throw forbidden(HOMEBOX_DRAFT_NOT_HERE);
  }
  if (await askedByMember(ctx.services.db, turn)) {
    throw forbidden(HOMEBOX_DRAFT_NOT_HERE);
  }
}

/** Picks which linked Home box (with `agents` job) to talk to, or returns a clear problem message. */
function pickAgentBox(
  homeBox: HomeBoxService | null,
  requestedBox: string | undefined,
  requireExplicitWhenMultiple: boolean,
):
  | { ok: true; homeBox: HomeBoxService; target: AgentHomeBox; boxes: AgentHomeBox[] }
  | { ok: false; problem: string } {
  if (!homeBox) {
    return { ok: false, problem: 'No Home box is linked to this Whombat.' };
  }
  const boxes = homeBox.agentBoxes();
  if (boxes.length === 0) {
    return {
      ok: false,
      problem: 'No linked Home box on this Whombat has the Assistant job turned on.',
    };
  }
  if (requestedBox) {
    const match = boxes.find((b) => b.box === requestedBox);
    if (!match) {
      return {
        ok: false,
        problem: `This Whombat has no linked Home box ${requestedBox} with the Assistant job turned on.`,
      };
    }
    return { ok: true, homeBox, target: match, boxes };
  }
  if (requireExplicitWhenMultiple && boxes.length > 1) {
    const names = boxes.map((b) => `${b.name} (${b.box})`).join(', ');
    return {
      ok: false,
      problem: `This Whombat links more than one Home box (${names}). Pass box to choose which one.`,
    };
  }
  return { ok: true, homeBox, target: boxes[0] as AgentHomeBox, boxes };
}

/** Read-only Home box calls exposed by `homebox_read`. Never includes save, switch, delete, apply or control. */
const READ_CALLS = {
  overview: 'overview',
  room: 'room',
  devices: 'devices',
  device: 'device',
  rules: 'rules',
  rule: 'rule',
  rule_runs: 'rules.runs',
  scenes: 'scenes',
} as const satisfies Record<string, HomeCallName>;

export const homeboxReadTool: ToolHandler<'homebox_read'> = async (ctx, input) => {
  await assertOwnerHomeTurn(ctx);
  const picked = pickAgentBox(homeBoxOf(ctx.services), input.box, false);
  if (!picked.ok) throw notFound(picked.problem);

  const { homeBox, target, boxes } = picked;
  const call = READ_CALLS[input.what];
  if (HOME_CALLS[call].since > 0 && !target.rulesSupported) {
    throw badRequest('This Home box doesn’t support rules and scenes yet (it needs Home 2.1 or later).');
  }

  let callInput: Record<string, unknown>;
  switch (input.what) {
    case 'overview':
      callInput = {};
      break;
    case 'room':
      if (!input.room) throw badRequest('Pass room (a room id from overview) when reading what:"room".');
      callInput = { room: input.room };
      break;
    case 'devices':
      callInput = {
        ...(input.room ? { room: input.room } : {}),
        ...(input.kind ? { kind: input.kind } : {}),
        ...(input.after ? { after: input.after } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      };
      break;
    case 'device':
      if (!input.device)
        throw badRequest('Pass device (a device id from room or devices) for what:"device".');
      callInput = { device: input.device };
      break;
    case 'rules':
    case 'scenes':
      callInput = {
        ...(input.room ? { room: input.room } : {}),
        ...(input.after ? { after: input.after } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      };
      break;
    case 'rule':
      if (!input.rule) throw badRequest('Pass rule (a rule id hr_… from what:"rules") for what:"rule".');
      callInput = { rule: input.rule };
      break;
    case 'rule_runs':
      if (!input.rule) throw badRequest('Pass rule (a rule id hr_… from what:"rules") for what:"rule_runs".');
      callInput = {
        rule: input.rule,
        ...(input.after ? { after: input.after } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      };
      break;
  }

  const lang = homeLang(await burrowLocale(ctx.services, ctx.burrowId));
  const answer = await homeBox.agentAsk(call, callInput, lang, {
    box: target.box,
    deadlineMs: AGENT_DEADLINE_MS,
  });
  if (!answer.ok) {
    throw badRequest(formatHomeBoxError(answer.error));
  }
  const checked = HOME_CALLS[call].output.safeParse(answer.output);
  if (!checked.success) {
    throw badRequest('The Home box returned an unexpected shape.');
  }

  const includeGuide = input.what === 'rules' || input.what === 'scenes' || input.what === 'overview';
  return {
    boxes: boxes.map((b) => ({
      box: b.box,
      name: b.name,
      role: b.role,
      connected: b.connected,
      rulesSupported: b.rulesSupported,
    })),
    box: target.box,
    boxName: target.name,
    what: input.what,
    data: checked.data as JsonObject,
    ...(includeGuide ? { guide: HOMEBOX_RULES_AUTHORING_GUIDE } : {}),
  };
};

function ruleProblems(ruleId: string | null, problems: string[]) {
  return {
    status: 'ok' as const,
    draftId: null,
    ruleId,
    messageId: null,
    says: null,
    willBe: null,
    until: null,
    problems,
  };
}

function sceneProblems(sceneId: string | null, problems: string[]) {
  return {
    status: 'ok' as const,
    draftId: null,
    sceneId,
    messageId: null,
    says: null,
    until: null,
    problems,
  };
}

export const homeboxDraftRuleTool: ToolHandler<'homebox_draft_rule'> = async (ctx, input) => {
  await assertOwnerHomeTurn(ctx);
  const picked = pickAgentBox(homeBoxOf(ctx.services), input.box, true);
  if (!picked.ok) return ruleProblems(input.rule ?? null, [picked.problem]);

  const { homeBox, target } = picked;
  if (!target.rulesSupported) {
    return ruleProblems(input.rule ?? null, [
      'This Home box doesn’t support rules and scenes yet (it needs Home 2.1 or later).',
    ]);
  }

  // Strictly validate the rule body against the Home API 2.1 contract before asking the Home box.
  const draftPayload = {
    ...(input.rule ? { rule: input.rule } : {}),
    name: input.name,
    body: input.body,
    takesOver: input.takesOver,
  };
  const valid = RuleDraftInput.safeParse(draftPayload);
  if (!valid.success) {
    return ruleProblems(input.rule ?? null, issuesOf(valid.error));
  }

  const lang = homeLang(await burrowLocale(ctx.services, ctx.burrowId));

  // For a change to an existing rule, read its current sentence first so the card shows “Before”.
  let before: HomeBoxDraftBefore | null = null;
  if (valid.data.rule) {
    const existing = await homeBox.agentAsk('rule', { rule: valid.data.rule }, lang, {
      box: target.box,
      deadlineMs: AGENT_DEADLINE_MS,
    });
    if (!existing.ok) {
      return ruleProblems(valid.data.rule, [formatHomeBoxError(existing.error)]);
    }
    const parsedExisting = RuleDetail.safeParse(existing.output);
    if (!parsedExisting.success) {
      return ruleProblems(valid.data.rule, ['Could not read the existing rule from the Home box.']);
    }
    before = { name: parsedExisting.data.name, says: parsedExisting.data.says };
  }

  // Draft on the Home box over the `agents` link (validates devices, ranges, scenes, role).
  const drafted = await homeBox.agentAsk('rules.draft', valid.data, lang, {
    box: target.box,
    deadlineMs: AGENT_DEADLINE_MS,
  });
  if (!drafted.ok) {
    return ruleProblems(valid.data.rule ?? null, [formatHomeBoxError(drafted.error)]);
  }
  const parsedDraft = RuleDraft.safeParse(drafted.output);
  if (!parsedDraft.success) {
    return ruleProblems(valid.data.rule ?? null, [
      'The Home box returned an invalid draft; nothing was posted.',
    ]);
  }
  const draft = parsedDraft.data;

  // Defense-in-depth: a new rule MUST start off (HOM-98).
  if (draft.rule === null && draft.willBe !== 'off') {
    return ruleProblems(null, ['A new automation must start switched off; refusing to post this draft.']);
  }

  const card: HomeBoxDraftCard = {
    kind: 'homebox_draft',
    draftKind: 'rule',
    box: target.box,
    boxName: target.name,
    draftId: draft.draft,
    targetId: draft.rule,
    name: draft.name,
    says: draft.says,
    before,
    willBe: draft.willBe,
    rooms: draft.rooms,
    sets: draft.sets,
    takesOver: draft.takesOver.map((c) => ({ entity: c.entity, name: c.name })),
    until: draft.until,
    state: 'waiting',
    savedId: null,
    savedOn: null,
    decidedById: null,
    decidedAt: null,
  };

  const committed = await ctx.services.pipeline.commit(
    postHomeBoxDraftCard,
    {
      dispatchId: ctx.dispatch.id,
      card,
      ...(input.message ? { message: input.message } : {}),
    },
    { burrowId: ctx.burrowId, actorId: ctx.agentId, onBehalfOf: ctx.onBehalfOf },
  );
  if (committed.status !== 'ok') {
    return committed.status === 'pending_approval'
      ? {
          status: 'pending_approval',
          approvalId: committed.approvalId,
          approvalNumber: committed.approvalNumber,
          eventId: committed.eventId,
          message: committed.message,
        }
      : {
          status: 'blocked',
          keyNeeded: committed.keyNeeded,
          eventId: committed.eventId,
          message: committed.message,
        };
  }

  return {
    status: 'ok',
    draftId: draft.draft,
    ruleId: draft.rule,
    messageId: committed.result.messageId,
    says: draft.says,
    willBe: draft.willBe,
    until: draft.until,
    problems: [],
  };
};

/** Finds an existing scene across pages of `scenes` so a scene change card can show “Before”. */
async function findExistingScene(
  homeBox: HomeBoxService,
  box: AgentHomeBox['box'],
  sceneId: string,
  lang: Lang,
): Promise<{ ok: true; before: HomeBoxDraftBefore } | { ok: false; problem: string }> {
  let after: string | undefined;
  for (let page = 0; page < 5; page++) {
    const answer = await homeBox.agentAsk('scenes', { limit: 100, ...(after ? { after } : {}) }, lang, {
      box,
      deadlineMs: AGENT_DEADLINE_MS,
    });
    if (!answer.ok) return { ok: false, problem: formatHomeBoxError(answer.error) };
    const parsed = ScenesList.safeParse(answer.output);
    if (!parsed.success) return { ok: false, problem: 'Could not read scenes from the Home box.' };
    const found = parsed.data.scenes.find((s) => s.scene === sceneId);
    if (found) return { ok: true, before: { name: found.name, says: found.says } };
    if (!parsed.data.next) break;
    after = parsed.data.next;
  }
  return { ok: false, problem: 'The Home box couldn’t find that scene.' };
}

export const homeboxDraftSceneTool: ToolHandler<'homebox_draft_scene'> = async (ctx, input) => {
  await assertOwnerHomeTurn(ctx);
  const picked = pickAgentBox(homeBoxOf(ctx.services), input.box, true);
  if (!picked.ok) return sceneProblems(input.scene ?? null, [picked.problem]);

  const { homeBox, target } = picked;
  if (!target.rulesSupported) {
    return sceneProblems(input.scene ?? null, [
      'This Home box doesn’t support rules and scenes yet (it needs Home 2.1 or later).',
    ]);
  }

  const draftPayload = {
    ...(input.scene ? { scene: input.scene } : {}),
    name: input.name,
    room: input.room,
    sets: input.sets,
  };
  const valid = SceneDraftInput.safeParse(draftPayload);
  if (!valid.success) {
    return sceneProblems(input.scene ?? null, issuesOf(valid.error));
  }

  const lang = homeLang(await burrowLocale(ctx.services, ctx.burrowId));

  let before: HomeBoxDraftBefore | null = null;
  if (valid.data.scene) {
    const existing = await findExistingScene(homeBox, target.box, valid.data.scene, lang);
    if (!existing.ok) return sceneProblems(valid.data.scene, [existing.problem]);
    before = existing.before;
  }

  const drafted = await homeBox.agentAsk('scenes.draft', valid.data, lang, {
    box: target.box,
    deadlineMs: AGENT_DEADLINE_MS,
  });
  if (!drafted.ok) {
    return sceneProblems(valid.data.scene ?? null, [formatHomeBoxError(drafted.error)]);
  }
  const parsedDraft = SceneDraft.safeParse(drafted.output);
  if (!parsedDraft.success) {
    return sceneProblems(valid.data.scene ?? null, [
      'The Home box returned an invalid scene draft; nothing was posted.',
    ]);
  }
  const draft = parsedDraft.data;

  const card: HomeBoxDraftCard = {
    kind: 'homebox_draft',
    draftKind: 'scene',
    box: target.box,
    boxName: target.name,
    draftId: draft.draft,
    targetId: draft.scene,
    name: draft.name,
    says: draft.says,
    before,
    willBe: null,
    rooms: draft.room ? [draft.room] : [],
    sets: draft.sets.map((s) => `${s.device}.${s.control}`),
    takesOver: [],
    until: draft.until,
    state: 'waiting',
    savedId: null,
    savedOn: null,
    decidedById: null,
    decidedAt: null,
  };

  const committed = await ctx.services.pipeline.commit(
    postHomeBoxDraftCard,
    {
      dispatchId: ctx.dispatch.id,
      card,
      ...(input.message ? { message: input.message } : {}),
    },
    { burrowId: ctx.burrowId, actorId: ctx.agentId, onBehalfOf: ctx.onBehalfOf },
  );
  if (committed.status !== 'ok') {
    return committed.status === 'pending_approval'
      ? {
          status: 'pending_approval',
          approvalId: committed.approvalId,
          approvalNumber: committed.approvalNumber,
          eventId: committed.eventId,
          message: committed.message,
        }
      : {
          status: 'blocked',
          keyNeeded: committed.keyNeeded,
          eventId: committed.eventId,
          message: committed.message,
        };
  }

  return {
    status: 'ok',
    draftId: draft.draft,
    sceneId: draft.scene,
    messageId: committed.result.messageId,
    says: draft.says,
    until: draft.until,
    problems: [],
  };
};

export const HOMEBOX_TOOL_HANDLERS = {
  homebox_read: homeboxReadTool,
  homebox_draft_rule: homeboxDraftRuleTool,
  homebox_draft_scene: homeboxDraftSceneTool,
} as const;
