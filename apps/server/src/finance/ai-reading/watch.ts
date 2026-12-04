/**
 * Background listener and housekeeping for Finance AI reading:
 * - Listens to `dossierNeedsAiRead` (emitted when a receipt photo or unreadable PDF is stored or routed into a
 *   business) and starts a quiet `finance_read` turn if that business opted in.
 * - Periodically runs `financeTidyAiReads` so ended or timed-out reading turns never leave a dossier stuck in
 *   `reading`.
 */
import type { FinanceAiReadProblem } from '@whombat/core';
import { and, eq, sql } from 'drizzle-orm';
import {
  financeAdministrations,
  financeAiReads,
  financeDossiers,
  financeModule,
} from '../../db/schema/index';
import { thePerson } from '../../domain/the-person';
import { loadAgentRow } from '../../read/principals';
import { providerReadiness } from '../../runtime/readiness';
import type { Services } from '../../services';
import { onFinanceHook } from '../hooks';
import { loggedError } from '../log';
import { financeEnabled } from '../module';
import { financePrincipal } from '../principal';
import {
  dossierNeedsAutoAiRead,
  financeForgetWaitingAiRead,
  financeStartAiRead,
  financeStopAiRead,
  financeTidyAiReads,
  governingAdminIdOf,
  readableDocumentOf,
} from './commands';
import { resolveAiModelInfo } from './models';

/** Starts a quiet AI reading turn for one dossier if its business opted in and the dossier needs it. */
export async function maybeStartAiReadForDossier(
  services: Services,
  burrowId: string,
  dossierId: string,
): Promise<{ started: boolean }> {
  if (!(await financeEnabled(services.db, burrowId))) return { started: false };
  const [dossier] = await services.db
    .select()
    .from(financeDossiers)
    .where(and(eq(financeDossiers.id, dossierId), eq(financeDossiers.burrowId, burrowId)));
  if (!dossier || !dossierNeedsAutoAiRead(dossier)) return { started: false };

  const adminId = await governingAdminIdOf(services.db, dossier);
  if (!adminId) return { started: false };
  const [admin] = await services.db
    .select({ id: financeAdministrations.id, aiReading: financeAdministrations.aiReading })
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, adminId), eq(financeAdministrations.burrowId, burrowId)));
  const setting = admin?.aiReading;
  if (!setting?.enabled || !setting.provider || !setting.model) return { started: false };

  const doc = await readableDocumentOf(services.db, dossier.id);
  if (!doc) return { started: false };

  const [owner, agent, info] = await Promise.all([
    thePerson(services.db, burrowId),
    loadAgentRow(services.db, burrowId),
    resolveAiModelInfo(services, burrowId, setting.provider, setting.model),
  ]);
  // The release the box would go back to must know these reads, or one left waiting could run there as an ordinary turn:
  // until it does, the read waits (`not_yet`) and starts once it does (`resumeWaitingAiReads`).
  const [ready, gateOpen] = await Promise.all([
    owner && agent ? providerReadiness(services, agent, setting.provider, owner).then((r) => r.ok) : false,
    services.newerAutomations.financeAiReadingReady(),
  ]);

  const actorId = await financePrincipal.ensure(services, burrowId);
  const res = await services.pipeline.commit(
    financeStartAiRead,
    {
      dossierId: dossier.id,
      administrationId: adminId,
      documentId: doc.id,
      provider: setting.provider,
      model: setting.model,
      modelLabel: info.label,
      route: info.where,
      ready,
      waitsForUpdate: !gateOpen,
      manual: false,
    },
    { burrowId, actorId },
  );
  return { started: res.status === 'ok' && res.result.started };
}

/** Listens for dossiers that may need quiet AI reading. Returns the unsubscribe function. */
export function listenForAiReadDossiers(): () => void {
  return onFinanceHook('dossierNeedsAiRead', async (services, event) => {
    await maybeStartAiReadForDossier(services, event.burrowId, event.dossierId);
  });
}

/**
 * Reads Finance asked for while the release the box would go back to didn't know them yet (`not_yet`): started once it
 * does. One that no longer needs a read (typed meanwhile, the business switched off, moved) is told as stopped, so the
 * dossier never keeps saying it waits.
 */
export async function resumeWaitingAiReads(services: Services): Promise<{ resumed: number }> {
  if (!(await services.newerAutomations.financeAiReadingReady())) return { resumed: 0 };
  const waiting = await services.db
    .select({ id: financeDossiers.id, burrowId: financeDossiers.burrowId })
    .from(financeDossiers)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeDossiers.burrowId))
    .where(
      and(
        eq(financeModule.enabled, true),
        sql`${financeDossiers.aiRead}->>'status' = 'failed'`,
        sql`${financeDossiers.aiRead}->>'problem' = 'not_yet'`,
      ),
    )
    .limit(WAITING_READS_PER_PASS);
  let resumed = 0;
  for (const d of waiting) {
    try {
      const { started } = await maybeStartAiReadForDossier(services, d.burrowId, d.id);
      if (started) resumed += 1;
      else {
        const actorId = await financePrincipal.ensure(services, d.burrowId);
        await services.pipeline.commit(
          financeForgetWaitingAiRead,
          { dossierId: d.id },
          { burrowId: d.burrowId, actorId },
        );
      }
    } catch (err) {
      services.log.warn(
        { err: loggedError(err), dossierId: d.id },
        'finance: a waiting AI read didn’t start',
      );
    }
  }
  return { resumed };
}

/** Waiting reads started per housekeeping pass, so a box with many starts them over a few passes. */
const WAITING_READS_PER_PASS = 20;

/** Housekeeping pass: marks timed-out or ended `reading` rows failed across burrows with Finance on. */
export async function tidyFinanceAiReads(services: Services): Promise<{ tidied: number }> {
  await resumeWaitingAiReads(services);
  const burrows = await services.db
    .selectDistinct({ burrowId: financeAiReads.burrowId })
    .from(financeAiReads)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeAiReads.burrowId))
    .where(and(eq(financeModule.enabled, true), eq(financeAiReads.state, 'reading')));
  let tidied = 0;
  for (const row of burrows) {
    try {
      const actorId = await financePrincipal.ensure(services, row.burrowId);
      const res = await services.pipeline.commit(financeTidyAiReads, {}, { burrowId: row.burrowId, actorId });
      if (res.status === 'ok') tidied += res.result.tidied;
    } catch (err) {
      services.log.warn(
        { err: loggedError(err), burrowId: row.burrowId },
        'finance: ai reading tidy pass failed',
      );
    }
  }
  return { tidied };
}

/** Ends a read whose turn the server refused to start, with why (the turn itself ends without running). */
export async function stopRefusedAiRead(
  services: Services,
  dispatch: { id: string; burrowId: string },
  problem: FinanceAiReadProblem,
): Promise<void> {
  try {
    const actorId = await financePrincipal.ensure(services, dispatch.burrowId);
    await services.pipeline.commit(
      financeStopAiRead,
      { dispatchId: dispatch.id, problem },
      { burrowId: dispatch.burrowId, actorId },
    );
  } catch (err) {
    services.log.warn(
      { err: loggedError(err), dispatchId: dispatch.id },
      'finance: could not end a refused read',
    );
  }
}
