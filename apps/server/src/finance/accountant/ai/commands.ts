/**
 * AI reading of the accountant's files (docs/architecture/finance.md, “The accountant's documents”):
 * - `finance_accountant_ai_start`: Finance's own signer starts a quiet `finance_read` turn for one file that waits for
 *   AI, pinned to its business's model, when the business allows it, the model is ready where the owner agreed, no turn
 *   of it runs and its last attempt ended long enough ago. After `ACCOUNTANT_AI_ATTEMPTS_MAX` turns without a report it
 *   gives up and the file says so; a file without text is given up at once.
 * - `finance_accountant_ai_apply`: called ONLY by `finance_accountant_report` during the file's own live turn, while the
 *   owner's consent still holds. Stores what is kept (core's `applyAccountantAiReport`) as AI's: its facts (source
 *   `ai`), what the file is and AI's explanation; the file's other facts, its filing's and the owner's word stay.
 * - `finance_accountant_ai_stop`: a turn the server refused or Finance stopped (timed out, switched off) ends.
 *
 * Events carry ids, counts, kinds and models only, never what the file says.
 */
import {
  type AccountantFileProblem,
  type AccountantReadState,
  AgentProvider,
  FinanceAccountantFileId,
  FinanceAccountantReportInput,
  FinanceAiModelWhere,
  FinanceAiReadProblem,
  type FinanceDate,
  type VatPeriod,
} from '@whombat/core';
import { applyAccountantAiReport, settingOn } from '@whombat/core/finance';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../../../commit/types';
import type { Db, Tx } from '../../../db/client';
import {
  dispatches,
  financeAccountantFacts,
  financeAccountantFiles,
  financeAdministrations,
  financeDocumentPages,
  principals,
} from '../../../db/schema/index';
import { ensurePersonalDm } from '../../../domain/personal-dm';
import { thePerson } from '../../../domain/the-person';
import { wakeQuietly } from '../../../domain/wake';
import { forbidden, notFound } from '../../../lib/errors';
import { loadAgentRow } from '../../../read/principals';
import { cancelReadTurns } from '../../ai-reading/consent';
import { FINANCE_AI_READ_MAX_MS, FINANCE_AI_READ_QUEUED_MAX_MS } from '../../ai-reading/limits';
import { loadSettingChanges } from '../../dated-settings';
import { emitFinanceHook } from '../../hooks';
import { financeEnabled, publishFinanceChanged, requireFinanceOn } from '../../module';
import { SYSTEM_FINANCE } from '../../principal';
import { regroupAccountant } from '../group';
import { aiReadingOn } from '../rows';
import {
  type AccountantFileRow,
  accountantConsent,
  accountantFileWantsAi,
  accountantReadOfTurn,
  accountantReadRefusal,
  accountantReadThread,
  LIVE_TURN_STATES,
} from './consent';

/** Turns of one ask that may end without a report before Finance stops trying and says so on the file. */
export const ACCOUNTANT_AI_ATTEMPTS_MAX = 3;
/** How long after a turn ended without a report the next may start: a minute, then a quarter of an hour. */
export const ACCOUNTANT_AI_BACKOFF_MS = [60_000, 15 * 60_000] as const;
/**
 * Readings of the accountant's files going at once in one box: a ZIP's Add can leave hundreds waiting, and they go to
 * the model a few at a time so none waits in a queue past its time and the box's other reading isn't held up.
 */
export const ACCOUNTANT_AI_LIVE_PER_BOX = 3;

/** What a turn hears when it calls `finance_accountant_report` without reading one of the accountant's files. */
export const NOT_AN_ACCOUNTANT_READ =
  'finance_accountant_report is only available while quietly reading one of the accountant’s files.';

/** What a reading turn hears when it calls any other tool. */
export const ACCOUNTANT_READ_TOOL_REFUSED =
  'While reading the accountant’s file you may only read it and call finance_accountant_report once.';

/** A file's problems hold at most this many (the file's contract). */
const PROBLEMS_MAX = 20;

const isLive = (state: string) => (LIVE_TURN_STATES as readonly string[]).includes(state);

/** A turn is Finance's own signer's, in this box: the only one that starts or stops these reads by itself. */
async function asFinanceSigner(tx: Tx, ctx: ApplyContext): Promise<string> {
  const [row] = await tx
    .select({ system: principals.system, burrowId: principals.burrowId })
    .from(principals)
    .where(eq(principals.id, ctx.actor.id));
  if (row?.burrowId !== ctx.burrow.id || row.system !== SYSTEM_FINANCE)
    throw forbidden('Only Finance itself reads the accountant’s files with AI.');
  await requireFinanceOn(tx, ctx.burrow.id);
  const owner = await thePerson(tx, ctx.burrow.id);
  if (!owner) throw forbidden('No owner.');
  return owner.id;
}

async function lockFile(tx: Tx, ctx: ApplyContext, fileId: string): Promise<AccountantFileRow | null> {
  const [file] = await tx
    .select()
    .from(financeAccountantFiles)
    .where(and(eq(financeAccountantFiles.id, fileId), eq(financeAccountantFiles.burrowId, ctx.burrow.id)))
    .for('update');
  return file ?? null;
}

/**
 * The turns of the file's current ask, newest first, and those of them that count as attempts: every one but those the
 * owner's consent ended (switched off, another model), which say nothing about whether the model can read the file.
 */
async function turnsOfAsk(tx: Tx, ctx: ApplyContext, file: AccountantFileRow) {
  const all = await tx
    .select({
      id: dispatches.id,
      state: dispatches.state,
      error: dispatches.error,
      finishedAt: dispatches.finishedAt,
    })
    .from(dispatches)
    .where(
      and(
        eq(dispatches.burrowId, ctx.burrow.id),
        eq(dispatches.trigger, 'finance_read'),
        eq(dispatches.threadRootId, accountantReadThread(file.id)),
        file.aiRequestedAt ? gte(dispatches.createdAt, file.aiRequestedAt) : sql`false`,
      ),
    )
    .orderBy(desc(dispatches.createdAt));
  // Ended by consent, or never reached the model before its wait ran out: neither says the model can't read it.
  const attempts = all.filter(
    (t) => !(t.state === 'cancelled' && (t.error === 'stopped' || t.error === 'waited')),
  );
  return { all, attempts };
}

/** A file's problems with what an earlier reading by AI said taken out and `added` put in, within the limit. */
function problemsWith(
  file: AccountantFileRow,
  added: readonly AccountantFileProblem[],
): AccountantFileProblem[] {
  const ours = (p: AccountantFileProblem) =>
    p.code === 'unchecked_fact' ||
    p.code === 'ambiguous_period' ||
    (p.code === 'unreadable' && p.at?.startsWith('ai') === true) ||
    (p.code === 'too_many_facts' && added.some((a) => a.code === 'too_many_facts'));
  const kept = file.problems.filter((p) => !ours(p));
  const out = [...kept];
  for (const p of added) if (!out.some((o) => o.code === p.code && o.at === p.at)) out.push(p);
  return out.slice(0, PROBLEMS_MAX);
}

/** How a file waiting for AI is left when AI can't tell it: unread, saying so; one read before keeps its state. */
const stateAfterNoRead = (file: AccountantFileRow): AccountantReadState =>
  file.readState === 'waits_for_ai' ? 'unread' : file.readState;

/** Gives up AI reading of a file for this ask: it waits for nothing any more and says why. */
async function giveUp(
  tx: Tx,
  ctx: ApplyContext,
  ownerId: string,
  file: AccountantFileRow,
  problem: FinanceAiReadProblem,
): Promise<void> {
  await tx
    .update(financeAccountantFiles)
    .set({
      readState: stateAfterNoRead(file),
      aiRequestedAt: null,
      problems: problemsWith(file, [{ code: 'unreadable', at: `ai:${problem}` }]),
      version: file.version + 1,
      updatedAt: ctx.now,
    })
    .where(eq(financeAccountantFiles.id, file.id));
  await ctx.emit({
    type: 'finance.accountant_ai_read_failed',
    kind: 'System',
    text: null,
    where: null,
    payload: { fileId: file.id, administrationId: file.adminId, problem, gaveUp: true },
  });
  publishFinanceChanged(ctx, ownerId, file.adminId, ['documents']);
}

export const financeAccountantAiStart = defineCommand({
  name: 'finance_accountant_ai_start',
  schema: z.object({
    fileId: FinanceAccountantFileId,
    provider: AgentProvider,
    model: z.string().min(1).max(160),
    /** Where the model takes a file right now (`currentAiRoute`), worked out before the commit; null: unreachable. */
    route: FinanceAiModelWhere.nullable(),
    /** Whether the business's model is ready right now (checked outside the transaction). */
    ready: z.boolean(),
  }),
  async apply(
    tx,
    ctx,
    input,
  ): Promise<{ started: boolean; dispatchId: string | null; gaveUp?: FinanceAiReadProblem }> {
    const ownerId = await asFinanceSigner(tx, ctx);
    const none = { started: false, dispatchId: null };
    const file = await lockFile(tx, ctx, input.fileId);
    if (!file?.adminId || !accountantFileWantsAi(file)) return none;
    // Only on the business's own choice, and only where the owner agreed a file goes: elsewhere it waits.
    const pinned = { provider: input.provider, model: input.model };
    if ((await accountantReadRefusal(tx, ctx.burrow.id, file, pinned, input.route)) !== null || !input.ready)
      return none;

    const { all, attempts } = await turnsOfAsk(tx, ctx, file);
    if (all.some((t) => isLive(t.state))) return none;
    if (attempts.length >= ACCOUNTANT_AI_ATTEMPTS_MAX) {
      await giveUp(tx, ctx, ownerId, file, 'model_failed');
      return { ...none, gaveUp: 'model_failed' };
    }
    const last = attempts[0]?.finishedAt;
    const wait =
      ACCOUNTANT_AI_BACKOFF_MS[Math.min(attempts.length, ACCOUNTANT_AI_BACKOFF_MS.length) - 1] ?? 0;
    if (last && ctx.now.getTime() - last.getTime() < wait) return none;
    // Without text nothing AI says could be checked on its page: the file isn't sent.
    const [text] = await tx
      .select({ page: financeDocumentPages.page })
      .from(financeDocumentPages)
      .where(
        and(
          eq(financeDocumentPages.documentId, file.documentId),
          sql`btrim(${financeDocumentPages.text}) <> ''`,
        ),
      )
      .limit(1);
    if (!text) {
      await giveUp(tx, ctx, ownerId, file, 'unsupported_file');
      return { ...none, gaveUp: 'unsupported_file' };
    }
    // Counted again here, where the box's changes go one at a time: two starts that both found room before either
    // committed would otherwise read one file more than the box allows. The file waits for the next round.
    if ((await liveAccountantReadsInBox(tx, ctx.burrow.id)) >= ACCOUNTANT_AI_LIVE_PER_BOX) return none;

    const owner = await thePerson(tx, ctx.burrow.id);
    const agent = await loadAgentRow(tx, ctx.burrow.id);
    if (!owner?.accountId || !agent) return none;
    const chatId = await ensurePersonalDm(ctx, agent, owner);
    const woken = await wakeQuietly(ctx, {
      agentId: agent.id,
      conversationId: chatId,
      // The file's own thread, which no message has: the turn sees no conversation, posts nothing, and finds its file.
      threadRootId: accountantReadThread(file.id),
      person: owner.accountId,
      trigger: 'finance_read',
      coalesce: false,
      own: true,
      runtime: { provider: input.provider, model: input.model },
    });
    if (!woken) return none;
    await tx
      .update(financeAccountantFiles)
      .set({
        aiRequestedAt: file.aiRequestedAt ?? ctx.now,
        aiAttempts: attempts.length + 1,
        version: file.version + 1,
        updatedAt: ctx.now,
      })
      .where(eq(financeAccountantFiles.id, file.id));
    await ctx.emit({
      type: 'finance.accountant_ai_read_started',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        fileId: file.id,
        administrationId: file.adminId,
        dispatchId: woken.dispatchId,
        provider: input.provider,
        model: input.model,
        attempt: attempts.length + 1,
      },
    });
    publishFinanceChanged(ctx, ownerId, file.adminId, ['documents']);
    return { started: true, dispatchId: woken.dispatchId };
  },
});

/** The VAT cadence a business filed at on each day, from its recorded changes. */
async function vatPeriodOnOf(tx: Tx, admin: { id: string; vatPeriod: VatPeriod }) {
  const changes = (await loadSettingChanges(tx, [admin.id])).get(admin.id) ?? [];
  return (day: FinanceDate) => settingOn<VatPeriod>(changes, 'vatPeriod', day, admin.vatPeriod);
}

/** A file's text by page as its quotes are checked against: page `n` at index `n - 1`. */
async function pagesOf(tx: Tx, documentId: string): Promise<string[]> {
  const rows = await tx
    .select({ page: financeDocumentPages.page, text: financeDocumentPages.text })
    .from(financeDocumentPages)
    .where(eq(financeDocumentPages.documentId, documentId))
    .orderBy(asc(financeDocumentPages.page));
  const pages: string[] = [];
  for (const r of rows) if (r.page >= 1 && r.page <= 10_000) pages[r.page - 1] = r.text;
  return Array.from(pages, (p) => p ?? '');
}

export const financeAccountantAiApply = defineCommand({
  name: 'finance_accountant_ai_apply',
  schema: z.object({
    dispatchId: z.string().min(1).max(64),
    report: FinanceAccountantReportInput,
    /** Where the read's model takes a file right now (`currentAiRoute`), worked out before the commit. */
    route: FinanceAiModelWhere.nullable(),
  }),
  async apply(tx, ctx, input): Promise<{ stored: boolean; kept: number; left: number }> {
    if (ctx.actor.kind !== 'agent') throw forbidden(NOT_AN_ACCOUNTANT_READ);
    if (!(await financeEnabled(tx, ctx.burrow.id))) throw forbidden('Finance is off.');
    const [turn] = await tx
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.id, input.dispatchId), eq(dispatches.burrowId, ctx.burrow.id)));
    const read = turn ? await accountantReadOfTurn(tx, turn) : null;
    if (!turn || !read) throw forbidden(NOT_AN_ACCOUNTANT_READ);
    const owner = await thePerson(tx, ctx.burrow.id);
    if (!owner) throw forbidden('No owner.');
    const nothing = { stored: false, kept: 0, left: input.report.facts?.length ?? 0 };
    const file = await lockFile(tx, ctx, read.file.id);
    // Only the file's live turn reports, once, and only while the owner's consent holds: else nothing it says counts,
    // and a turn still going is stopped.
    const refusal =
      !file || !isLive(turn.state)
        ? 'stopped'
        : await accountantReadRefusal(tx, ctx.burrow.id, file, read, input.route);
    if (refusal || !file?.adminId) {
      await cancelReadTurns(tx, ctx, [turn.id]);
      await ctx.emit({
        type: 'finance.accountant_ai_read_failed',
        kind: 'System',
        text: null,
        where: null,
        payload: { fileId: read.file.id, dispatchId: turn.id, problem: refusal ?? 'stopped' },
      });
      return nothing;
    }

    const [admin] = await tx
      .select({
        id: financeAdministrations.id,
        baseCurrency: financeAdministrations.baseCurrency,
        vatPeriod: financeAdministrations.vatPeriod,
        formKind: financeAdministrations.formKind,
      })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, file.adminId));
    if (!admin) throw notFound('Administration');
    const [pages, facts, vatPeriodOn] = await Promise.all([
      pagesOf(tx, file.documentId),
      tx
        .select({ key: financeAccountantFacts.key, source: financeAccountantFacts.source })
        .from(financeAccountantFacts)
        .where(eq(financeAccountantFacts.fileId, file.id)),
      vatPeriodOnOf(tx, admin),
    ]);
    const others = facts.filter((f) => f.source !== 'ai');
    const applied = applyAccountantAiReport({
      report: input.report,
      pages,
      baseCurrency: admin.baseCurrency,
      vatPeriodOn,
      knownKeys: new Set(others.map((f) => f.key)),
      otherFacts: others.length,
      // What the rules read stays where AI says nothing of it: a print they saw as a copy stays one.
      current: {
        kind: file.kind,
        role: file.role,
        period: file.periodFrom && file.periodTo ? { from: file.periodFrom, to: file.periodTo } : null,
        fiscalYear: file.fiscalYear,
      },
    });

    const base = { aiRequestedAt: null, version: file.version + 1, updatedAt: ctx.now };
    if (applied.privatePerson) {
      // A person's own income tax: nothing AI read of it stays, and it never goes to a model again.
      await tx
        .delete(financeAccountantFacts)
        .where(and(eq(financeAccountantFacts.fileId, file.id), eq(financeAccountantFacts.source, 'ai')));
      await tx
        .update(financeAccountantFiles)
        .set({
          ...base,
          kind: 'income_tax_return',
          topic: 'income_tax',
          // A person's own papers stay only in an eenmanszaak, as when the rules find them.
          ...(admin.formKind === 'eenmanszaak' ? {} : { adminId: null, groupId: null, supersededBy: null }),
          role: applied.role ?? file.role,
          readSource: 'ai',
          readState: stateAfterNoRead(file),
          explanation: null,
          problems: problemsWith(file, [{ code: 'private_person', at: null }]),
        })
        .where(eq(financeAccountantFiles.id, file.id));
    } else if (applied.unreadable) {
      await tx
        .update(financeAccountantFiles)
        .set({
          ...base,
          readState: stateAfterNoRead(file),
          problems: problemsWith(file, [{ code: 'unreadable', at: 'ai' }]),
        })
        .where(eq(financeAccountantFiles.id, file.id));
    } else {
      await tx
        .delete(financeAccountantFacts)
        .where(and(eq(financeAccountantFacts.fileId, file.id), eq(financeAccountantFacts.source, 'ai')));
      if (applied.facts.length > 0)
        await tx.insert(financeAccountantFacts).values(
          applied.facts.map((f) => ({
            burrowId: ctx.burrow.id,
            fileId: file.id,
            key: f.key,
            valueType: f.value.type,
            amount: f.value.type === 'amount' ? f.value.amount : null,
            currency: f.value.type === 'amount' ? f.value.currency : null,
            day: f.value.type === 'date' ? f.value.date : null,
            text: f.value.type === 'text' ? f.value.text : null,
            source: 'ai' as const,
            evidence: f.evidence,
            createdAt: ctx.now,
          })),
        );
      await tx
        .update(financeAccountantFiles)
        .set({
          ...base,
          kind: applied.kind ?? file.kind,
          role: applied.role ?? file.role,
          topic: applied.topic ?? file.topic,
          periodFrom: applied.period?.from ?? null,
          periodTo: applied.period?.to ?? null,
          periodKey: applied.periodKey,
          fiscalYear: applied.fiscalYear,
          explanation: applied.explanation,
          readSource: 'ai',
          readState: 'read',
          problems: problemsWith(file, applied.problems),
        })
        .where(eq(financeAccountantFiles.id, file.id));
    }

    // What AI said it is and when it is about decides its filing, as for a file the rules read.
    if (!applied.unreadable) await regroupAccountant(tx, ctx, admin.id);

    const stored = !applied.unreadable && !applied.privatePerson;
    const kept = stored ? applied.facts.length : 0;
    await ctx.emit({
      type: 'finance.accountant_ai_read_done',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        fileId: file.id,
        administrationId: file.adminId,
        dispatchId: turn.id,
        provider: read.provider,
        model: read.model,
        kind: stored ? applied.kind : null,
        kept,
        left: applied.dropped.length,
        unreadable: applied.unreadable,
      },
    });
    publishFinanceChanged(ctx, owner.id, file.adminId, ['documents', 'reports']);
    if (stored)
      emitFinanceHook(ctx, 'accountantFileRead', {
        burrowId: ctx.burrow.id,
        adminId: file.adminId,
        fileId: file.id,
      });
    return { stored, kept, left: stored ? applied.dropped.length : nothing.left };
  },
});

export const financeAccountantAiStop = defineCommand({
  name: 'finance_accountant_ai_stop',
  schema: z.object({
    dispatchId: z.string().min(1).max(64),
    problem: FinanceAiReadProblem,
    /** Whether to cancel the turn: the claim that refused one ends it itself. */
    turns: z.boolean().default(true),
  }),
  async apply(tx, ctx, input): Promise<{ stopped: boolean }> {
    const ownerId = await asFinanceSigner(tx, ctx);
    const [turn] = await tx
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.id, input.dispatchId), eq(dispatches.burrowId, ctx.burrow.id)));
    const read = turn ? await accountantReadOfTurn(tx, turn) : null;
    if (!turn || !read) return { stopped: false };
    if (input.turns) await cancelReadTurns(tx, ctx, [turn.id]);
    await ctx.emit({
      type: 'finance.accountant_ai_read_failed',
      kind: 'System',
      text: null,
      where: null,
      payload: { fileId: read.file.id, dispatchId: turn.id, problem: input.problem },
    });
    // A file that has no text a model could be given waits for nothing.
    if (input.problem === 'unsupported_file') {
      const file = await lockFile(tx, ctx, read.file.id);
      if (file && accountantFileWantsAi(file)) await giveUp(tx, ctx, ownerId, file, input.problem);
    }
    return { stopped: true };
  },
});

/** How many readings of the box's accountant's files are queued or running. */
export async function liveAccountantReadsInBox(db: Db | Tx, burrowId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(dispatches)
    .where(
      and(
        eq(dispatches.burrowId, burrowId),
        eq(dispatches.trigger, 'finance_read'),
        sql`exists (select 1 from ${financeAccountantFiles} where ${financeAccountantFiles.id} = 'faf_' || substr(${dispatches.threadRootId}, 5))`,
        inArray(dispatches.state, [...LIVE_TURN_STATES]),
      ),
    );
  return row?.n ?? 0;
}

/** The readings of one file still queued or running. */
export async function liveAccountantReads(tx: Tx, burrowId: string, fileId: string): Promise<string[]> {
  const live = await tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(
      and(
        eq(dispatches.burrowId, burrowId),
        eq(dispatches.trigger, 'finance_read'),
        eq(dispatches.threadRootId, accountantReadThread(fileId)),
        inArray(dispatches.state, [...LIVE_TURN_STATES]),
      ),
    );
  return live.map((d) => d.id);
}

/**
 * Stops the readings of one file still queued or running, when the owner moves it, says what it is, makes it a
 * person's own or removes it: a read started for one business never reports into another, nor into a file that left.
 * Returns how many.
 */
export async function stopAccountantFileReads(tx: Tx, ctx: ApplyContext, fileId: string): Promise<number> {
  const stopped = await cancelReadTurns(tx, ctx, await liveAccountantReads(tx, ctx.burrow.id, fileId));
  return stopped.length;
}

/**
 * Stops the readings of a business's files that are still queued or running, when its AI reading is switched off or its
 * model or place changed: the files wait, and are read again once the business reads with AI again. Returns how many.
 */
export async function stopAccountantAiReads(tx: Tx, ctx: ApplyContext, adminId: string): Promise<number> {
  const files = await tx
    .select({ id: financeAccountantFiles.id })
    .from(financeAccountantFiles)
    .where(
      and(
        eq(financeAccountantFiles.burrowId, ctx.burrow.id),
        eq(financeAccountantFiles.adminId, adminId),
        isNotNull(financeAccountantFiles.aiRequestedAt),
      ),
    );
  if (files.length === 0) return 0;
  const live = await tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(
      and(
        eq(dispatches.burrowId, ctx.burrow.id),
        eq(dispatches.trigger, 'finance_read'),
        inArray(
          dispatches.threadRootId,
          files.map((f) => accountantReadThread(f.id)),
        ),
        inArray(dispatches.state, [...LIVE_TURN_STATES]),
      ),
    );
  const stopped = await cancelReadTurns(
    tx,
    ctx,
    live.map((d) => d.id),
  );
  return stopped.length;
}

/**
 * When a business reads with AI (switched on, or another model), the files it got while it didn't and that the rules
 * couldn't tell wait for AI now, as they would have had they come in today: the round reads them. A file AI may never
 * read stays as it is (a person's own, private, refused, its filing's own format or the owner's word), and so does one
 * AI tried already and couldn't read. Returns the files that wait now.
 */
export async function wakeAccountantFilesForAi(
  tx: Tx,
  ctx: ApplyContext,
  ownerId: string,
  adminId: string,
): Promise<string[]> {
  const [admin] = await tx
    .select({ aiReading: financeAdministrations.aiReading })
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, adminId), eq(financeAdministrations.burrowId, ctx.burrow.id)));
  if (!admin || !aiReadingOn(admin.aiReading)) return [];
  const unread = await tx
    .select()
    .from(financeAccountantFiles)
    .where(
      and(
        eq(financeAccountantFiles.burrowId, ctx.burrow.id),
        eq(financeAccountantFiles.adminId, adminId),
        eq(financeAccountantFiles.readState, 'unread'),
        isNull(financeAccountantFiles.removedAt),
        isNull(financeAccountantFiles.privateAt),
      ),
    )
    .for('update');
  const triedByAi = (file: AccountantFileRow) =>
    file.problems.some((p) => p.code === 'unreadable' && p.at?.startsWith('ai') === true);
  // The same test every step of a reading asks, as the file would be once it waits.
  const ids = unread
    .filter((file) => !triedByAi(file) && accountantFileWantsAi({ ...file, readState: 'waits_for_ai' }))
    .map((file) => file.id);
  if (ids.length === 0) return [];
  await tx
    .update(financeAccountantFiles)
    .set({
      readState: 'waits_for_ai',
      version: sql`${financeAccountantFiles.version} + 1`,
      updatedAt: ctx.now,
    })
    .where(inArray(financeAccountantFiles.id, ids));
  // The first few start now; the minute round starts the rest as room comes, a few at a time.
  for (const fileId of ids.slice(0, ACCOUNTANT_AI_LIVE_PER_BOX))
    emitFinanceHook(ctx, 'accountantFileWaitsForAi', { burrowId: ctx.burrow.id, fileId });
  publishFinanceChanged(ctx, ownerId, adminId, ['documents']);
  return ids;
}

/**
 * Ends the readings that went on too long (queued past its window, or running past the time a read may take) or whose
 * consent ended on the way: their turns are cancelled. A file whose turn ended so is tried again by the next start,
 * within its attempts.
 */
export const financeAccountantAiTidy = defineCommand({
  name: 'finance_accountant_ai_tidy',
  schema: z.object({}),
  async apply(tx, ctx): Promise<{ tidied: number }> {
    await asFinanceSigner(tx, ctx);
    const live = await tx
      .select({ turn: dispatches, file: financeAccountantFiles })
      .from(dispatches)
      .innerJoin(
        financeAccountantFiles,
        sql`${financeAccountantFiles.id} = 'faf_' || substr(${dispatches.threadRootId}, 5)`,
      )
      .where(
        and(
          eq(dispatches.burrowId, ctx.burrow.id),
          eq(dispatches.trigger, 'finance_read'),
          inArray(dispatches.state, [...LIVE_TURN_STATES]),
          eq(financeAccountantFiles.burrowId, ctx.burrow.id),
        ),
      );
    const timedOut: string[] = [];
    const waited: string[] = [];
    const stopped: string[] = [];
    const now = ctx.now.getTime();
    for (const { turn, file } of live) {
      const since = turn.state === 'queued' ? turn.createdAt : (turn.claimedAt ?? turn.createdAt);
      const limit = turn.state === 'queued' ? FINANCE_AI_READ_QUEUED_MAX_MS : FINANCE_AI_READ_MAX_MS;
      if (now - since.getTime() > limit) (turn.state === 'queued' ? waited : timedOut).push(turn.id);
      else {
        const provider = turn.runtime?.provider;
        const model = turn.runtime?.model;
        if (!provider || !model) stopped.push(turn.id);
        else if ((await accountantConsent(tx, ctx.burrow.id, file, { provider, model })) === 'stopped')
          stopped.push(turn.id);
      }
    }
    const ended = [
      ...(await cancelReadTurns(tx, ctx, timedOut, 'timed_out')),
      ...(await cancelReadTurns(tx, ctx, waited, 'waited')),
      ...(await cancelReadTurns(tx, ctx, stopped)),
    ];
    const fileOf = new Map(live.map((l) => [l.turn.id, l.file.id]));
    for (const turn of ended)
      await ctx.emit({
        type: 'finance.accountant_ai_read_failed',
        kind: 'System',
        text: null,
        where: null,
        payload: {
          fileId: fileOf.get(turn.id) ?? null,
          dispatchId: turn.id,
          problem: turn.error === 'timed_out' || turn.error === 'waited' ? 'timed_out' : 'stopped',
        },
      });
    return { tidied: ended.length };
  },
});

export const ACCOUNTANT_AI_COMMANDS = [
  financeAccountantAiStart,
  financeAccountantAiApply,
  financeAccountantAiStop,
  financeAccountantAiTidy,
];
