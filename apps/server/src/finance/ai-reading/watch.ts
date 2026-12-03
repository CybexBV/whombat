/**
 * Background listener and housekeeping for Finance AI reading:
 * - Listens to `dossierNeedsAiRead` (emitted when a receipt photo or unreadable PDF is stored or routed into a
 *   business) and starts a quiet `finance_read` turn if that business opted in.
 * - Periodically runs `financeTidyAiReads` so ended or timed-out reading turns never leave a dossier stuck in
 *   `reading`.
 */
import type { FinanceAiReadProblem } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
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
  // The release the box would go back to must know these reads, or one left waiting could run there as an ordinary turn.
  const ready =
    owner && agent
      ? (await providerReadiness(services, agent, setting.provider, owner)).ok &&
        (await services.newerAutomations.financeAiReadingReady())
      : false;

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

/** Housekeeping pass: marks timed-out or ended `reading` rows failed across burrows with Finance on. */
export async function tidyFinanceAiReads(services: Services): Promise<{ tidied: number }> {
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
