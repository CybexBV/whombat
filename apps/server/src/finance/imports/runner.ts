/**
 * Runs an import in the background (docs/architecture/finance.md, Imports): the file is read once, outside any
 * transaction, cut into chunks (`plan.ts`), and each chunk is committed as its own short command, as the person who
 * ran the import. The import's `progress` says which chunk is next, so an import stopped by a restart goes on from
 * there when the server starts again (`resumeFinanceImports`). One burrow's imports run one after another.
 *
 * A failure ends the import as `failed` with its code; running it again goes on where it stopped.
 */
import type { JsonObject } from '@whombat/core';
import { MoneyRangeError } from '@whombat/core/finance';
import { and, asc, eq } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import { financeAdministrations, financeImports } from '../../db/schema/index';
import { ApiError } from '../../lib/errors';
import type { Services } from '../../services';
import { statementFiles } from '../bank/camt';
import {
  financeFailImport,
  financeFinishImport,
  financeImportChunk,
  financeStageOpeningDates,
} from '../commands/imports';
import { loggedError } from '../log';
import { documentBytes, documentOf } from './document';
import { planImport } from './plan';
import { chunkSizes } from './sizes';
import { importNext } from './work';

/** One burrow's imports run one after another: a later one may compare itself with what an earlier one posted. */
const importKey = (burrowId: string) => `finance-import:${burrowId}`;

export interface RunOptions {
  /** Stop after committing this many chunks, leaving the import running (tests stand in for a restart this way). */
  maxChunks?: number;
  /** Stop after the last chunk, before the import finishes (tests look at what its chunks alone did). */
  holdFinish?: boolean;
}

export type RunOutcome = 'done' | 'failed' | 'stopped' | 'idle';

/** Hands an import that was just started to the runner, after its command commits. */
export function scheduleImport(
  ctx: Pick<ApplyContext, 'background' | 'services'>,
  burrowId: string,
  importId: string,
): void {
  const services = ctx.services;
  ctx.background(
    'finance import',
    async () => {
      await runImport(services, burrowId, importId);
    },
    importKey(burrowId),
  );
}

/**
 * Every import that was running when the server stopped goes on, oldest first; with `burrowId`, only that box's.
 * Returns how many. An import whose runner is still going waits behind it in the box's queue and then finds nothing
 * left to do.
 */
export async function resumeFinanceImports(services: Services, burrowId?: string): Promise<number> {
  const running = await services.db
    .select({ id: financeImports.id, burrowId: financeImports.burrowId })
    .from(financeImports)
    .where(
      burrowId
        ? and(eq(financeImports.status, 'running'), eq(financeImports.burrowId, burrowId))
        : eq(financeImports.status, 'running'),
    )
    .orderBy(asc(financeImports.createdAt), asc(financeImports.id));
  for (const r of running)
    services.background.serial(importKey(r.burrowId), 'finance import', () =>
      runImport(services, r.burrowId, r.id),
    );
  return running.length;
}

/**
 * After Finance is turned on, the box's imports that the switch stopped between two chunks go on. Turning it off
 * refuses the next chunk and the failure alike, so such an import is still `running` with nobody running it.
 */
export function resumeImportsWhenOn(
  ctx: Pick<ApplyContext, 'background' | 'services'>,
  burrowId: string,
): void {
  const services = ctx.services;
  ctx.background('finance imports go on', async () => {
    await resumeFinanceImports(services, burrowId);
  });
}

/** What a refusal says, as the code an import keeps. */
function failureOf(err: unknown): { code: string; problems: JsonObject[] } {
  if (err instanceof MoneyRangeError) return { code: 'unreadable', problems: [] };
  if (err instanceof ApiError) {
    const details = (err.extra.details ?? {}) as { code?: string; problems?: JsonObject[] };
    return {
      code: details.code ?? err.code,
      problems: Array.isArray(details.problems) ? details.problems.slice(0, 200) : [],
    };
  }
  return { code: 'internal', problems: [] };
}

export async function runImport(
  services: Services,
  burrowId: string,
  importId: string,
  options: RunOptions = {},
): Promise<RunOutcome> {
  const [imp] = await services.db.select().from(financeImports).where(eq(financeImports.id, importId));
  if (!imp || imp.burrowId !== burrowId || imp.status !== 'running') return 'idle';
  const next = importNext(imp.progress.next);
  const actorId = next.ranBy ?? imp.createdBy;
  if (!actorId) return 'idle';
  const as = { burrowId, actorId };
  try {
    const [admin] = await services.db
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, imp.adminId));
    if (!admin)
      throw new ApiError('not_found', 'Administration not found.', { details: { code: 'not_found' } });
    const document = await documentOf(services.db, burrowId, imp.documentId);
    const bytes = await documentBytes(services, document);
    if (!bytes) throw new ApiError('not_found', 'The file is missing.', { details: { code: 'unreadable' } });
    const plan = await planImport(
      services.db,
      imp,
      admin,
      bytes,
      chunkSizes(next.chunkRows),
      next.options.period ?? null,
      statementFiles(services, burrowId),
    );
    let index = 0;
    let committed = 0;
    for await (const chunk of plan.chunks) {
      if (index < next.chunk) {
        // Written before this runner went on with it, maybe by a release that kept no due dates: its dates are staged
        // again, so the set is whole when the import finishes.
        if (chunk.work.type === 'opening' && chunk.work.items) {
          const staged = await services.pipeline.commit(
            financeStageOpeningDates,
            { importId, chunk: index, work: chunk.work },
            as,
          );
          if (staged.status !== 'ok' || staged.result.skipped) return 'idle';
        }
        index++;
        continue;
      }
      if (options.maxChunks !== undefined && committed >= options.maxChunks) return 'stopped';
      const result = await services.pipeline.commit(
        financeImportChunk,
        {
          importId,
          chunk: index,
          total: plan.total,
          rows: chunk.rows,
          work: chunk.work,
        },
        as,
      );
      // Someone else moved it on (another runner, or it was ended): this runner stops.
      if (result.status !== 'ok' || result.result.skipped) return 'idle';
      index++;
      committed++;
    }
    if (options.holdFinish) return 'stopped';
    const finished = await services.pipeline.commit(financeFinishImport, { importId, chunk: index }, as);
    return finished.status === 'ok' && finished.result.status === 'done' ? 'done' : 'idle';
  } catch (err) {
    const failure = failureOf(err);
    services.log.warn({ importId, code: failure.code, err: loggedError(err) }, 'finance import failed');
    await services.pipeline
      .commit(
        financeFailImport,
        { importId, code: failure.code.slice(0, 60), problems: failure.problems },
        as,
      )
      .catch((e: unknown) =>
        services.log.warn({ importId, err: loggedError(e) }, 'finance import: the failure wasn’t kept'),
      );
    return 'failed';
  }
}
