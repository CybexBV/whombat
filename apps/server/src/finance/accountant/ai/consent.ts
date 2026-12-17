/**
 * Whether one of the accountant's files may go to its business's AI model now, asked at every step of its reading: when
 * it starts, when its turn is handed to a runner, when the runner fetches its text, right before the AI gateway forwards
 * it, and when the report comes in. A file goes only while it waits for AI, belongs to a business, isn't private,
 * removed, a person's own or refused, its word isn't final already (its filing's own facts, the gateway's answer, the
 * owner's own description), and its business reads with AI with the model the turn is pinned to, at the place the owner
 * agreed to.
 *
 * A reading's turn and its file find each other by the turn's thread: a thread no message has, named after the file
 * (`accountantReadThread`), so nothing is stored between them.
 */
import {
  type AccountantReadSource,
  type AgentProvider,
  type FinanceAiModelWhere,
  type FinanceAiReadProblem,
  idBody,
  sameAiRoute,
} from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { ApplyContext } from '../../../commit/types';
import type { Db, Tx } from '../../../db/client';
import { dispatches, financeAccountantFiles, financeAdministrations } from '../../../db/schema/index';
import type { DispatchRow } from '../../../runtime/context';
import { cancelReadTurns } from '../../ai-reading/consent';
import { financeEnabled } from '../../module';

export type AccountantFileRow = typeof financeAccountantFiles.$inferSelect;

/** The turn states of a reading that hasn't ended. */
export const LIVE_TURN_STATES = ['queued', 'claimed', 'running'] as const;

/** Where a file's word is final: AI never reads over its filing's own facts, the gateway's answer or the owner. */
const FINAL_SOURCES: ReadonlySet<AccountantReadSource> = new Set(['xbrl', 'ixbrl', 'digipoort', 'owner']);

/**
 * The thread of a file's reading turn: the file's own id under the message prefix, a thread no message has. The turn
 * finds its file by it, and the file its turns.
 */
export function accountantReadThread(fileId: string): string {
  return `msg_${idBody(fileId)}`;
}

/** The file a reading turn's thread names, or null for a thread that names none. */
export function fileOfReadThread(threadRootId: string | null): string | null {
  return threadRootId?.startsWith('msg_') ? `faf_${idBody(threadRootId)}` : null;
}

/** A reading's run id, which its files are fetched by (`att_fin_<run>_text`): its turn's own. */
export function accountantReadRunId(dispatchId: string): string {
  return `fai_${idBody(dispatchId)}`;
}

/** Whether a file waits for AI and may ever be read by it (pure; its business's choice is asked apart). */
export function accountantFileWantsAi(file: AccountantFileRow): boolean {
  if (file.removedAt !== null || file.privateAt !== null || file.adminId === null) return false;
  // A person's own papers never go to a model, however they came to be marked so.
  if (file.identifiers.privatePerson || file.kind === 'income_tax_return' || file.topic === 'income_tax')
    return false;
  if (file.problems.some((p) => p.code === 'private_person')) return false;
  if (file.readState === 'refused' || file.readState === 'reading') return false;
  if (file.readSource !== null && FINAL_SOURCES.has(file.readSource)) return false;
  return file.readState === 'waits_for_ai' || file.aiRequestedAt !== null;
}

/** One reading: its file and the model its turn is pinned to. */
export interface AccountantRead {
  dispatchId: string;
  file: AccountantFileRow;
  provider: AgentProvider;
  model: string;
}

/** The accountant's file a `finance_read` turn reads, with the model its turn is pinned to; null when it reads none. */
export async function accountantReadOfTurn(
  db: Db | Tx,
  dispatch: Pick<DispatchRow, 'id' | 'burrowId' | 'trigger' | 'threadRootId' | 'runtime'>,
): Promise<AccountantRead | null> {
  if (dispatch.trigger !== 'finance_read') return null;
  const fileId = fileOfReadThread(dispatch.threadRootId);
  const provider = dispatch.runtime?.provider;
  const model = dispatch.runtime?.model;
  if (!fileId || !provider || !model) return null;
  const [file] = await db
    .select()
    .from(financeAccountantFiles)
    .where(
      and(eq(financeAccountantFiles.id, fileId), eq(financeAccountantFiles.burrowId, dispatch.burrowId)),
    );
  return file ? { dispatchId: dispatch.id, file, provider, model } : null;
}

/**
 * Whether the owner's consent holds for a file read with a model, apart from where the model runs: Finance is on, the
 * file waits for AI and may go, and its business reads with AI with that model. Returns the place the owner agreed to
 * (null when none is recorded), or `stopped`.
 */
export async function accountantConsent(
  db: Db | Tx,
  burrowId: string,
  file: AccountantFileRow,
  pinned: { provider: AgentProvider; model: string },
): Promise<'stopped' | { where: FinanceAiModelWhere | null }> {
  if (!(await financeEnabled(db, burrowId))) return 'stopped';
  if (file.burrowId !== burrowId || !accountantFileWantsAi(file) || !file.adminId) return 'stopped';
  const [admin] = await db
    .select({ aiReading: financeAdministrations.aiReading })
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, file.adminId), eq(financeAdministrations.burrowId, burrowId)));
  const setting = admin?.aiReading;
  if (!setting?.enabled || setting.provider !== pinned.provider || setting.model !== pinned.model)
    return 'stopped';
  return { where: setting.where ?? null };
}

/**
 * Why a file may not go to the model now, or null when it may: `stopped` (Finance is off, the file doesn't wait for AI
 * any more or may never go, its business switched AI reading off or picked another model), `route_changed` (the model
 * runs somewhere else than the owner agreed to), `provider_not_ready` (it can't be reached where it is set up). `route`
 * is where the turn takes the file (its binding), or where a file would go right now.
 */
export async function accountantReadRefusal(
  db: Db | Tx,
  burrowId: string,
  file: AccountantFileRow,
  pinned: { provider: AgentProvider; model: string },
  route: FinanceAiModelWhere | null,
): Promise<FinanceAiReadProblem | null> {
  const consent = await accountantConsent(db, burrowId, file, pinned);
  if (consent === 'stopped') return 'stopped';
  if (!consent.where) return 'route_changed';
  if (!route) return 'provider_not_ready';
  return sameAiRoute(consent.where, route) ? null : 'route_changed';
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
