/**
 * Whombat Finance over the session (session minor 30; Whombat finance.md): the owner's books. Every op is an `api` op of
 * `@whombat/core` `api.finance`; here is only what the session needs to know about them besides their contract.
 *
 * - Every change is a secret op: what it sends and what it answers (names, VAT ids, IBANs, amounts, words from an
 *   invoice) stays out of receipts and logs, as a person's own books should. A change is therefore never resent by
 *   itself after a lost answer; the person looks at Finance and decides (an approval carries its own key, so pressing
 *   again posts once).
 * - Reads that can answer more than one CONTROL message go through an export stream from the start.
 * - Members and admins never have a Finance op: their session lists don't name one (`members.ts`), and the box refuses
 *   anyone but its owner whatever reaches it.
 */
import type { FinanceOpName } from '@whombat/core/contracts';

/** The Finance ops that change something. */
export const FINANCE_CHANGE_OPS = [
  'finance.setEnabled',
  'finance.administrationsCreate',
  'finance.administrationsUpdate',
  'finance.korEnd',
  'finance.accountsUpsert',
  'finance.accountsApplyTemplate',
  'finance.bankAccountsUpsert',
  'finance.periodsClose',
  'finance.periodsReopen',
  'finance.documentsUpload',
  'finance.dossiersUpdateFields',
  'finance.dossiersRoute',
  'finance.dossiersAct',
  'finance.dossiersSameSupplier',
  'finance.dossiersAnswerGroup',
  'finance.dossiersSetAsideBeforeStart',
  'finance.proposalsCreate',
  'finance.proposalsUpdate',
  'finance.proposalsApprove',
  'finance.proposalsReject',
  'finance.entriesReverse',
  'finance.entriesSetVat',
  'finance.bankAct',
  'finance.bankPayItem',
  'finance.bookPair',
  'finance.supplierChoice',
  'finance.supplierChoices',
  'finance.bankAnswer',
  'finance.bankAnswerSame',
  'finance.bankAnswerGroup',
  'finance.bankRuleAdd',
  'finance.bankRuleStop',
  'finance.bankRuleUndo',
  'finance.receiptType',
  'finance.itemAnswer',
  'finance.itemAnswers',
  'finance.yearEndSave',
  'finance.purchasePair',
  'finance.importsPreview',
  'finance.importsRun',
  'finance.differencesExplain',
  'finance.referenceSetVat',
  'finance.vatFile',
  'finance.vatFilingUndo',
  'finance.taxAssessmentSet',
  'finance.dossierArrivalSet',
  'finance.mailSourcesUpsert',
  'finance.mailSourcesRemove',
  'finance.mailSourcesBackfill',
  'finance.mailSourcesTrial',
  'finance.mailSourcesTrialStop',
  'finance.deadlinesSet',
  'finance.deadlineFilerSet',
  'finance.bankLinkSave',
  'finance.bankLinkRead',
  'finance.bankLinkRemove',
  'finance.bankLinkAccountRemove',
  'finance.aiReadingSet',
  'finance.aiReadingReadWaiting',
  'finance.dossiersReadWithAi',
  'finance.receiptDropEarly',
  'finance.setupDismiss',
  'finance.accountantFileAct',
  'finance.accountantFindingAct',
  'finance.accountantBatchDecide',
] as const satisfies readonly FinanceOpName[];

/** Finance's secret ops: every change (see the header). */
export const FINANCE_SECRET_OPS: readonly FinanceOpName[] = FINANCE_CHANGE_OPS;

/**
 * Finance's reads whose answer can pass `SESSION_MAX_RESULT_BYTES` (a page of up to `FINANCE_LIST_MAX` rows, an entry
 * of up to 500 lines, a document's text): read through an export stream from the start.
 */
export const FINANCE_EXPORT_READ_OPS = [
  'finance.administrationsList',
  'finance.administrationsGet',
  'finance.accountsList',
  'finance.bankAccountsList',
  'finance.documentsContent',
  'finance.archiveTree',
  'finance.archiveList',
  'finance.dossiersList',
  'finance.dossiersGet',
  'finance.questionsList',
  'finance.todo',
  'finance.overview',
  'finance.proposalsList',
  'finance.proposalsGet',
  'finance.entriesList',
  'finance.entriesGet',
  'finance.bankStatements',
  'finance.bankLines',
  'finance.importsList',
  'finance.importsGet',
  'finance.payrollRuns',
  'finance.reportsTrialBalance',
  'finance.reportsLedger',
  'finance.reportsOpenItems',
  'finance.reportsVat',
  'finance.reportsComparison',
  'finance.reportsAccountant',
  'finance.yearEnd',
  'finance.vatFiling',
  'finance.taxAssessments',
  'finance.reportsIcp',
  'finance.reportsThresholds',
  'finance.mailSourcesList',
  'finance.mailSourcesFolders',
  'finance.mailSourcesTrialGet',
  'finance.deadlinesList',
  'finance.bankLinks',
  'finance.bankRules',
  'finance.bankRuleBooked',
  'finance.missingInvoices',
  'finance.accountant',
  'finance.accountantHeld',
  'finance.accountantFile',
  'finance.accountantBatch',
] as const satisfies readonly FinanceOpName[];

/** Whether an op is one of Finance's. */
export function financeOp(op: string): boolean {
  return op.startsWith('finance.');
}
