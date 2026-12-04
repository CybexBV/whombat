/**
 * Contracts for a VAT return marked *Filed* and for *Set aside* (session minor `FINANCE_VAT_FILED_MINOR`). Whombat files
 * nothing: *Filed* records that the owner or the accountant filed, freezes the figures and drafts the settlement the
 * owner approves. Owner only; no assistant form. Kept in its own file so `finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import {
  FinanceDossierArrival,
  FinanceDossierArrivalQuery,
  FinanceDossierArrivalSetBody,
  FinanceTaxAssessmentSetBody,
  FinanceTaxAssessments,
  FinanceTaxAssessmentsQuery,
  FinanceVatFileBody,
  FinanceVatFileResult,
  FinanceVatFilingQuery,
  FinanceVatFilingUndoBody,
  FinanceVatFilingView,
} from '../domain/finance-vat-filing.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

export const financeVatFilingEndpoints = {
  vatFiling: endpoint({
    id: 'finance.vatFiling',
    method: 'GET',
    path: `${P}/vat/filings`,
    summary:
      'For one VAT period: what stands in the way of marking its return filed, the settlement it would draft, late documents, and how a filed return stands (settled, paid, corrections).',
    params: B,
    query: FinanceVatFilingQuery,
    response: FinanceVatFilingView,
  }),
  vatFile: endpoint({
    id: 'finance.vatFile',
    method: 'POST',
    path: `${P}/vat/filings`,
    summary:
      'Record that the owner or the accountant filed a VAT return: freezes its figures and drafts the settlement for approval. Whombat files nothing.',
    params: B,
    body: FinanceVatFileBody,
    response: FinanceVatFileResult,
  }),
  vatFilingUndo: endpoint({
    id: 'finance.vatFilingUndo',
    method: 'POST',
    path: `${P}/vat/filings/undo`,
    summary: 'Take back a return marked filed; a settlement still in draft goes with it.',
    params: B,
    body: FinanceVatFilingUndoBody,
    response: z.object({ ok: z.literal(true) }),
  }),
  taxAssessments: endpoint({
    id: 'finance.taxAssessments',
    method: 'GET',
    path: `${P}/tax-assessments`,
    summary: 'The provisional tax assessments the owner entered, with what was paid on them.',
    params: B,
    query: FinanceTaxAssessmentsQuery,
    response: FinanceTaxAssessments,
  }),
  taxAssessmentSet: endpoint({
    id: 'finance.taxAssessmentSet',
    method: 'PUT',
    path: `${P}/tax-assessments`,
    summary: 'Enter, change or remove one year’s provisional tax assessment.',
    params: B,
    body: FinanceTaxAssessmentSetBody,
    response: FinanceTaxAssessments,
  }),
  dossierArrival: endpoint({
    id: 'finance.dossierArrival',
    method: 'GET',
    path: `${P}/dossiers/arrival`,
    summary:
      'The day a purchase document reached the business, which decides the VAT return it goes in; asks when only the day it was stored is known.',
    params: B,
    query: FinanceDossierArrivalQuery,
    response: FinanceDossierArrival,
  }),
  dossierArrivalSet: endpoint({
    id: 'finance.dossierArrivalSet',
    method: 'POST',
    path: `${P}/dossiers/arrival`,
    summary: 'Say on which day a purchase document arrived; a document waiting on it is drafted.',
    params: B,
    body: FinanceDossierArrivalSetBody,
    response: FinanceDossierArrival,
  }),
} as const;
