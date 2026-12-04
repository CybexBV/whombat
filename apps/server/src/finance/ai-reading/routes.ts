/**
 * Finance AI reading routes (`finance.aiReadingModels`, `finance.aiReadingSet`, `finance.dossiersReadWithAi`),
 * all owner-only via `financeRoute`.
 */
import { type JsonValue, sameAiRoute } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { and, eq } from 'drizzle-orm';
import { financeAdministrations, financeDossiers } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { loadAgentRow } from '../../read/principals';
import { commitAs } from '../../routes/burrows';
import { providerReadiness } from '../../runtime/readiness';
import { dossierForMinor, toFinanceDossier } from '../documents/views';
import { financeError, financeRoute } from '../module';
import { toFinanceAdministration } from '../views';
import { financeSetAiReading, financeStartAiRead, governingAdminIdOf, readableDocumentOf } from './commands';
import { financeDropEarlyReceipt } from './early';
import { currentAiRoute, listFinanceAiModels, resolveAiModelInfo } from './models';

const f = api.finance;

export const financeAiReadingRoutes = [
  financeRoute(f.aiReadingModels, async ({ services, access }) => {
    const [listed, gateOpen] = await Promise.all([
      listFinanceAiModels(services, access.burrow.id, access.principal),
      services.newerAutomations.financeAiReadingReady(),
    ]);
    return { ...listed, ...(gateOpen ? {} : { waitsForUpdate: true }) };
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
    return { administration: toFinanceAdministration(updated, protocolMinor) };
  }),

  financeRoute(f.dossiersReadWithAi, async (ctx) => {
    const { services, access, params, body, protocolMinor } = ctx;
    const [dossier] = await services.db
      .select()
      .from(financeDossiers)
      .where(and(eq(financeDossiers.id, params.dossierId), eq(financeDossiers.burrowId, access.burrow.id)));
    if (!dossier) throw notFound('Dossier');

    const adminId = await governingAdminIdOf(services.db, dossier);
    if (!adminId) throw financeError('not_ready', 'Choose the business first.');
    const [admin] = await services.db
      .select({ id: financeAdministrations.id, aiReading: financeAdministrations.aiReading })
      .from(financeAdministrations)
      .where(
        and(eq(financeAdministrations.id, adminId), eq(financeAdministrations.burrowId, access.burrow.id)),
      );
    const setting = admin?.aiReading;
    if (!setting?.enabled || !setting.provider || !setting.model) {
      throw financeError('not_ready', 'Turn on AI reading for this business in Settings → Finance first.');
    }
    const doc = await readableDocumentOf(services.db, dossier.id);
    if (!doc) throw financeError('not_ready', 'This document cannot be read with AI.');

    const [agent, info] = await Promise.all([
      loadAgentRow(services.db, access.burrow.id),
      resolveAiModelInfo(services, access.burrow.id, setting.provider, setting.model),
    ]);
    const [ready, gateOpen] = await Promise.all([
      agent
        ? providerReadiness(services, agent, setting.provider, access.principal).then((r) => r.ok)
        : false,
      services.newerAutomations.financeAiReadingReady(),
    ]);

    const result = await commitAs(ctx, financeStartAiRead, {
      dossierId: params.dossierId,
      expectedVersion: body.expectedVersion,
      administrationId: adminId,
      documentId: doc.id,
      provider: setting.provider,
      model: setting.model,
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
