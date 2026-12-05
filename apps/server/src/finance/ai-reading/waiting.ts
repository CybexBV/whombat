/**
 * Shared-mail AI consent view and waiting-document scan (`finance.aiReadingModels`, `finance.aiReadingSet`,
 * `finance.aiReadingReadWaiting`, `finance.dossiersGet`).
 *
 * Counts only documents that qualify under `dossierNeedsWaitingAiRead`, have a readable image or PDF (no UBL), have
 * full consent (either their routed business or every business their shared source's folder serves today, on the
 * document's day, with the same model and place, `governingAdminIdsOn`), and whose chosen model is ready at the
 * consented route. Switching AI reading on never starts these reads by itself; only the owner's tap on
 * `finance.aiReadingReadWaiting` queues them through `financeStartAiRead`.
 */
import {
  type AgentProvider,
  type FinanceAiModelWhere,
  type FinanceAiSharedBlocked,
  type FinanceAiWaitingCounts,
  type FinanceDossierAiConsent,
  type JsonObject,
  sameAiRoute,
} from '@whombat/core';
import { and, asc, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAdministrations,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
} from '../../db/schema/index';
import { loadAgentRow, type PrincipalRow } from '../../read/principals';
import { providerReadiness } from '../../runtime/readiness';
import type { Services } from '../../services';
import { withBusinessesToday } from '../documents/sources-today';
import type { DossierRow } from '../documents/views';
import {
  dossierNeedsWaitingAiRead,
  evaluateAiConsent,
  governingAdminIdsOn,
  pickReadableDocument,
  resolveDossierAiConsent,
  SKIP_STATUSES,
  waitingCategoryOf,
} from './consent';
import { resolveAiModelInfo } from './models';

/** Upper bound on open dossiers scanned when counting waiting AI reads, matching To do's scan bound. */
const WAITING_SCAN = 5_000;

/** One waiting dossier ready to be handed to `financeStartAiRead` when the owner taps *Read waiting documents*. */
export interface WaitingAiCandidate {
  dossierId: string;
  /** The version the scan found the dossier at: changed by the time its read starts, it isn't read. */
  version: number;
  documentId: string;
  administrationId: string;
  provider: AgentProvider;
  model: string;
  modelLabel: string;
  route: FinanceAiModelWhere;
}

export interface WaitingAiSummary {
  waiting: FinanceAiWaitingCounts;
  sharedBlocked: FinanceAiSharedBlocked[];
  candidates: WaitingAiCandidate[];
}

const EMPTY_WAITING: FinanceAiWaitingCounts = {
  total: 0,
  unreadable: 0,
  noSupplier: 0,
  missingFields: 0,
};

/**
 * AI-reading consent state for an unrouted dossier (`finance.dossiersGet`'s `aiConsent`), or null once routed or when
 * no source names governing businesses.
 */
export async function dossierAiConsentFor(
  db: Db | Tx,
  burrowId: string,
  row: Pick<DossierRow, 'id' | 'adminId'>,
): Promise<FinanceDossierAiConsent | null> {
  if (row.adminId !== null) return null;
  const consent = await resolveDossierAiConsent(db, burrowId, row);
  switch (consent.kind) {
    case 'no_source':
      return null;
    case 'consented':
      return { status: 'consented', administrationIds: consent.adminIds };
    case 'off':
      return {
        status: 'off',
        administrationIds: consent.adminIds,
        offAdministrationIds: consent.offAdminIds,
      };
    case 'differs':
      return { status: 'differs', administrationIds: consent.adminIds };
  }
}

/**
 * Scans the box's waiting documents in batched queries: returns the disjoint breakdown of consented, immediately
 * readable waiting documents (`waiting`), any shared-source groups held back by an off or differing business
 * (`sharedBlocked`), and the ordered candidate list for `finance.aiReadingReadWaiting`.
 */
export async function collectWaitingAiReads(
  services: Services,
  burrowId: string,
  person: Pick<PrincipalRow, 'accountId'> | null,
  options: { administrationId?: string | undefined } = {},
): Promise<WaitingAiSummary> {
  const open = await services.db
    .select()
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        notInArray(financeDossiers.status, [...SKIP_STATUSES]),
        isNull(financeDossiers.privateAt),
        isNull(financeDossiers.setAsideAt),
        isNull(financeDossiers.receipt),
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
    .limit(WAITING_SCAN);

  const needing = open.filter(dossierNeedsWaitingAiRead);
  if (needing.length === 0) {
    return { waiting: { ...EMPTY_WAITING }, sharedBlocked: [], candidates: [] };
  }

  const dossierIds = needing.map((d) => d.id);
  const [docRows, adminRows] = await Promise.all([
    services.db
      .select({
        dossierId: financeDossierDocuments.dossierId,
        id: financeDocuments.id,
        mediaType: financeDocuments.mediaType,
        role: financeDossierDocuments.role,
      })
      .from(financeDossierDocuments)
      .innerJoin(financeDocuments, eq(financeDocuments.id, financeDossierDocuments.documentId))
      .where(inArray(financeDossierDocuments.dossierId, dossierIds))
      .orderBy(asc(financeDossierDocuments.createdAt), asc(financeDocuments.id)),
    services.db
      .select({
        id: financeAdministrations.id,
        aiReading: financeAdministrations.aiReading,
        endedOn: financeAdministrations.endedOn,
      })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, burrowId)),
  ]);

  const docsByDossier = new Map<string, { id: string; mediaType: string; role: string }[]>();
  for (const r of docRows) {
    const list = docsByDossier.get(r.dossierId) ?? [];
    list.push({ id: r.id, mediaType: r.mediaType, role: r.role });
    docsByDossier.set(r.dossierId, list);
  }

  const readable: { row: DossierRow; documentId: string }[] = [];
  const unroutedDocIds = new Set<string>();
  for (const row of needing) {
    const docs = docsByDossier.get(row.id) ?? [];
    const doc = pickReadableDocument(docs);
    if (!doc) continue;
    readable.push({ row, documentId: doc.id });
    if (row.adminId === null) {
      for (const d of docs) unroutedDocIds.add(d.id);
    }
  }
  if (readable.length === 0) {
    return { waiting: { ...EMPTY_WAITING }, sharedBlocked: [], candidates: [] };
  }

  const sourcesByDoc = new Map<string, { source: string; sourceRef: JsonObject }[]>();
  if (unroutedDocIds.size > 0) {
    // A mail source serves the businesses its folder serves today, as on the document's page and for the read itself.
    const sourceRows = await withBusinessesToday(
      services.db,
      await services.db
        .select({
          documentId: financeDocumentSources.documentId,
          source: financeDocumentSources.source,
          sourceRef: financeDocumentSources.sourceRef,
        })
        .from(financeDocumentSources)
        .where(inArray(financeDocumentSources.documentId, [...unroutedDocIds])),
    );
    for (const s of sourceRows) {
      const list = sourcesByDoc.get(s.documentId) ?? [];
      list.push({ source: s.source, sourceRef: s.sourceRef });
      sourcesByDoc.set(s.documentId, list);
    }
  }

  const adminsById = new Map(adminRows.map((a) => [a.id, a]));
  const evaluated = readable.map(({ row, documentId }) => {
    const sources =
      row.adminId === null
        ? (docsByDossier.get(row.id) ?? []).flatMap((d) => sourcesByDoc.get(d.id) ?? [])
        : [];
    // The same dated rule as the document's page and the read itself: a business stopped before the document's day
    // doesn't hold it back.
    const governing = governingAdminIdsOn(row, sources, adminsById);
    const consent = evaluateAiConsent(governing, adminsById);
    return { row, documentId, consent };
  });

  // Check each distinct consented provider's readiness and each `(provider, model)`'s live route once.
  const distinctProviders = new Set<AgentProvider>();
  const distinctModels = new Map<string, { provider: AgentProvider; model: string }>();
  for (const item of evaluated) {
    if (item.consent.kind !== 'consented') continue;
    distinctProviders.add(item.consent.provider);
    const key = `${item.consent.provider}:${item.consent.model}`;
    if (!distinctModels.has(key)) {
      distinctModels.set(key, { provider: item.consent.provider, model: item.consent.model });
    }
  }

  const agent = distinctProviders.size > 0 ? await loadAgentRow(services.db, burrowId) : null;
  const readyByProvider = new Map<AgentProvider, boolean>();
  const infoByModel = new Map<string, { label: string; where: FinanceAiModelWhere | null }>();
  await Promise.all([
    ...[...distinctProviders].map(async (provider) => {
      const ok = agent ? await providerReadiness(services, agent, provider, person).then((r) => r.ok) : false;
      readyByProvider.set(provider, ok);
    }),
    ...[...distinctModels.entries()].map(async ([key, { provider, model }]) => {
      infoByModel.set(key, await resolveAiModelInfo(services, burrowId, provider, model));
    }),
  ]);

  const waiting: FinanceAiWaitingCounts = { ...EMPTY_WAITING };
  const candidates: WaitingAiCandidate[] = [];
  const blockedMap = new Map<string, FinanceAiSharedBlocked>();

  for (const { row, documentId, consent } of evaluated) {
    if (consent.kind === 'consented') {
      if (options.administrationId && !consent.adminIds.includes(options.administrationId)) continue;
      const info = infoByModel.get(`${consent.provider}:${consent.model}`);
      const ready = readyByProvider.get(consent.provider) === true;
      if (!ready || !info?.where || !consent.where || !sameAiRoute(consent.where, info.where)) continue;
      waiting.total += 1;
      waiting[waitingCategoryOf(row)] += 1;
      candidates.push({
        dossierId: row.id,
        version: row.version,
        documentId,
        administrationId: consent.anchorAdminId,
        provider: consent.provider,
        model: consent.model,
        modelLabel: info.label,
        route: info.where,
      });
      continue;
    }

    // Shared-source documents held back while at least one business of that folder has opted in (or they differ).
    if (consent.kind === 'off' && consent.adminIds.length >= 2 && consent.onAdminIds.length > 0) {
      const key = `off:${consent.adminIds.join(',')}`;
      const existing = blockedMap.get(key);
      if (existing) existing.count += 1;
      else
        blockedMap.set(key, {
          administrationIds: consent.adminIds,
          reason: 'off',
          offAdministrationIds: consent.offAdminIds,
          count: 1,
        });
    } else if (consent.kind === 'differs' && consent.adminIds.length >= 2) {
      const key = `differs:${consent.adminIds.join(',')}`;
      const existing = blockedMap.get(key);
      if (existing) existing.count += 1;
      else
        blockedMap.set(key, {
          administrationIds: consent.adminIds,
          reason: 'differs',
          offAdministrationIds: [],
          count: 1,
        });
    }
  }

  const sharedBlocked = [...blockedMap.values()]
    .sort(
      (a, b) =>
        b.count - a.count || a.administrationIds.join(',').localeCompare(b.administrationIds.join(',')),
    )
    .slice(0, 20);

  return { waiting, sharedBlocked, candidates };
}
