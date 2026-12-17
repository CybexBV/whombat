/**
 * The background side of AI reading of the accountant's files: a file that waits for AI is read as soon as it says so
 * (`accountantFileWaitsForAi`) when its business allows it, and every minute a round starts those still waiting (a
 * business that switched AI reading on since, a model that became ready, a turn that ended without a report and may be
 * tried again) and ends the turns that went on too long or lost their consent.
 */
import type { FinanceAiReadProblem } from '@whombat/core';
import { and, asc, eq, isNotNull, isNull, notInArray, or, sql } from 'drizzle-orm';
import {
  dispatches,
  financeAccountantFiles,
  financeAdministrations,
  financeModule,
} from '../../../db/schema/index';
import { thePerson } from '../../../domain/the-person';
import { loadAgentRow } from '../../../read/principals';
import { providerReadiness } from '../../../runtime/readiness';
import type { Services } from '../../../services';
import { resolveAiModelInfo } from '../../ai-reading/models';
import { onFinanceHook } from '../../hooks';
import { loggedError } from '../../log';
import { financeEnabled } from '../../module';
import { financePrincipal } from '../../principal';
import { financeAccountantAiStart, financeAccountantAiStop, financeAccountantAiTidy } from './commands';
import { accountantFileWantsAi, LIVE_TURN_STATES } from './consent';

/** Files started per round, so a box with many waiting starts them over a few rounds. */
const FILES_PER_ROUND = 20;
/**
 * Waiting files a round looks at to start that many: some may still wait out the pause after a try, and those never
 * hold up the ones behind them.
 */
const FILES_LOOKED_AT = 200;
/**
 * Readings of the accountant's files going at once in one box: a ZIP's Add can leave hundreds waiting, and they go to
 * the model a few at a time so none waits in a queue past its time and the box's other reading isn't held up.
 */
const LIVE_PER_BOX = 3;

async function liveReadsOf(services: Services, burrowId: string): Promise<number> {
  const [row] = await services.db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(dispatches)
    .where(
      and(
        eq(dispatches.burrowId, burrowId),
        eq(dispatches.trigger, 'finance_read'),
        sql`exists (select 1 from ${financeAccountantFiles} where ${financeAccountantFiles.id} = 'faf_' || substr(${dispatches.threadRootId}, 5))`,
        sql`${dispatches.state} in (${sql.join(
          LIVE_TURN_STATES.map((s) => sql`${s}`),
          sql`, `,
        )})`,
      ),
    );
  return row?.n ?? 0;
}

/** How often the round runs: often enough that a retry after its backoff isn't kept waiting long. */
export const ACCOUNTANT_AI_ROUND_MS = 60_000;

/**
 * Starts the reading of one file when it waits for AI, its business reads with AI and the release the box would go back
 * to knows such a read (else it waits for the round after that). Never throws for a file that can't be read now.
 */
export async function maybeStartAccountantAiRead(
  services: Services,
  burrowId: string,
  fileId: string,
): Promise<{ started: boolean }> {
  if (!(await financeEnabled(services.db, burrowId))) return { started: false };
  // A release that doesn't know these reads would take a waiting one for an ordinary turn: none waits until it does.
  if (!(await services.financeGate.accountantReadingReady())) return { started: false };
  // Enough going already: the minute round starts this one when one of them ends.
  if ((await liveReadsOf(services, burrowId)) >= LIVE_PER_BOX) return { started: false };
  const [row] = await services.db
    .select({ file: financeAccountantFiles, aiReading: financeAdministrations.aiReading })
    .from(financeAccountantFiles)
    .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeAccountantFiles.adminId))
    .where(and(eq(financeAccountantFiles.id, fileId), eq(financeAccountantFiles.burrowId, burrowId)));
  if (!row || !accountantFileWantsAi(row.file)) return { started: false };
  const setting = row.aiReading;
  if (!setting?.enabled || !setting.provider || !setting.model) return { started: false };
  const { provider, model } = setting;

  const [owner, agent, info] = await Promise.all([
    thePerson(services.db, burrowId),
    loadAgentRow(services.db, burrowId),
    resolveAiModelInfo(services, burrowId, provider, model),
  ]);
  if (!owner || !agent) return { started: false };
  const ready = (await providerReadiness(services, agent, provider, owner)).ok;
  const actorId = await financePrincipal.ensure(services, burrowId);
  const res = await services.pipeline.commit(
    financeAccountantAiStart,
    { fileId, provider, model, route: info.where, ready },
    { burrowId, actorId },
  );
  return { started: res.status === 'ok' && res.result.started };
}

/** One round: the turns to end first, then the files that wait and have no turn going, a few at a time. */
export async function readWaitingAccountantFiles(services: Services): Promise<{ started: number }> {
  await tidyAccountantAiReads(services);
  if (!(await services.financeGate.accountantReadingReady())) return { started: 0 };
  const waiting = await services.db
    .select({ id: financeAccountantFiles.id, burrowId: financeAccountantFiles.burrowId })
    .from(financeAccountantFiles)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeAccountantFiles.burrowId))
    .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeAccountantFiles.adminId))
    .where(
      and(
        eq(financeModule.enabled, true),
        sql`${financeAdministrations.aiReading}->>'enabled' = 'true'`,
        isNull(financeAccountantFiles.removedAt),
        isNull(financeAccountantFiles.privateAt),
        or(
          eq(financeAccountantFiles.readState, 'waits_for_ai'),
          isNotNull(financeAccountantFiles.aiRequestedAt),
        ),
        // Only files that may ever go (as `accountantFileWantsAi` says): one that never may would hold up the rest.
        notInArray(financeAccountantFiles.readState, ['refused', 'reading']),
        or(
          isNull(financeAccountantFiles.readSource),
          notInArray(financeAccountantFiles.readSource, ['xbrl', 'ixbrl', 'digipoort', 'owner']),
        ),
        sql`${financeAccountantFiles.kind} <> 'income_tax_return'`,
        sql`${financeAccountantFiles.topic} <> 'income_tax'`,
        sql`coalesce((${financeAccountantFiles.identifiers}->>'privatePerson')::boolean, false) = false`,
        sql`not (${financeAccountantFiles.problems} @> '[{"code":"private_person"}]'::jsonb)`,
        // One whose turn is still going is left to it.
        sql`not exists (
          select 1 from ${dispatches}
          where ${dispatches.burrowId} = ${financeAccountantFiles.burrowId}
            and ${dispatches.trigger} = 'finance_read'
            and ${dispatches.threadRootId} = 'msg_' || substr(${financeAccountantFiles.id}, 5)
            and ${dispatches.state} in (${sql.join(
              LIVE_TURN_STATES.map((s) => sql`${s}`),
              sql`, `,
            )})
        )`,
      ),
    )
    // Files not tried yet first, then the ones tried longest ago.
    .orderBy(asc(financeAccountantFiles.aiAttempts), asc(financeAccountantFiles.updatedAt))
    .limit(FILES_LOOKED_AT);
  let started = 0;
  // Readings a box may still start this round: a full box's other files are left for a later round.
  const room = new Map<string, number>();
  for (const f of waiting) {
    if (started >= FILES_PER_ROUND) break;
    let left = room.get(f.burrowId);
    if (left === undefined) {
      left = LIVE_PER_BOX - (await liveReadsOf(services, f.burrowId));
      room.set(f.burrowId, left);
    }
    if (left <= 0) continue;
    try {
      if ((await maybeStartAccountantAiRead(services, f.burrowId, f.id)).started) {
        started += 1;
        room.set(f.burrowId, left - 1);
      }
    } catch (err) {
      services.log.warn(
        { err: loggedError(err), fileId: f.id },
        'finance: reading an accountant’s file with AI didn’t start',
      );
    }
  }
  return { started };
}

/** Ends, in every box with one going, the readings that went on too long or lost their consent. */
export async function tidyAccountantAiReads(services: Services): Promise<{ tidied: number }> {
  const burrows = await services.db
    .selectDistinct({ burrowId: dispatches.burrowId })
    .from(dispatches)
    .innerJoin(
      financeAccountantFiles,
      sql`${financeAccountantFiles.id} = 'faf_' || substr(${dispatches.threadRootId}, 5)`,
    )
    .where(
      and(
        eq(dispatches.trigger, 'finance_read'),
        sql`${dispatches.state} in (${sql.join(
          LIVE_TURN_STATES.map((s) => sql`${s}`),
          sql`, `,
        )})`,
      ),
    );
  let tidied = 0;
  for (const { burrowId } of burrows) {
    try {
      if (!(await financeEnabled(services.db, burrowId))) continue;
      const actorId = await financePrincipal.ensure(services, burrowId);
      const res = await services.pipeline.commit(financeAccountantAiTidy, {}, { burrowId, actorId });
      if (res.status === 'ok') tidied += res.result.tidied;
    } catch (err) {
      services.log.warn({ err: loggedError(err), burrowId }, 'finance: accountant AI reading tidy failed');
    }
  }
  return { tidied };
}

/**
 * Ends the reading of an accountant's file whose turn the server refused to start (the owner's consent no longer holds,
 * or the file has no text a model could be given). The claim that refused it ends the turn itself. Returns whether the
 * turn was one.
 */
export async function stopRefusedAccountantRead(
  services: Services,
  dispatch: { id: string; burrowId: string },
  problem: FinanceAiReadProblem,
): Promise<boolean> {
  try {
    const actorId = await financePrincipal.ensure(services, dispatch.burrowId);
    const res = await services.pipeline.commit(
      financeAccountantAiStop,
      { dispatchId: dispatch.id, problem, turns: false },
      { burrowId: dispatch.burrowId, actorId },
    );
    return res.status === 'ok' && res.result.stopped;
  } catch (err) {
    services.log.warn(
      { err: loggedError(err), dispatchId: dispatch.id },
      'finance: could not end a refused accountant read',
    );
    return false;
  }
}

/** Listens for files that say they wait for AI. Returns the unsubscribe function. */
export function listenForAccountantFilesWaitingForAi(): () => void {
  return onFinanceHook('accountantFileWaitsForAi', async (services, event) => {
    await maybeStartAccountantAiRead(services, event.burrowId, event.fileId);
  });
}
