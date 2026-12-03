/**
 * Pure draft-fitting checks shared by approval (`ledger/approve.ts`) and live `look` evaluation (`booking/look.ts`).
 * Keeping both on the same pure rules guarantees that a draft's `refuses` flag matches `checkDraftFits`.
 */
import type { AccountRole, AccountType, ProposalLine } from '@whombat/core';
import {
  canHoldBankAccount,
  convertMinor,
  currencyExponent,
  isFxRate,
  MoneyRangeError,
  settlesPastOpen,
  signedAmount,
  sumMinor,
} from '@whombat/core/finance';
import type { CreditItem } from '../booking/facts';

export type OpenItemCheckProblem = 'item_not_in_books' | 'item_not_open';

export type BankLineFitsProblem = 'bank_line_mismatch' | 'bank_account_not_bank' | 'draft_outdated';

export type DossierFitsProblem = 'draft_outdated' | 'dossier_not_ready';

export interface BankLineFitsLine {
  adminId: string;
  status: string;
  proposalId: string | null;
  amount: number;
  currency: string;
}

export interface BankLineFitsAccount {
  adminId: string;
  code: string;
  type: AccountType;
  role: AccountRole | null;
}

export interface DossierFitsFacts {
  adminId: string | null;
  status: string;
  hasOpenQuestion: boolean;
}

export interface SettledItemSummary {
  role: 'receivables' | 'payables';
  side: 'receivable' | 'payable';
  itemRef: string;
  /** Net amount the draft settles on this item, in the item's own direction. */
  take: number;
}

/**
 * Sums what a bank-line draft's lines on receivables or payables settle on each open item, in each item's own
 * direction. Keys are `${role} ${itemRef}`.
 */
export function bankDraftItemSettlements(
  lines: readonly ProposalLine[],
  roleOf: ReadonlyMap<string, string | null>,
): Map<string, SettledItemSummary> {
  const settles = new Map<string, SettledItemSummary>();
  for (const l of lines) {
    if (!l.itemRef) continue;
    const role = roleOf.get(l.accountCode);
    if (role !== 'receivables' && role !== 'payables') continue;
    const side = role === 'receivables' ? 'receivable' : 'payable';
    const key = `${role} ${l.itemRef}`;
    const by = role === 'receivables' ? l.credit - l.debit : l.debit - l.credit;
    const prev = settles.get(key);
    settles.set(key, {
      role,
      side,
      itemRef: l.itemRef,
      take: sumMinor([prev?.take ?? 0, by]),
    });
  }
  return settles;
}

/**
 * Checks one open item settled by a bank-line draft against the journal:
 * - any bank-line draft whose item the journal doesn't have in that business and side -> `item_not_in_books`;
 * - any bank-line draft settling past what is open (`settlesPastOpen`) -> `item_not_open`;
 * - any bank-line draft except `manual` hand work whose item no longer has anything open in the payment's direction
 *   (so it would push an item already open the other way further) -> `item_not_open`.
 */
export function checkBankDraftItem(
  item: { exists: boolean; open: number },
  take: number,
  manualHandWork: boolean,
): OpenItemCheckProblem | null {
  if (!item.exists) return 'item_not_in_books';
  if (settlesPastOpen(item.open, take)) return 'item_not_open';
  if (!manualHandWork && take !== 0 && Math.sign(take) !== Math.sign(item.open)) return 'item_not_open';
  return null;
}

/** Checks that a draft's dossier still waits on it (`proposed`) in the same business and has no open questions. */
export function checkDossierFits(
  draft: { adminId: string; dossierId: string | null },
  dossier: DossierFitsFacts | null | undefined,
): DossierFitsProblem | null {
  if (!draft.dossierId) return null;
  if (!dossier || dossier.adminId !== draft.adminId || dossier.status !== 'proposed') return 'draft_outdated';
  if (dossier.hasOpenQuestion) return 'dossier_not_ready';
  return null;
}

/** Checks that a credit-note dossier draft's link still fits and every AR/AP item line names the linked item. */
export function checkCreditLinkFits(
  draft: { dossierId: string | null; lines: readonly ProposalLine[] },
  credited: CreditItem | null | undefined,
  roleOf: ReadonlyMap<string, string | null>,
): 'draft_outdated' | null {
  if (!draft.dossierId || !credited || credited.link === 'none') return null;
  if (credited.link === 'ask') return 'draft_outdated';
  for (const l of draft.lines) {
    if (!l.itemRef) continue;
    const role = roleOf.get(l.accountCode);
    if ((role === 'receivables' || role === 'payables') && l.itemRef !== credited.itemRef) {
      return 'draft_outdated';
    }
  }
  return null;
}

/**
 * Checks that a draft's lines only reference its own bank line, and when it books a bank line that the line waits on
 * this draft, its bank ledger account can still hold a bank account, and the lines on that account add up to the
 * statement line's amount (converted cleanly at its rate in foreign currency).
 */
export function checkBankLineFits(
  draft: { id: string; adminId: string; bankLineId: string | null; lines: readonly ProposalLine[] },
  line: BankLineFitsLine | null | undefined,
  account: BankLineFitsAccount | null | undefined,
  baseCurrency: string,
): BankLineFitsProblem | null {
  if (draft.lines.some((l) => l.bankLineId && l.bankLineId !== draft.bankLineId)) return 'bank_line_mismatch';
  if (!draft.bankLineId) return null;
  if (!line || line.adminId !== draft.adminId || line.status !== 'proposed' || line.proposalId !== draft.id) {
    return 'draft_outdated';
  }
  if (!account || account.adminId !== draft.adminId) return 'bank_line_mismatch';
  if (!canHoldBankAccount({ type: account.type, role: account.role })) return 'bank_account_not_bank';
  const onBank = draft.lines.filter((l) => l.accountCode === account.code);
  const foreign = line.currency !== baseCurrency;
  const exponents = { from: currencyExponent(line.currency), to: currencyExponent(baseCurrency) };
  const amounts = onBank.map((l) => {
    if (!foreign) return signedAmount(l);
    if (l.sourceCurrency !== line.currency || l.sourceAmount === null) return null;
    const source = Math.sign(signedAmount(l)) * l.sourceAmount;
    if (!l.fxRate || !isFxRate(l.fxRate)) return null;
    return convertMinor(source, l.fxRate, exponents) === signedAmount(l) ? source : null;
  });
  if (onBank.length === 0 || amounts.some((a) => a === null)) return 'bank_line_mismatch';
  try {
    if (sumMinor(amounts as number[]) !== line.amount) return 'bank_line_mismatch';
  } catch (error) {
    if (error instanceof MoneyRangeError) return 'bank_line_mismatch';
    throw error;
  }
  return null;
}
