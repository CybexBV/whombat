/**
 * Reading receipt photos and unreadable PDFs with AI (session minor 65, opt-in per business):
 * - `finance.aiReadingModels`: list the box's own models with readiness and where each runs.
 * - `finance.aiReadingSet`: turn AI reading on or off and pick the model for one business (owner only, no assistant).
 * - `finance.dossiersReadWithAi`: run or retry AI reading on one dossier whose business has AI reading on (owner only).
 * - `finance.receiptDropEarly`: drop a receipt photo *Add receipt* sent up early, once the owner cancels or replaces it.
 * Part of `financeEndpoints`, kept in its own file so `contracts/finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import {
  AgentProvider,
  FinanceAdministration,
  FinanceAdministrationId,
  FinanceAiModelChoice,
  FinanceAiModelWhere,
  FinanceDocumentId,
  FinanceDossier,
  FinanceDossierId,
} from '../domain/index.js';
import { BurrowParam, endpoint } from './endpoint.js';
import { FinanceUploadId } from './finance-uploads.js';

const B = z.object({ burrow: BurrowParam });
const BA = B.extend({ administrationId: FinanceAdministrationId });
const P = '/burrows/:burrow/finance';
const ExpectedVersion = z.number().int().min(1);

export const FinanceAiModelsAnswer = z.object({
  models: z.array(FinanceAiModelChoice).max(60),
  /** The box's default provider and model, used as the initial suggestion when enabling AI reading. */
  defaultProvider: AgentProvider.nullable(),
  defaultModel: z.string().max(160).nullable(),
  /**
   * Providers set up on this box whose models no runner has listed yet: none of their models can be offered until one
   * does, and Settings says so rather than guessing names.
   */
  unlisted: z.array(AgentProvider).max(10).optional(),
  /**
   * True while the release the box would go back to after a failed update doesn't know AI reads yet: reads start once
   * the box has taken the next update, and Settings says so instead of “ready”.
   */
  waitsForUpdate: z.boolean().optional(),
});
export type FinanceAiModelsAnswer = z.infer<typeof FinanceAiModelsAnswer>;

export const FinanceAiReadingSetBody = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    enabled: z.boolean(),
    provider: AgentProvider.nullable(),
    model: z.string().trim().min(1).max(160).nullable(),
    /**
     * Where the owner saw the picked model take a document (the model list's `where`), required to switch on: the box
     * refuses it when the model now goes somewhere else (`ai_route_changed`, with `details.where`), and the owner sees
     * the new place before agreeing to it.
     */
    where: FinanceAiModelWhere.nullable().optional(),
  })
  .refine((b) => (!b.enabled ? true : b.provider !== null && b.model !== null), {
    message: 'Pick a provider and model when turning AI reading on.',
  });
export type FinanceAiReadingSetBody = z.infer<typeof FinanceAiReadingSetBody>;

export const FinanceAiReadingSetAnswer = z.object({
  administration: FinanceAdministration,
});
export type FinanceAiReadingSetAnswer = z.infer<typeof FinanceAiReadingSetAnswer>;

export const FinanceDossierReadWithAiBody = z.strictObject({
  expectedVersion: ExpectedVersion,
});
export type FinanceDossierReadWithAiBody = z.infer<typeof FinanceDossierReadWithAiBody>;

export const FinanceDossierReadWithAiAnswer = z.object({
  dossier: FinanceDossier,
  started: z.boolean(),
});
export type FinanceDossierReadWithAiAnswer = z.infer<typeof FinanceDossierReadWithAiAnswer>;

/**
 * A receipt photo sent up early for AI to read, which the owner cancelled or replaced before saving. The upload is
 * named, because the archive keeps one document for the same file sent up more than once.
 */
export const FinanceEarlyReceiptDropBody = z.strictObject({ uploadId: FinanceUploadId });
export const FinanceEarlyReceiptDropAnswer = z.object({ dropped: z.boolean() });
export type FinanceEarlyReceiptDropAnswer = z.infer<typeof FinanceEarlyReceiptDropAnswer>;

export const financeAiReadingEndpoints = {
  aiReadingModels: endpoint({
    id: 'finance.aiReadingModels',
    method: 'GET',
    path: `${P}/ai-reading/models`,
    summary: 'List the box’s models available for Finance AI reading, with where each runs (owner only).',
    params: B,
    response: FinanceAiModelsAnswer,
  }),
  aiReadingSet: endpoint({
    id: 'finance.aiReadingSet',
    method: 'POST',
    path: `${P}/administrations/:administrationId/ai-reading`,
    summary: 'Turn AI reading on or off and pick the model for one business (owner only, no assistant form).',
    params: BA,
    body: FinanceAiReadingSetBody,
    response: FinanceAiReadingSetAnswer,
  }),
  dossiersReadWithAi: endpoint({
    id: 'finance.dossiersReadWithAi',
    method: 'POST',
    path: `${P}/dossiers/:dossierId/ai-read`,
    summary: 'Start or retry quiet AI reading on one dossier whose business has AI reading on (owner only).',
    params: B.extend({ dossierId: FinanceDossierId }),
    body: FinanceDossierReadWithAiBody,
    response: FinanceDossierReadWithAiAnswer,
  }),
  receiptDropEarly: endpoint({
    id: 'finance.receiptDropEarly',
    method: 'POST',
    path: `${P}/documents/:documentId/drop-early-receipt`,
    summary:
      'Stop the AI read of a receipt photo sent up before saving, and remove its unsaved receipt (owner only).',
    params: B.extend({ documentId: FinanceDocumentId }),
    body: FinanceEarlyReceiptDropBody,
    response: FinanceEarlyReceiptDropAnswer,
  }),
} as const;
