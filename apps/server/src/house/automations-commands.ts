/**
 * Commit-pipeline commands for Whombat House automations.
 *
 * Kept by the house automation service (signed as Whombat's smart-home signer, or as the automation itself when it
 * speaks): who runs an automation and its acknowledgements (`house.automation_ownership`), finished runs with their
 * audit event and watch alerts (`house.automation_record_run`), notices in Chat (`house.automation_notice`,
 * `house.automation_turning_off_notice`), a watering valve or siren that didn't switch off
 * (`house.automation_deadline_alert`), helper values from either engine (`house.automation_helper_sync`) and the
 * server engine's own deadlines and timers (`house.automation_server_state`).
 *
 * The owner's (`house.automations.*` ops): helpers, named sequences, each person's Home/Away/Unknown and the three
 * checks of What Whombat watches.
 *
 * Publishing, switching on or off and deleting a house automation go through the automations commands, which call
 * `applyHouseAutomationChange` and `dropHouseAutomation` in their own transaction.
 */
import {
  type AutomationDefinition,
  AutomationId,
  type AutomationRunStatus,
  type AutomationStepState,
  applyHelperOperationTransition,
  checkHouseForeignStepAllowed,
  checkHouseSequenceAllowed,
  conversationLabel,
  HouseAutomationRunnerKind,
  HouseAutomationWatchCheckId,
  HouseDeadlineId,
  HouseHelperDefinition,
  HouseHelperId,
  HouseHelperOperation,
  HouseHelperState,
  HousePresenceState,
  HouseSequenceDefinition,
  HouseSequenceId,
  HouseServiceAutomationNoticeRecord,
  HouseServiceAutomationRunRecord,
  HouseServiceDeadline,
  initialHelperState,
  newId,
  PrincipalId,
  validateHouseSequenceStructure,
} from '@whombat/core';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createApproval } from '../approvals/create';
import { publishApproval } from '../approvals/engine';
import { automationAgent } from '../automations/authority';
import { smartHomePrincipal } from '../automations/home-triggers';
import { approvalWords } from '../automations/steps/words';
import { publishAutomation, publishRun } from '../automations/store';
import type { ApplyContext } from '../commit/types';
import { defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import {
  approvals,
  automationRunSteps,
  automationRuns,
  automations,
  automationVersions,
  conversations,
  houseAutomationAlerts,
  houseAutomationDeadlines,
  houseAutomationState,
  houseAutomations,
  houseHelpers,
  houseSequences,
  houses,
  principals,
} from '../db/schema/index';
import { briefAgent } from '../domain/agent-brief';
import { postMessage } from '../domain/messages';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson, thePersonAccountId } from '../domain/the-person';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { ApiError, forbidden, notFound } from '../lib/errors';
import { loadConversationRow } from '../read/conversations';
import { loadPrincipalRow } from '../read/principals';
import { toApproval } from '../read/work';
import {
  allowlistRefusalText,
  loadHouseAutomationCatalog,
  placeHouseProgram,
  refusedBySafetyRules,
} from './automations-lookup';
import { houseAutomationsAfterCommit } from './automations-notify';
import {
  firstOwnership,
  type HouseAutomationOwnership,
  type HouseAutomationOwnershipEvent,
  nextOwnership,
} from './automations-state';
import { setHouseAutomationWatch } from './automations-watch';
import { followAdoptedAutomation, forgetBroughtOverItem } from './ha-automations-follow';

type HouseAutomationRowValues = typeof houseAutomations.$inferSelect;

/** House automations are the box owner's, as House is. */
async function requireOwner(tx: Tx, ctx: ApplyContext): Promise<void> {
  const owner = await thePerson(tx, ctx.burrow.id);
  if (!owner || ctx.actor.kind !== 'person' || ctx.actor.id !== owner.id)
    throw ownerOnlyError('House is for the owner of this Whombat only.');
}

/** Only Whombat's smart-home signer keeps house automations in step with their engines. */
async function requireSmartHomeSigner(tx: Tx, actorId: string): Promise<void> {
  if (!smartHomePrincipal.is(await loadPrincipalRow(tx, actorId)))
    throw forbidden('Only Whombat’s smart home signer keeps house automations in step.');
}

async function loadBurrowHouse(tx: Tx, burrowId: string) {
  const [house] = await tx.select().from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) throw notFound('House');
  return house;
}

function ownershipOf(row: HouseAutomationRowValues): HouseAutomationOwnership {
  return {
    owner: row.owner,
    targetRunner: row.targetRunner,
    placementReasons: row.placementReasons,
    state: row.state,
    revision: row.revision,
    houseAckRevision: row.houseAckRevision,
    pendingSince: row.pendingSince,
    turningOffNotifiedAt: row.turningOffNotifiedAt,
  };
}

async function writeOwnership(
  tx: Tx,
  automationId: string,
  next: HouseAutomationOwnership,
  now: Date,
): Promise<void> {
  await tx
    .update(houseAutomations)
    .set({ ...next, updatedAt: now })
    .where(eq(houseAutomations.automationId, automationId));
}

/**
 * A house automation published, switched on or switched off, inside that command's own transaction: where it runs
 * (placement decided on the house as it is now), its new revision, and the engines told after the commit. `offReason`
 * is set only when Whombat switched it off itself; whatever its person does clears it, so it stays as they left it.
 */
export async function applyHouseAutomationChange(
  ctx: ApplyContext,
  automationId: string,
  definition: AutomationDefinition,
  change: { enabled: boolean; newVersion: boolean; offReason?: string | null },
): Promise<void> {
  if (!definition.house) return;
  const [row] = await ctx.tx
    .select()
    .from(houseAutomations)
    .where(eq(houseAutomations.automationId, automationId))
    .for('update');
  const catalog = await loadHouseAutomationCatalog(ctx.tx, ctx.services, ctx.burrow.id);
  const placed = catalog ? placeHouseProgram(definition.house, catalog) : null;
  // Switching off always works, also when a device it names is gone: it keeps where it ran.
  if (change.enabled && !catalog)
    throw new ApiError('bad_request', 'Set up House first.', { details: { code: 'not_found' } });
  if (change.enabled && placed && !placed.ok)
    throw new ApiError('bad_request', placed.problem, { details: { code: 'automation_invalid' } });
  const target = placed?.ok ? placed.runner : (row?.targetRunner ?? 'house');
  const reasons = placed?.ok ? placed.reasons : (row?.placementReasons ?? []);
  const offReason = change.offReason ?? null;
  if (!row) {
    if (!catalog) return;
    await ctx.tx.insert(houseAutomations).values({
      automationId,
      burrowId: ctx.burrow.id,
      houseId: catalog.houseId,
      ...firstOwnership(change.enabled, target, reasons),
      offReason,
      updatedAt: ctx.now,
    });
  } else {
    const next = nextOwnership(
      ownershipOf(row),
      { kind: 'set', enabled: change.enabled, target, reasons, newVersion: change.newVersion },
      ctx.now,
    );
    if (next || row.offReason !== offReason)
      await ctx.tx
        .update(houseAutomations)
        .set({ ...(next ?? {}), offReason, updatedAt: ctx.now })
        .where(eq(houseAutomations.automationId, automationId));
  }
  // One brought over from Home Assistant: its record there says the same, wherever it was switched.
  await followAdoptedAutomation(ctx, automationId, change.enabled);
  houseAutomationsAfterCommit(ctx, automationId);
}

/**
 * A house automation deleted, inside `automation.delete`'s transaction: the server's copy stops at once; one the
 * house service runs stays as “turning off” (out of every list) until it confirmed it stopped, then its row goes.
 */
export async function dropHouseAutomation(ctx: ApplyContext, automationId: string): Promise<void> {
  const [row] = await ctx.tx
    .select()
    .from(houseAutomations)
    .where(eq(houseAutomations.automationId, automationId))
    .for('update');
  if (!row) return;
  if (row.owner === 'house') {
    const next = nextOwnership(
      ownershipOf(row),
      {
        kind: 'set',
        enabled: false,
        target: row.targetRunner,
        reasons: row.placementReasons,
        newVersion: false,
      },
      ctx.now,
    );
    if (next) await writeOwnership(ctx.tx, automationId, next, ctx.now);
  } else {
    await ctx.tx.delete(houseAutomations).where(eq(houseAutomations.automationId, automationId));
  }
  await forgetBroughtOverItem(ctx, automationId);
  houseAutomationsAfterCommit(ctx, automationId);
}

/**
 * What an engine said about an automation (or a placement decided again): the next owner and state. A deleted
 * automation's row goes once nobody runs it any more.
 */
export const houseAutomationOwnership = defineCommand({
  name: 'house.automation_ownership',
  schema: z.object({
    automationId: AutomationId,
    event: z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('placed'),
        target: HouseAutomationRunnerKind,
        reasons: z.array(z.string().max(64)).max(16),
      }),
      z.object({
        kind: z.literal('house_ack'),
        revision: z.number().int().min(1),
        stopped: z.boolean(),
      }),
      z.object({ kind: z.literal('server_stopped') }),
    ]),
  }),
  async apply(tx, ctx, input) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const [row] = await tx
      .select()
      .from(houseAutomations)
      .where(
        and(
          eq(houseAutomations.automationId, input.automationId),
          eq(houseAutomations.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (!row) return { changed: false, state: null };
    const next = nextOwnership(ownershipOf(row), input.event as HouseAutomationOwnershipEvent, ctx.now);
    if (!next) return { changed: false, state: row.state };
    const [auto] = await tx
      .select({ deletedAt: automations.deletedAt })
      .from(automations)
      .where(eq(automations.id, row.automationId));
    if (auto?.deletedAt && next.owner === null) {
      await tx.delete(houseAutomations).where(eq(houseAutomations.automationId, row.automationId));
      return { changed: true, state: null };
    }
    await writeOwnership(tx, row.automationId, next, ctx.now);
    if (!auto?.deletedAt) await publishAutomation(ctx, ctx.burrow.id, row.automationId);
    if (next.state !== row.state)
      await ctx.emit({
        type: 'house.automation.moved',
        kind: 'System',
        text: null,
        where: 'House',
        payload: { automationId: row.automationId, from: row.state, to: next.state, revision: next.revision },
      });
    houseAutomationsAfterCommit(ctx, row.automationId);
    return { changed: true, state: next.state };
  },
});

const runStatusOf = (rec: HouseServiceAutomationRunRecord): AutomationRunStatus =>
  rec.status === 'succeeded' ? 'succeeded' : rec.status === 'failed' ? 'failed' : 'cancelled';

const stepStateOf = (
  outcome: HouseServiceAutomationRunRecord['steps'][number]['outcome'],
): AutomationStepState =>
  outcome === 'succeeded'
    ? 'succeeded'
    : outcome === 'refused'
      ? 'blocked'
      : outcome === 'uncertain'
        ? 'uncertain'
        : outcome === 'skipped'
          ? 'skipped'
          : 'failed';

/**
 * A finished run of a house automation, from the house service or the server engine: one `automation_runs` row with
 * its steps (each house action a `house` step), recorded once per engine run, the audit log's line and the watch
 * alerts. Committed as the automation itself.
 */
export const houseAutomationRecordRun = defineCommand({
  name: 'house.automation_record_run',
  schema: z.object({ run: HouseServiceAutomationRunRecord, runner: HouseAutomationRunnerKind }),
  async apply(tx, ctx, input) {
    const rec = input.run;
    if (!rec.automationId || rec.finishedAt === null) return { runId: null as string | null };
    const [auto] = await tx
      .select()
      .from(automations)
      .where(and(eq(automations.id, rec.automationId), eq(automations.burrowId, ctx.burrow.id)));
    if (!auto) return { runId: null as string | null };
    if (ctx.actor.id !== auto.principalId) throw forbidden('Only the automation records its own runs.');
    if (!auto.currentVersion) return { runId: null as string | null };
    const [ver] = await tx
      .select()
      .from(automationVersions)
      .where(
        and(eq(automationVersions.automationId, auto.id), eq(automationVersions.n, auto.currentVersion)),
      );
    if (!ver) return { runId: null as string | null };

    const triggerKey = `house:${rec.runId}`;
    const [existing] = await tx
      .select({ id: automationRuns.id })
      .from(automationRuns)
      .where(and(eq(automationRuns.automationId, auto.id), eq(automationRuns.triggerKey, triggerKey)));
    if (existing) return { runId: existing.id };

    const status = runStatusOf(rec);
    const refusal = rec.refusalCode ?? rec.steps.find((s) => s.outcome === 'refused')?.refusalCode ?? null;
    const startedAt = new Date(rec.startedAt);
    const finishedAt = new Date(rec.finishedAt);
    const error = refusal
      ? `An action wasn’t allowed (${refusal}).`
      : status === 'failed'
        ? rec.stopReason === 'step_budget_exceeded'
          ? 'It ran too many steps and was stopped.'
          : rec.stopReason === 'repeat_limit_reached'
            ? 'It repeated too many times and was stopped.'
            : 'A house action didn’t work.'
        : null;
    const [{ next } = { next: 1 }] = await tx
      .select({ next: sql<number>`coalesce(max(${automationRuns.number}), 0)::int + 1` })
      .from(automationRuns)
      .where(eq(automationRuns.burrowId, ctx.burrow.id));
    const runId = newId('automationRun');
    await tx.insert(automationRuns).values({
      id: runId,
      burrowId: ctx.burrow.id,
      number: next,
      automationId: auto.id,
      version: auto.currentVersion,
      definition: ver.definition,
      publishedById: ver.publishedById,
      status,
      trigger: {
        kind: 'house',
        summary: `${rec.triggerKind} · ${input.runner === 'house' ? 'house' : 'Whombat'}`.slice(0, 200),
        actorId: null,
        eventId: null,
        messageId: null,
        scheduledFor: null,
      },
      triggerKey,
      scope: {
        house: {
          runner: input.runner,
          engineRunId: rec.runId,
          revision: rec.revision,
          triggerKind: rec.triggerKind,
        },
        ...(rec.stopReason ? { stopReason: rec.stopReason } : {}),
      },
      conversationId: ver.definition.conversationId,
      threadRootId: null,
      causalDepth: 0,
      causalChain: [],
      startedById: null,
      onBehalfOfAccountId: null,
      test: false,
      createdAt: startedAt,
      startedAt,
      finishedAt,
      deadlineAt: finishedAt,
      error,
      updatedAt: ctx.now,
    });
    if (rec.steps.length > 0)
      await tx.insert(automationRunSteps).values(
        rec.steps.map((s, idx) => ({
          runId,
          idx,
          stepId: `house_${s.stepIndex + 1}`,
          kind: 'house' as const,
          name: s.actionKind,
          state: stepStateOf(s.outcome),
          attempt: 1,
          startedAt: new Date(s.at),
          finishedAt: new Date(s.at),
          inputSummary: s.actionKind,
          output: {
            outcome: s.outcome,
            ...(s.refusalCode ? { refusalCode: s.refusalCode } : {}),
            ...(s.errorCode ? { errorCode: s.errorCode } : {}),
            ...(s.deviceId ? { deviceId: s.deviceId } : {}),
            ...(s.capabilityId ? { capabilityId: s.capabilityId } : {}),
            ...(s.commandKind ? { commandKind: s.commandKind } : {}),
            ...(s.brightness !== undefined ? { brightness: s.brightness } : {}),
            ...(s.sceneId ? { sceneId: s.sceneId } : {}),
            ...(s.targets !== undefined ? { targets: s.targets } : {}),
          },
          error: s.refusalCode ?? s.errorCode ?? null,
          updatedAt: ctx.now,
        })),
      );

    // Runs and refusals are in the log (the house's own words are in the run); a refusal is Blocked.
    await ctx.emit({
      type: refusal ? 'house.automation.refused' : 'house.automation.ran',
      kind: refusal ? 'Blocked' : 'System',
      text: refusal
        ? `Stopped “${auto.name}” from doing something automations may not do`
        : `Ran “${auto.name}” ${input.runner === 'house' ? 'in the house' : 'in Whombat'}`,
      where: 'House',
      payload: {
        automationId: auto.id,
        runId,
        engineRunId: rec.runId,
        runner: input.runner,
        revision: rec.revision,
        status,
        ...(refusal ? { refusalCode: refusal } : {}),
        ...(rec.stopReason ? { stopReason: rec.stopReason } : {}),
      },
    });

    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (house) {
      const alert = { burrowId: ctx.burrow.id, houseId: house.id, subject: auto.id, automationId: auto.id };
      if (refusal) {
        await raiseAlert(tx, {
          ...alert,
          checkId: 'house.automation_refused',
          code: refusal,
          detail: error,
          at: finishedAt,
        });
      } else if (status === 'failed') {
        await raiseAlert(tx, {
          ...alert,
          checkId: 'house.automation_failed',
          code: rec.stopReason ?? 'failed',
          detail: error,
          at: finishedAt,
        });
      } else if (status === 'succeeded') {
        await settleAlert(tx, house.id, 'house.automation_failed', auto.id, finishedAt);
        await settleAlert(tx, house.id, 'house.automation_refused', auto.id, finishedAt);
      }
    }
    await publishRun(ctx, runId);
    await publishAutomation(ctx, ctx.burrow.id, auto.id);
    return { runId };
  },
});

async function raiseAlert(
  tx: Tx,
  input: {
    burrowId: string;
    houseId: string;
    checkId: HouseAutomationWatchCheckId;
    subject: string;
    automationId: string | null;
    deviceId?: string | null;
    code: string | null;
    detail: string | null;
    at: Date;
  },
): Promise<boolean> {
  const [open] = await tx
    .select({ id: houseAutomationAlerts.id })
    .from(houseAutomationAlerts)
    .where(
      and(
        eq(houseAutomationAlerts.houseId, input.houseId),
        eq(houseAutomationAlerts.checkId, input.checkId),
        eq(houseAutomationAlerts.subject, input.subject),
        isNull(houseAutomationAlerts.resolvedAt),
      ),
    );
  const values = {
    automationId: input.automationId,
    deviceId: input.deviceId ?? null,
    code: input.code,
    detail: input.detail,
    occurredAt: input.at,
    resolvedAt: null,
  };
  await tx
    .insert(houseAutomationAlerts)
    .values({
      id: newId('incident'),
      burrowId: input.burrowId,
      houseId: input.houseId,
      checkId: input.checkId,
      subject: input.subject,
      ...values,
    })
    .onConflictDoUpdate({
      target: [houseAutomationAlerts.houseId, houseAutomationAlerts.checkId, houseAutomationAlerts.subject],
      set: values,
    });
  return !open;
}

async function settleAlert(
  tx: Tx,
  houseId: string,
  checkId: HouseAutomationWatchCheckId,
  subject: string,
  at: Date,
): Promise<void> {
  await tx
    .update(houseAutomationAlerts)
    .set({ resolvedAt: at })
    .where(
      and(
        eq(houseAutomationAlerts.houseId, houseId),
        eq(houseAutomationAlerts.checkId, checkId),
        eq(houseAutomationAlerts.subject, subject),
        isNull(houseAutomationAlerts.resolvedAt),
      ),
    );
}

/** A watering valve or siren that couldn't be switched off at its deadline (and later, that it is off again). */
export const houseAutomationDeadlineAlert = defineCommand({
  name: 'house.automation_deadline_alert',
  schema: z.object({
    deadlineId: HouseDeadlineId,
    kindOfDeadline: z.enum(['watering', 'siren']),
    deviceId: z.string().min(1).max(80),
    capabilityId: z.string().min(1).max(80),
    automationId: AutomationId.nullable(),
    resolved: z.boolean().default(false),
    at: z.number().int().nonnegative(),
  }),
  async apply(tx, ctx, input) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) return { recorded: false };
    const at = new Date(input.at);
    if (input.resolved) {
      await settleAlert(tx, house.id, 'house.automation_deadline_failed', input.deadlineId, at);
      return { recorded: true };
    }
    const opened = await raiseAlert(tx, {
      burrowId: ctx.burrow.id,
      houseId: house.id,
      checkId: 'house.automation_deadline_failed',
      subject: input.deadlineId,
      automationId: input.automationId,
      deviceId: input.deviceId,
      code: input.kindOfDeadline,
      detail: null,
      at,
    });
    // Each try that fails again is the same trouble: the log says it once, when it starts.
    if (!opened) return { recorded: true };
    await ctx.emit({
      type: 'house.automation.deadline_failed',
      kind: 'Blocked',
      text: `Couldn’t switch off a ${input.kindOfDeadline === 'siren' ? 'siren' : 'watering valve'} at the end of its time`,
      where: 'House',
      payload: {
        deadlineId: input.deadlineId,
        kindOfDeadline: input.kindOfDeadline,
        deviceId: input.deviceId,
        capabilityId: input.capabilityId,
        automationId: input.automationId,
      },
    });
    return { recorded: true };
  },
});

/** The automation's room, else the person's own chat with the assistant. */
export async function noticeRoom(tx: Tx, burrowId: string, conversationId: string | null) {
  if (conversationId) {
    const conv = await loadConversationRow(tx, conversationId);
    if (conv && conv.burrowId === burrowId && !conv.chatArchivedAt) return conv;
  }
  const [dm] = await tx
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.burrowId, burrowId),
        eq(conversations.kind, 'dm'),
        isNull(conversations.taskKey),
        isNull(conversations.chatArchivedAt),
      ),
    )
    .limit(1);
  return dm ?? null;
}

export async function liveDefinitionOf(tx: Tx, automationId: string): Promise<AutomationDefinition | null> {
  const [auto] = await tx
    .select({ currentVersion: automations.currentVersion })
    .from(automations)
    .where(eq(automations.id, automationId));
  if (!auto?.currentVersion) return null;
  const [ver] = await tx
    .select({ definition: automationVersions.definition })
    .from(automationVersions)
    .where(
      and(eq(automationVersions.automationId, automationId), eq(automationVersions.n, auto.currentVersion)),
    );
  return ver?.definition ?? null;
}

/** “14:05” in the box's time zone. */
function clockTime(at: number, timeZone: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit' }).format(
      new Date(at),
    );
  } catch {
    return new Date(at).toISOString().slice(11, 16);
  }
}

/**
 * A house automation's notice in Chat, said by the automation in its own room. One the house service kept while
 * Whombat was away says when it happened.
 */
export const houseAutomationNotice = defineCommand({
  name: 'house.automation_notice',
  schema: z.object({ notice: HouseServiceAutomationNoticeRecord }),
  async apply(tx, ctx, input) {
    const n = input.notice;
    if (!n.automationId) return { messageId: null as string | null };
    const [auto] = await tx
      .select({ principalId: automations.principalId, deletedAt: automations.deletedAt })
      .from(automations)
      .where(and(eq(automations.id, n.automationId), eq(automations.burrowId, ctx.burrow.id)));
    if (!auto || auto.deletedAt) return { messageId: null as string | null };
    if (ctx.actor.id !== auto.principalId) throw forbidden('Only the automation posts its own notices.');
    const definition = await liveDefinitionOf(tx, n.automationId);
    const conv = await noticeRoom(tx, ctx.burrow.id, definition?.conversationId ?? null);
    if (!conv) return { messageId: null as string | null };
    const locale = await burrowLocale(ctx.services, ctx.burrow.id);
    const said = n.title ? `${n.title}: ${n.message}` : n.message;
    const text = n.delayed
      ? tServer(locale, 'automations.house.delayedNotice', {
          time: clockTime(n.occurredAt, ctx.burrow.timeZone ?? 'UTC', locale),
          message: said,
        })
      : said;
    const owner = await thePerson(tx, ctx.burrow.id);
    const posted = await postMessage(ctx, {
      conversation: conv,
      text,
      mentions: n.severity === 'alert' && owner ? [owner.id] : [],
      dispatch: false,
    });
    return { messageId: posted.id };
  },
});

/**
 * “Turning off…” for two minutes while the house service doesn't answer: the automation tells its publisher once, in
 * its own room.
 */
export const houseAutomationTurningOffNotice = defineCommand({
  name: 'house.automation_turning_off_notice',
  schema: z.object({ automationId: AutomationId }),
  async apply(tx, ctx, input) {
    const [row] = await tx
      .select()
      .from(houseAutomations)
      .where(
        and(
          eq(houseAutomations.automationId, input.automationId),
          eq(houseAutomations.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (row?.state !== 'turning_off' || row.turningOffNotifiedAt !== null) return { notified: false };
    const [auto] = await tx
      .select({
        name: automations.name,
        principalId: automations.principalId,
        deletedAt: automations.deletedAt,
      })
      .from(automations)
      .where(eq(automations.id, row.automationId));
    if (!auto) return { notified: false };
    if (ctx.actor.id !== auto.principalId) throw forbidden('Only the automation says this.');
    await tx
      .update(houseAutomations)
      .set({ turningOffNotifiedAt: ctx.now, updatedAt: ctx.now })
      .where(eq(houseAutomations.automationId, row.automationId));
    // A deleted one is out of every list: nobody waits to hear about it.
    if (auto.deletedAt) return { notified: false };
    const definition = await liveDefinitionOf(tx, row.automationId);
    const conv = await noticeRoom(tx, ctx.burrow.id, definition?.conversationId ?? null);
    const owner = await thePerson(tx, ctx.burrow.id);
    if (conv) {
      const locale = await burrowLocale(ctx.services, ctx.burrow.id);
      await postMessage(ctx, {
        conversation: conv,
        text: tServer(locale, 'automations.house.turningOffStalled', { name: auto.name }),
        mentions: owner ? [owner.id] : [],
        dispatch: false,
      });
    }
    await publishAutomation(ctx, ctx.burrow.id, row.automationId);
    return { notified: Boolean(conv) };
  },
});

/** The owner makes, changes, removes or uses a helper (a mode switch, a number, a timer). */
export const houseAutomationHelperSet = defineCommand({
  name: 'house.automation_helper_set',
  schema: z.discriminatedUnion('action', [
    z.object({ action: z.literal('upsert'), definition: HouseHelperDefinition }).strict(),
    z.object({ action: z.literal('remove'), helperId: HouseHelperId }).strict(),
    z
      .object({ action: z.literal('operate'), helperId: HouseHelperId, operation: HouseHelperOperation })
      .strict(),
  ]),
  async apply(tx, ctx, input) {
    await requireOwner(tx, ctx);
    const house = await loadBurrowHouse(tx, ctx.burrow.id);
    const nowMs = ctx.now.getTime();
    if (input.action === 'remove') {
      const gone = await tx
        .delete(houseHelpers)
        .where(and(eq(houseHelpers.id, input.helperId), eq(houseHelpers.houseId, house.id)))
        .returning({ id: houseHelpers.id });
      if (gone.length) {
        await ctx.emit({
          type: 'house.helper.removed',
          kind: 'System',
          text: 'Removed a house helper',
          where: 'House',
          payload: { helperId: input.helperId },
        });
        await forgetBroughtOverItem(ctx, input.helperId);
        houseAutomationsAfterCommit(ctx, null);
      }
      return { helper: null, removed: gone.length > 0 };
    }
    if (input.action === 'upsert') {
      const def = input.definition;
      const [existing] = await tx
        .select()
        .from(houseHelpers)
        .where(eq(houseHelpers.id, def.id))
        .for('update');
      if (existing && existing.houseId !== house.id) throw notFound('House helper');
      // A helper keeps its value through a rename; a new kind starts again.
      const state =
        existing && existing.state.kind === def.kind ? existing.state : initialHelperState(def, nowMs);
      await tx
        .insert(houseHelpers)
        .values({
          id: def.id,
          burrowId: ctx.burrow.id,
          houseId: house.id,
          definition: def,
          state,
          changedAtMs: state.changedAt,
          updatedAt: ctx.now,
        })
        .onConflictDoUpdate({
          target: houseHelpers.id,
          set: { definition: def, state, changedAtMs: state.changedAt, updatedAt: ctx.now },
        });
      await ctx.emit({
        type: 'house.helper.saved',
        kind: 'System',
        text: `Saved the house helper “${def.name}”`,
        where: 'House',
        payload: { helperId: def.id, helperKind: def.kind },
      });
      houseAutomationsAfterCommit(ctx, null);
      return { helper: { definition: def, state } };
    }
    const [existing] = await tx
      .select()
      .from(houseHelpers)
      .where(and(eq(houseHelpers.id, input.helperId), eq(houseHelpers.houseId, house.id)))
      .for('update');
    if (!existing) throw notFound('House helper');
    const moved = applyHelperOperationTransition(existing.definition, existing.state, input.operation, nowMs);
    if (!moved.next) return { helper: { definition: existing.definition, state: existing.state } };
    // Newest wins between the engines: the owner's change is newer than what they hold.
    const state: HouseHelperState = { ...moved.next, changedAt: Math.max(nowMs, existing.changedAtMs + 1) };
    await tx
      .update(houseHelpers)
      .set({ state, changedAtMs: state.changedAt, updatedAt: ctx.now })
      .where(eq(houseHelpers.id, existing.id));
    houseAutomationsAfterCommit(ctx, null, { helperId: existing.id });
    return { helper: { definition: existing.definition, state } };
  },
});

/** A helper value one of the engines changed: newest wins (`changedAt`). */
export const houseAutomationHelperSync = defineCommand({
  name: 'house.automation_helper_sync',
  schema: z.object({
    helperId: HouseHelperId,
    state: HouseHelperState,
    changedAt: z.number().int().nonnegative(),
  }),
  async apply(tx, ctx, input) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const [existing] = await tx
      .select()
      .from(houseHelpers)
      .where(and(eq(houseHelpers.id, input.helperId), eq(houseHelpers.burrowId, ctx.burrow.id)))
      .for('update');
    if (!existing || existing.state.kind !== input.state.kind) return { applied: false, state: null };
    if (existing.changedAtMs >= input.changedAt) return { applied: false, state: existing.state };
    const state: HouseHelperState = { ...input.state, changedAt: input.changedAt };
    await tx
      .update(houseHelpers)
      .set({ state, changedAtMs: input.changedAt, updatedAt: ctx.now })
      .where(eq(houseHelpers.id, existing.id));
    return { applied: true, state };
  },
});

/** The owner makes, changes or removes a named sequence (checked like an automation's steps). */
export const houseAutomationSequenceSet = defineCommand({
  name: 'house.automation_sequence_set',
  schema: z.discriminatedUnion('action', [
    z.object({ action: z.literal('upsert'), sequence: HouseSequenceDefinition }).strict(),
    z.object({ action: z.literal('remove'), sequenceId: HouseSequenceId }).strict(),
  ]),
  async apply(tx, ctx, input) {
    await requireOwner(tx, ctx);
    const house = await loadBurrowHouse(tx, ctx.burrow.id);
    if (input.action === 'remove') {
      const gone = await tx
        .delete(houseSequences)
        .where(and(eq(houseSequences.id, input.sequenceId), eq(houseSequences.houseId, house.id)))
        .returning({ id: houseSequences.id });
      if (gone.length) {
        await forgetBroughtOverItem(ctx, input.sequenceId);
        houseAutomationsAfterCommit(ctx, null);
      }
      return { sequence: null, removed: gone.length > 0 };
    }
    const catalog = await loadHouseAutomationCatalog(tx, ctx.services, ctx.burrow.id);
    if (!catalog) throw notFound('House');
    const [existing] = await tx.select().from(houseSequences).where(eq(houseSequences.id, input.sequence.id));
    if (existing && existing.houseId !== house.id) throw notFound('House sequence');
    // A changed sequence is a new revision: a run of the older one stops at its next step.
    const sequence = {
      ...input.sequence,
      revision: Math.max(input.sequence.revision, (existing?.definition.revision ?? 0) + 1),
    };
    const sequences = new Map(catalog.sequences);
    sequences.set(sequence.id, sequence);
    const structural = validateHouseSequenceStructure(sequence, (id) => sequences.get(id));
    if (structural.length > 0)
      throw new ApiError('bad_request', 'That sequence can’t be saved: it calls itself or goes too deep.', {
        details: { code: 'automation_invalid', problem: structural[0]?.code ?? 'invalid' },
      });
    const allowed = checkHouseSequenceAllowed(sequence, {
      ...catalog.lookup,
      getSequence: (id) => sequences.get(id),
    });
    if (!allowed.allowed)
      throw new ApiError('bad_request', allowlistRefusalText(allowed.code), {
        details: { code: 'automation_not_allowed', refusal: allowed.code },
      });
    await tx
      .insert(houseSequences)
      .values({
        id: sequence.id,
        burrowId: ctx.burrow.id,
        houseId: house.id,
        definition: sequence,
        updatedAt: ctx.now,
      })
      .onConflictDoUpdate({ target: houseSequences.id, set: { definition: sequence, updatedAt: ctx.now } });
    await ctx.emit({
      type: 'house.sequence.saved',
      kind: 'System',
      text: `Saved the house sequence “${sequence.name}”`,
      where: 'House',
      payload: { sequenceId: sequence.id, revision: sequence.revision },
    });
    houseAutomationsAfterCommit(ctx, null);
    return { sequence };
  },
});

/**
 * Someone's Home, Away or Unknown, as house automations see it. The owner sets it here until Whombat works it out
 * itself; either way the engines are told at once.
 */
export const houseAutomationPresenceSet = defineCommand({
  name: 'house.automation_presence_set',
  schema: z.object({ personId: PrincipalId, state: HousePresenceState }),
  async apply(tx, ctx, input) {
    await requireOwner(tx, ctx);
    const house = await loadBurrowHouse(tx, ctx.burrow.id);
    const [person] = await tx
      .select({ id: principals.id, kind: principals.kind })
      .from(principals)
      .where(and(eq(principals.id, input.personId), eq(principals.burrowId, ctx.burrow.id)));
    if (person?.kind !== 'person') throw notFound('Person');
    const [existing] = await tx
      .select()
      .from(houseAutomationState)
      .where(eq(houseAutomationState.houseId, house.id))
      .for('update');
    const presence = { ...(existing?.presence ?? {}), [input.personId]: input.state };
    await tx
      .insert(houseAutomationState)
      .values({ houseId: house.id, burrowId: ctx.burrow.id, presence, updatedAt: ctx.now })
      .onConflictDoUpdate({ target: houseAutomationState.houseId, set: { presence, updatedAt: ctx.now } });
    houseAutomationsAfterCommit(ctx, null, {
      presence: { personId: input.personId, state: input.state, version: ctx.now.getTime() },
    });
    return { personId: input.personId, state: input.state, updatedAt: ctx.at };
  },
});

/** One of the three checks of house automations in What Whombat watches, turned on or off by the owner. */
export const houseAutomationSetWatch = defineCommand({
  name: 'house.automation_set_watch',
  schema: z.object({ checkId: HouseAutomationWatchCheckId, on: z.boolean() }),
  async apply(tx, ctx, input) {
    await requireOwner(tx, ctx);
    const house = await loadBurrowHouse(tx, ctx.burrow.id);
    const changed = await setHouseAutomationWatch(tx, {
      burrowId: ctx.burrow.id,
      houseId: house.id,
      checkId: input.checkId,
      on: input.on,
      byId: ctx.actor.id,
      at: ctx.now,
    });
    if (changed)
      await ctx.emit({
        type: input.on ? 'house.automation.watch_on' : 'house.automation.watch_off',
        kind: 'System',
        text: null,
        where: 'House',
        payload: { checkId: input.checkId },
      });
    return { checkId: input.checkId, on: input.on };
  },
});

/** The server engine's own deadlines, interval anchors, alarm firing start and last active time, kept across restarts. */
export const houseAutomationServerState = defineCommand({
  name: 'house.automation_server_state',
  schema: z.object({
    setDeadline: HouseServiceDeadline.optional(),
    clearDeadlineId: HouseDeadlineId.optional(),
    scheduleAnchor: z
      .object({ key: z.string().min(1).max(160), anchor: z.number().int().nonnegative() })
      .optional(),
    alarmFiringStartedAtMs: z.number().int().nonnegative().nullable().optional(),
    lastActiveAtMs: z.number().int().nonnegative().optional(),
  }),
  async apply(tx, ctx, input) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) return { ok: false };
    if (input.setDeadline) {
      const dl = input.setDeadline;
      await tx
        .insert(houseAutomationDeadlines)
        .values({
          id: dl.id,
          burrowId: ctx.burrow.id,
          houseId: house.id,
          deadline: dl,
          deadlineAt: new Date(dl.deadlineAt),
          updatedAt: ctx.now,
        })
        .onConflictDoUpdate({
          target: houseAutomationDeadlines.id,
          set: { deadline: dl, deadlineAt: new Date(dl.deadlineAt), updatedAt: ctx.now },
        });
    }
    if (input.clearDeadlineId) {
      await tx
        .delete(houseAutomationDeadlines)
        .where(
          and(
            eq(houseAutomationDeadlines.id, input.clearDeadlineId),
            eq(houseAutomationDeadlines.houseId, house.id),
          ),
        );
      // However it ended (switched off at its time, by someone, replaced), the valve or siren is no longer stuck on.
      await settleAlert(tx, house.id, 'house.automation_deadline_failed', input.clearDeadlineId, ctx.now);
    }
    if (
      input.scheduleAnchor !== undefined ||
      input.alarmFiringStartedAtMs !== undefined ||
      input.lastActiveAtMs !== undefined
    ) {
      const [existing] = await tx
        .select()
        .from(houseAutomationState)
        .where(eq(houseAutomationState.houseId, house.id))
        .for('update');
      const scheduleAnchors = { ...(existing?.scheduleAnchors ?? {}) };
      if (input.scheduleAnchor) scheduleAnchors[input.scheduleAnchor.key] = input.scheduleAnchor.anchor;
      const set = {
        scheduleAnchors,
        alarmFiringStartedAtMs:
          input.alarmFiringStartedAtMs !== undefined
            ? input.alarmFiringStartedAtMs
            : (existing?.alarmFiringStartedAtMs ?? null),
        lastActiveAtMs: input.lastActiveAtMs ?? existing?.lastActiveAtMs ?? null,
        updatedAt: ctx.now,
      };
      await tx
        .insert(houseAutomationState)
        .values({ houseId: house.id, burrowId: ctx.burrow.id, presence: existing?.presence ?? {}, ...set })
        .onConflictDoUpdate({ target: houseAutomationState.houseId, set });
    }
    return { ok: true };
  },
});

/**
 * A server-only step of a house automation the server runs: post a message, wake the assistant, or ask the person.
 * Checked again right before it runs: a step that reaches for a house device is refused, whatever was saved.
 */
export const houseAutomationForeignStep = defineCommand({
  name: 'house.automation_foreign_step',
  schema: z.object({
    automationId: AutomationId,
    runId: z.string().min(1).max(80),
    stepIndex: z.number().int().nonnegative(),
    stepKind: z.string().min(1).max(60),
    payload: z.record(z.string(), z.unknown()),
  }),
  async apply(tx, ctx, input) {
    const [auto] = await tx
      .select({ id: automations.id, name: automations.name, principalId: automations.principalId })
      .from(automations)
      .where(and(eq(automations.id, input.automationId), eq(automations.burrowId, ctx.burrow.id)));
    if (!auto) throw notFound('Automation');
    if (ctx.actor.id !== auto.principalId) throw forbidden('Only the automation runs its own steps.');
    const checked = checkHouseForeignStepAllowed(input.stepKind, input.payload);
    if (!checked.ok) return { outcome: 'refused' as const, code: checked.code, approvalId: null };
    const definition = await liveDefinitionOf(tx, auto.id);
    const step = checked.step;
    const conv = await noticeRoom(
      tx,
      ctx.burrow.id,
      ('conversationId' in step.payload ? step.payload.conversationId : undefined) ??
        definition?.conversationId ??
        null,
    );
    if (!conv) return { outcome: 'failed' as const, code: 'no_room', approvalId: null };
    if (step.kind === 'post_message') {
      await postMessage(ctx, { conversation: conv, text: step.payload.text, dispatch: false });
      return { outcome: 'done' as const, code: null, approvalId: null };
    }
    const locale = await burrowLocale(ctx.services, ctx.burrow.id);
    if (step.kind === 'dispatch_agent') {
      // As an automation step asks the assistant: one plain line in the room, the instructions for the assistant
      // only, a turn for the automation's person.
      const agent = await automationAgent(tx, ctx.burrow.id);
      if (!agent) return { outcome: 'failed' as const, code: 'no_assistant', approvalId: null };
      const posted = await postMessage(ctx, {
        conversation: conv,
        text: `@${agent.name} ${tServer(locale, 'automations.house.askAgent', { name: auto.name })}`,
        mentions: [agent.id],
        dispatch: true,
        dispatchTrigger: 'automation',
        onBehalfOfAccountId: await thePersonAccountId(tx, ctx.burrow.id),
      });
      await briefAgent(ctx, { messageId: posted.id, agentId: agent.id, brief: step.payload.prompt });
      return { outcome: 'done' as const, code: null, approvalId: null };
    }
    const { approval } = await createApproval(ctx, {
      keyId: 'approvals.decide',
      action: {
        type: 'custom',
        params: {
          name: tServer(locale, 'automations.house.approvalAction', { name: auto.name }).slice(0, 80),
          keyId: 'approvals.decide',
          data: { automationId: auto.id, runId: input.runId, stepIndex: input.stepIndex },
        },
      },
      decision: null,
      title: step.payload.title,
      ...approvalWords(step.payload.title, step.payload.details),
      target: auto.name.slice(0, 120),
      explainer: tServer(locale, 'automations.house.approvalExplainer', { name: auto.name }).slice(0, 600),
      summary: step.payload.details.slice(0, 600),
      conditions: [],
      involvedIds: [],
      conversation: conv,
      cardText: tServer(locale, 'automations.house.approvalCard', { title: step.payload.title }).slice(
        0,
        4000,
      ),
      askText: tServer(locale, 'automations.house.approvalAsked'),
      where: 'House',
      command: {
        name: 'house.automation_approved',
        input: { automationId: auto.id, runId: input.runId, stepIndex: input.stepIndex },
      },
    });
    return { outcome: 'waiting' as const, code: null, approvalId: approval.id };
  },
});

/**
 * A house automation one of whose devices may no longer be run by automations (made read-only, marked a door or
 * owner-only, a watering or siren limit gone): it is switched off and says so in its room. Checked again here, so a
 * change undone meanwhile leaves it on. Whombat remembers why, to switch it on again once that is allowed.
 */
export const houseAutomationNotAllowed = defineCommand({
  name: 'house.automation_not_allowed',
  schema: z.object({ automationId: AutomationId }),
  async apply(tx, ctx, input) {
    const [auto] = await tx
      .select()
      .from(automations)
      .where(and(eq(automations.id, input.automationId), eq(automations.burrowId, ctx.burrow.id)))
      .for('update');
    if (!auto || auto.deletedAt || auto.status !== 'published') return { switchedOff: false };
    if (ctx.actor.id !== auto.principalId) throw forbidden('Only the automation switches itself off.');
    const definition = await liveDefinitionOf(tx, auto.id);
    if (!definition?.house) return { switchedOff: false };
    const catalog = await loadHouseAutomationCatalog(tx, ctx.services, ctx.burrow.id);
    const placed = catalog ? placeHouseProgram(definition.house, catalog) : null;
    if (!placed || !refusedBySafetyRules(placed)) return { switchedOff: false };
    await tx
      .update(automations)
      .set({ status: 'disabled', nextFireAt: null, updatedAt: ctx.now })
      .where(eq(automations.id, auto.id));
    await applyHouseAutomationChange(ctx, auto.id, definition, {
      enabled: false,
      newVersion: false,
      offReason: placed.ok ? null : placed.code,
    });
    await ctx.emit({
      type: 'automation.disabled',
      kind: 'System',
      text: `Switched off “${auto.name}”: one of its devices may no longer be used by automations`,
      where: 'House',
      payload: { automationId: auto.id, version: auto.currentVersion, reason: 'house_not_allowed' },
    });
    const conv = await noticeRoom(tx, ctx.burrow.id, definition.conversationId ?? null);
    if (conv) {
      const locale = await burrowLocale(ctx.services, ctx.burrow.id);
      const owner = await thePerson(tx, ctx.burrow.id);
      await postMessage(ctx, {
        conversation: conv,
        text: tServer(locale, 'automations.house.notAllowedAnyMore', { name: auto.name }),
        mentions: owner ? [owner.id] : [],
        dispatch: false,
      });
    }
    await publishAutomation(ctx, ctx.burrow.id, auto.id);
    return { switchedOff: true };
  },
});

/**
 * A house automation Whombat switched off because one of its devices could no longer be used, now that it can again:
 * switched back on, saying so in its room. Not one its person switched off, changed or deleted since (that cleared
 * the reason), and only when the house allows it now.
 */
export const houseAutomationAllowedAgain = defineCommand({
  name: 'house.automation_allowed_again',
  schema: z.object({ automationId: AutomationId }),
  async apply(tx, ctx, input) {
    const [auto] = await tx
      .select()
      .from(automations)
      .where(and(eq(automations.id, input.automationId), eq(automations.burrowId, ctx.burrow.id)))
      .for('update');
    if (!auto) return { switchedOn: false };
    if (ctx.actor.id !== auto.principalId) throw forbidden('Only the automation switches itself back on.');
    const [own] = await tx
      .select({ offReason: houseAutomations.offReason })
      .from(houseAutomations)
      .where(eq(houseAutomations.automationId, auto.id))
      .for('update');
    if (!own?.offReason) return { switchedOn: false };
    if (auto.deletedAt || auto.status !== 'disabled') {
      // Deleted or put away some other way since: nothing to switch on, and nothing to look at again.
      await tx
        .update(houseAutomations)
        .set({ offReason: null, updatedAt: ctx.now })
        .where(eq(houseAutomations.automationId, auto.id));
      return { switchedOn: false };
    }
    const definition = await liveDefinitionOf(tx, auto.id);
    if (!definition?.house) return { switchedOn: false };
    const catalog = await loadHouseAutomationCatalog(tx, ctx.services, ctx.burrow.id);
    if (!catalog || !placeHouseProgram(definition.house, catalog).ok) return { switchedOn: false };
    // Its triggers live in its program, which the engines run: no schedule or event cursor of its own here.
    await tx
      .update(automations)
      .set({ status: 'published', scheduleAnchor: ctx.now, updatedAt: ctx.now })
      .where(eq(automations.id, auto.id));
    await applyHouseAutomationChange(ctx, auto.id, definition, { enabled: true, newVersion: false });
    await ctx.emit({
      type: 'automation.enabled',
      kind: 'System',
      text: `Switched “${auto.name}” on again: its devices may be used by automations again`,
      where: 'House',
      payload: { automationId: auto.id, version: auto.currentVersion, reason: 'house_allowed_again' },
    });
    const conv = await noticeRoom(tx, ctx.burrow.id, definition.conversationId ?? null);
    if (conv) {
      const locale = await burrowLocale(ctx.services, ctx.burrow.id);
      await postMessage(ctx, {
        conversation: conv,
        text: tServer(locale, 'automations.house.allowedAgain', { name: auto.name }),
        dispatch: false,
      });
    }
    await publishAutomation(ctx, ctx.burrow.id, auto.id);
    return { switchedOn: true };
  },
});

/**
 * A question a house automation's run asked, closed because that run will never read the answer (it was stopped,
 * changed or moved, or waited a day): it reads as declined by the automation, with an `approval.declined` saying why,
 * so a later yes doesn't seem to do something.
 */
export const houseAutomationQuestionWithdrawn = defineCommand({
  name: 'house.automation_question_withdrawn',
  schema: z.object({
    automationId: AutomationId,
    approvalId: z.string().min(1).max(80),
    why: z.enum(['run_stopped', 'wait_ended']),
  }),
  async apply(tx, ctx, input) {
    const [auto] = await tx
      .select({ principalId: automations.principalId })
      .from(automations)
      .where(and(eq(automations.id, input.automationId), eq(automations.burrowId, ctx.burrow.id)));
    if (!auto) throw notFound('Automation');
    if (ctx.actor.id !== auto.principalId) throw forbidden('Only the automation closes its own questions.');
    const [row] = await tx
      .select()
      .from(approvals)
      .where(
        and(
          eq(approvals.id, input.approvalId),
          eq(approvals.burrowId, ctx.burrow.id),
          eq(approvals.requesterId, ctx.actor.id),
          eq(approvals.state, 'pending'),
        ),
      )
      .for('update');
    if (!row) return { withdrawn: false };
    const [fresh] = await tx
      .update(approvals)
      .set({ state: 'declined', decidedById: ctx.actor.id, decidedAt: ctx.now, updatedAt: ctx.now })
      .where(eq(approvals.id, row.id))
      .returning();
    const conversation = await loadConversationRow(tx, row.conversationId);
    const why =
      input.why === 'run_stopped' ? 'the run that asked stopped' : 'the run stopped waiting for an answer';
    const event = await ctx.emit({
      type: 'approval.declined',
      kind: 'Asks',
      text: `Withdrew request #${row.number}: ${why}`,
      where: conversation ? conversationLabel(conversation) : null,
      aboutId: row.requesterId,
      approvalId: row.id,
      ref: { type: 'approval', number: row.number },
      payload: { approvalId: row.id, decision: 'decline', withdrawn: true, note: null },
    });
    if (fresh) publishApproval(ctx, toApproval(fresh), event.id);
    return { withdrawn: true };
  },
});

/** What a yes to a house automation's question runs: nothing more, the waiting run reads the answer. */
export const houseAutomationApproved = defineCommand({
  name: 'house.automation_approved',
  schema: z.object({
    automationId: AutomationId,
    runId: z.string().min(1).max(80),
    stepIndex: z.number().int().nonnegative(),
  }),
  async apply(_tx, ctx) {
    if (!ctx.approvalId) throw forbidden('This runs only when a person said yes.');
    return { ok: true };
  },
});

export const HOUSE_AUTOMATION_COMMANDS = [
  houseAutomationOwnership,
  houseAutomationRecordRun,
  houseAutomationDeadlineAlert,
  houseAutomationNotice,
  houseAutomationTurningOffNotice,
  houseAutomationHelperSet,
  houseAutomationHelperSync,
  houseAutomationSequenceSet,
  houseAutomationPresenceSet,
  houseAutomationSetWatch,
  houseAutomationServerState,
  houseAutomationForeignStep,
  houseAutomationApproved,
  houseAutomationNotAllowed,
  houseAutomationAllowedAgain,
  houseAutomationQuestionWithdrawn,
];
