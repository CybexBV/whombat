import type { FinanceOpName } from '@whombat/core/contracts';
import type { AssistantSetting } from './types.js';
import { NONE } from './types.js';

/**
 * Whombat Finance (Whombat finance.md) is not a setting the assistant changes through these ops: the owner's books
 * reach the assistant only through its own Finance tools, in the owner's own turns while Finance is on. What it may
 * change of Finance's settings (a business, its facts and accounts, a bank account, closing or reopening a month) goes
 * through `finance_settings`, always on the owner's card; Finance's own switch stays the owner's. So no Finance op is
 * in the settings map, and the skill points to that tool.
 */
export const FINANCE_SETTINGS = {
  'finance.status': NONE,
  'finance.setEnabled': NONE,
  'finance.administrationsList': NONE,
  'finance.administrationsGet': NONE,
  'finance.administrationsCreate': NONE,
  'finance.administrationsUpdate': NONE,
  'finance.addressFind': NONE,
  'finance.accountsList': NONE,
  'finance.accountsUpsert': NONE,
  'finance.accountsApplyTemplate': NONE,
  'finance.bankAccountsList': NONE,
  'finance.bankAccountsUpsert': NONE,
  'finance.periodsList': NONE,
  'finance.periodsClose': NONE,
  'finance.periodsReopen': NONE,
  'finance.documentsUpload': NONE,
  'finance.documentsGet': NONE,
  'finance.documentsContent': NONE,
  'finance.archiveTree': NONE,
  'finance.archiveList': NONE,
  'finance.dossiersList': NONE,
  'finance.dossiersGet': NONE,
  'finance.dossiersUpdateFields': NONE,
  'finance.dossiersRoute': NONE,
  'finance.dossiersAct': NONE,
  'finance.questionsList': NONE,
  'finance.proposalsList': NONE,
  'finance.proposalsGet': NONE,
  'finance.proposalsCreate': NONE,
  'finance.proposalsUpdate': NONE,
  'finance.proposalsApprove': NONE,
  'finance.proposalsReject': NONE,
  'finance.entriesList': NONE,
  'finance.entriesGet': NONE,
  'finance.entriesReverse': NONE,
  'finance.bankStatements': NONE,
  'finance.bankLines': NONE,
  'finance.bankAct': NONE,
  'finance.importsList': NONE,
  'finance.importsGet': NONE,
  'finance.importsPreview': NONE,
  'finance.importsRun': NONE,
  'finance.payrollRuns': NONE,
  'finance.reportsTrialBalance': NONE,
  'finance.reportsLedger': NONE,
  'finance.reportsOpenItems': NONE,
  'finance.reportsVat': NONE,
  'finance.reportsComparison': NONE,
  'finance.differencesExplain': NONE,
  'finance.referenceSetVat': NONE,
  'finance.exportsCsv': NONE,
  'finance.mailSourcesList': NONE,
  'finance.mailSourcesFolders': NONE,
  'finance.mailSourcesUpsert': NONE,
  'finance.mailSourcesRemove': NONE,
  'finance.mailSourcesBackfill': NONE,
} as const satisfies Record<FinanceOpName, AssistantSetting>;
