/**
 * Finance AI reading routes (`finance.aiReadingModels`, `finance.aiReadingSet`, `finance.aiReadingReadWaiting`,
 * `finance.dossiersReadWithAi`, `finance.receiptDropEarly`), all owner-only via `financeRoute`.
 */
import { FINANCE_AI_READ_WAITING_MAX, type JsonValue, sameAiRoute } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { and, eq } from 'drizzle-orm';
import { financeDossiers } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { loadAgentRow } from '../../read/principals';
import { commitAs } from '../../routes/burrows';
import { providerReadiness } from '../../runtime/readiness';
import { dossierForMinor, toFinanceDossier } from '../documents/views';
import { financeError, financeRoute } from '../module';
import { readsFinanceAiSharedMail, toFinanceAdministration } from '../views';
import {
  AI_NOT_YET,
  financeSetAiReading,
  financeStartAiRead,
  readableDocumentOf,
  resolveDossierAiConsent,
} from './commands';
import { financeDropEarlyReceipt } from './early';
import { currentAiRoute, listFinanceAiModels, resolveAiModelInfo } from './models';
import { collectWaitingAiReads } from './waiting';

const f = api.finance;

export const financeAiReadingRoutes = [
  financeRoute(f.aiReadingModels, async ({ services, access, protocolMinor }) => {
    const readsShared = readsFinanceAiSharedMail(protocolMinor);
    const [listed, gateOpen, waitingInfo] = await Promise.all([
      listFinanceAiModels(services, access.burrow.id, access.principal),
      services.newerAutomations.financeAiReadingReady(),
      readsShared
        ? collectWaitingAiReads(services, access.burrow.id, access.principal)
        : Promise.resolve(null),
    ]);
    return {
      ...listed,
      ...(gateOpen ? {} : { waitsForUpdate: true }),
      ...(waitingInfo ? { waiting: waitingInfo.waiting, sharedBlocked: waitingInfo.sharedBlocked } : {}),
    };
  }),

  financeRoute(f.aiReadingSet, async (ctx) => {
    const { services, access, params, body, protocolMinor } = ctx;
    // Where the picked model takes a document now: what the owner agrees to by switching on. It must be the place they
    // were shown: a model that goes somewhere else by now is refused with where it goes, for them to see first.
    const route =
      body.enabled && body.provider ? await currentAiRoute(services, access.burrow.id, body.provider) : null;
    if (body.enabled && route && !sameAiRoute(body.where, route))
      throw financeError(
        'ai_route_changed',
        'This model now sends documents somewhere else: check where first.',
        {
          where: route as unknown as JsonValue,
        },
      );
    const { where: _shown, ...setting } = body;
    const updated = await commitAs(ctx, financeSetAiReading, {
      ...setting,
      administrationId: params.administrationId,
      route,
    });
    const waiting = readsFinanceAiSharedMail(protocolMinor)
      ? (await collectWaitingAiReads(services, access.burrow.id, access.principal)).waiting
      : undefined;
    return {
      administration: toFinanceAdministration(updated, protocolMinor),
      ...(waiting ? { waiting } : {}),
    };
  }),

  financeRoute(f.aiReadingReadWaiting, async (ctx) => {
    const { services, access, body } = ctx;
    if (!(await services.newerAutomations.financeAiReadingReady()))
      throw financeError('ai_not_yet', AI_NOT_YET);
    const { candidates } = await collectWaitingAiReads(services, access.burrow.id, access.principal, {
      administrationId: body.administrationId,
    });
    const batch = candidates.slice(0, FINANCE_AI_READ_WAITING_MAX);
    const startedIds: string[] = [];
    for (const c of batch) {
      const result = await commitAs(ctx, financeStartAiRead, {
        dossierId: c.dossierId,
        waitingVersion: c.version,
        administrationId: c.administrationId,
        documentId: c.documentId,
        provider: c.provider,
        model: c.model,
        modelLabel: c.modelLabel,
        route: c.route,
        ready: true,
        waitsForUpdate: false,
        manual: false,
      });
      if (result.started) startedIds.push(c.dossierId);
    }
    return {
      started: startedIds.length,
      remaining: Math.max(0, candidates.length - batch.length),
      dossierIds: startedIds,
    };
  }),

  financeRoute(f.dossiersReadWithAi, async (ctx) => {
    const { services, access, params, body, protocolMinor } = ctx;
    const [dossier] = await services.db
      .select()
      .from(financeDossiers)
      .where(and(eq(financeDossiers.id, params.dossierId), eq(financeDossiers.burrowId, access.burrow.id)));
    if (!dossier) throw notFound('Dossier');

    const consent = await resolveDossierAiConsent(services.db, access.burrow.id, dossier);
    if (consent.kind === 'no_source') throw financeError('not_ready', 'Choose the business first.');
    if (consent.kind === 'off') {
      throw financeError(
        'not_ready',
        consent.adminIds.length > 1
          ? 'Turn on AI reading for every business this folder serves in Settings → Finance first.'
          : 'Turn on AI reading for this business in Settings → Finance first.',
      );
    }
    if (consent.kind === 'differs') {
      throw financeError(
        'not_ready',
        'Use the same AI model and place for every business this folder serves in Settings → Finance first.',
      );
    }
    const doc = await readableDocumentOf(services.db, dossier.id);
    if (!doc) throw financeError('not_ready', 'This document cannot be read with AI.');

    const [agent, info] = await Promise.all([
      loadAgentRow(services.db, access.burrow.id),
      resolveAiModelInfo(services, access.burrow.id, consent.provider, consent.model),
    ]);
    const [ready, gateOpen] = await Promise.all([
      agent
        ? providerReadiness(services, agent, consent.provider, access.principal).then((r) => r.ok)
        : false,
      services.newerAutomations.financeAiReadingReady(),
    ]);

    const result = await commitAs(ctx, financeStartAiRead, {
      dossierId: params.dossierId,
      expectedVersion: body.expectedVersion,
      administrationId: consent.anchorAdminId,
      documentId: doc.id,
      provider: consent.provider,
      model: consent.model,
      modelLabel: info.label,
      route: info.where,
      ready,
      waitsForUpdate: !gateOpen,
      manual: true,
    });
    const view = await toFinanceDossier(services.db, result.dossier);
    return { dossier: dossierForMinor(view, protocolMinor), started: result.started };
  }),

  financeRoute(f.receiptDropEarly, async (ctx) =>
    commitAs(ctx, financeDropEarlyReceipt, {
      documentId: ctx.params.documentId,
      uploadId: ctx.body.uploadId,
    }),
  ),
];
