/**
 * Booking lines and posted sales for Finance's ICP and KOR integration tests (`../finance/icp-kor.int.test.ts`,
 * `../finance/kor-end.int.test.ts`), on the chart `nl_small_business` (8000 revenue, 1300 debtors, 1500 VAT due).
 */
import type { ProposalLine, RevenueKind } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { financeAdministrations } from '../db/schema/index';
import { financeApproveProposal, financeCreateProposal } from '../finance/commands/booking';
import { financeUpsertAccounts } from '../finance/commands/settings';
import { IDS } from '../seed/test-world';
import type { TestServer } from './harness';

const blank = {
  sourceCurrency: null,
  sourceAmount: null,
  fxRate: null,
  fxSource: null,
  itemRef: null,
  documentId: null,
  bankLineId: null,
} as const;

/** A revenue line (a negative amount is a credit). */
export function saleLine(
  accountCode: string,
  amount: number,
  vatCode: ProposalLine['vatCode'],
  counterpartyId: string | null = null,
  vatRate: string | null = null,
): ProposalLine {
  return {
    ...blank,
    accountCode,
    debit: amount < 0 ? -amount : 0,
    credit: amount > 0 ? amount : 0,
    description: 'Sale',
    vatCode,
    vatRate,
    vatBase: vatCode ? amount : null,
    counterpartyId,
  };
}

/** A debit to an asset account such as cash (1000) or the bank (1100). */
export function debitLine(accountCode: string, amount: number): ProposalLine {
  return {
    ...blank,
    accountCode,
    debit: amount,
    credit: 0,
    description: 'Received',
    vatCode: null,
    vatRate: null,
    vatBase: null,
    counterpartyId: null,
  };
}

export function receivableLine(amount: number, counterpartyId: string | null = null): ProposalLine {
  return {
    ...blank,
    accountCode: '1300',
    debit: amount > 0 ? amount : 0,
    credit: amount < 0 ? -amount : 0,
    description: 'Customer',
    vatCode: null,
    vatRate: null,
    vatBase: null,
    counterpartyId,
  };
}

export function vatPayableLine(
  vat: number,
  base: number,
  vatCode: ProposalLine['vatCode'],
  vatRate: string,
): ProposalLine {
  return {
    ...blank,
    accountCode: '1500',
    debit: vat < 0 ? -vat : 0,
    credit: vat > 0 ? vat : 0,
    description: 'VAT due',
    vatCode,
    vatRate,
    vatBase: base,
    counterpartyId: null,
  };
}

/** The lines of a sale without VAT. */
export const untaxedSale = (
  amount: number,
  vatCode: ProposalLine['vatCode'] = 'none',
  party: string | null = null,
) => [receivableLine(amount, party), saleLine('8000', amount, vatCode, party)];

/** The lines of a sale at 21% Dutch VAT. */
export const taxedSale = (net: number, party: string | null = null) => {
  const vat = Math.round(net * 0.21);
  return [
    receivableLine(net + vat, party),
    saleLine('8000', net, 'nl_high', party, '21'),
    vatPayableLine(vat, net, 'nl_high', '21'),
  ];
};

export function salesKit(t: TestServer, key: () => string) {
  async function draftSale(
    adminId: string,
    entryDate: string,
    lines: ProposalLine[],
    counterpartyId: string | null = null,
    dossierId: string | null = null,
    kind: 'sales' | 'memorial' | 'bank' = 'sales',
  ) {
    const created = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: adminId,
      kind,
      entryDate,
      description: 'Sales invoice',
      counterpartyId,
      invoiceNumber: null,
      lines,
      dossierId,
      bankLineId: null,
    });
    if (created.status !== 'ok') throw new Error(`createProposal failed: ${JSON.stringify(created)}`);
    return created.result;
  }

  async function postSale(
    adminId: string,
    entryDate: string,
    lines: ProposalLine[],
    counterpartyId: string | null = null,
    dossierId: string | null = null,
  ) {
    const draft = await draftSale(adminId, entryDate, lines, counterpartyId, dossierId);
    const approved = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: draft.id,
      expectedVersion: draft.version,
      idempotencyKey: key(),
    });
    if (approved.status !== 'ok') throw new Error(`approveProposal failed: ${JSON.stringify(approved)}`);
    return approved.result;
  }

  /** A revenue account with its Dutch reference chart code (RGS), as the owner or an import sets it. */
  /** Adds or changes a revenue account, with what it holds when `revenueKind` is given. */
  async function revenueAccount(
    adminId: string,
    code: string,
    name: string,
    rgsCode: string | null,
    revenueKind?: RevenueKind | null,
  ) {
    const [admin] = await t.services.db
      .select({ version: financeAdministrations.version })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, adminId));
    const saved = await t.commit(IDS.mara, financeUpsertAccounts, {
      administrationId: adminId,
      expectedVersion: admin?.version ?? 0,
      accounts: [
        {
          code,
          name,
          type: 'revenue',
          rgsCode,
          ...(revenueKind !== undefined ? { revenueKind } : {}),
          defaultVatCode: null,
          role: null,
          activeFrom: null,
          activeUntil: null,
        },
      ],
    });
    if (saved.status !== 'ok') throw new Error(`upsertAccounts failed: ${JSON.stringify(saved)}`);
  }

  return { draftSale, postSale, revenueAccount };
}
