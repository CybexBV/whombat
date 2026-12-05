/**
 * Ready dossiers without a draft in `finance.todo`:
 * - reports the real `noDraftReason` at `FINANCE_NO_DRAFT_REASON_MINOR` (fx rate waiting for ECB or manual, missing
 *   account role, rejected draft, reversed booking, drafting);
 * - omits `noDraftReason` below `FINANCE_NO_DRAFT_REASON_MINOR` so older apps keep decoding cleanly;
 * - leaves `noDraftReason` absent on `needs_review` dossiers whose checks fail.
 * Needs Postgres: exercises `finance.todo` snapshot queries, `dossierDraft`, chart roles, rejected drafts and reversals.
 */
import type { FinanceTodoList } from '@whombat/core/contracts';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_NO_DRAFT_REASON_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeAccounts, financeDossiers } from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import { financeDraftDossiers } from './booking/dossiers';
import { financeApproveProposal, financeRejectProposal, financeReverseEntry } from './commands/booking';
import { financeClosePeriod } from './commands/periods';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, key, apiCall, adminBody, seedParty, seedDossier, draftForDossier } = kit;

beforeAll(() => kit.init());

describe('To do ready-without-draft reasons', () => {
  it('carries the real noDraftReason for each ready dossier without a draft and omits it below minor 75', async () => {
    const std = (
      await apiCall('finance.administrationsCreate', {
        body: adminBody('NoDraftStd', {
          vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }],
        }),
      })
    ).administration.id as string;
    const emptyChart = (
      await apiCall('finance.administrationsCreate', {
        body: adminBody('NoDraftEmpty', {
          chart: 'empty',
          vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }],
        }),
      })
    ).administration.id as string;

    const supplier = await seedParty(std, 'Voorbeeld Cloud B.V.', {
      country: 'NL',
      vatId: 'NL001122339B01',
      accountCode: '4220',
      vatCode: 'nl_high',
    });

    // 1. Foreign currency covered by ECB (USD on EUR books) with no rate stored yet -> fx_rate with wantsEcb.
    const usdDossier = await seedDossier({
      adminId: std,
      counterpartyId: supplier,
      issueDate: '2026-04-01',
      invoiceNumber: 'USD-1',
      net: 10000,
      vat: 0,
      vatRate: null,
    });
    const [usdRow] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, usdDossier));
    await db()
      .update(financeDossiers)
      .set({ fields: { ...(usdRow?.fields ?? emptyInvoiceFields()), currency: 'USD' } })
      .where(eq(financeDossiers.id, usdDossier));

    // 2. Foreign currency ECB does not publish (ARS on EUR books) -> fx_rate without wantsEcb.
    const arsDossier = await seedDossier({
      adminId: std,
      counterpartyId: supplier,
      issueDate: '2026-04-02',
      invoiceNumber: 'ARS-1',
      net: 10000,
      vat: 0,
      vatRate: null,
    });
    const [arsRow] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, arsDossier));
    await db()
      .update(financeDossiers)
      .set({ fields: { ...(arsRow?.fields ?? emptyInvoiceFields()), currency: 'ARS' } })
      .where(eq(financeDossiers.id, arsDossier));

    // 3. Empty chart -> missing payables account role.
    const roleDossier = await seedDossier({
      adminId: emptyChart,
      issueDate: '2026-04-03',
      invoiceNumber: 'ROLE-1',
      net: 5000,
      vat: 1050,
      vatRate: '21',
    });

    // 4. Draft rejected by the owner -> dossier is ready again with reason `rejected`.
    const rejectedDossier = await seedDossier({
      adminId: std,
      counterpartyId: supplier,
      issueDate: '2026-04-04',
      invoiceNumber: 'REJ-1',
      net: 5000,
      vat: 1050,
      vatRate: '21',
    });
    const rejDraft = await draftForDossier(rejectedDossier);
    const rejRes = await t.commit(IDS.mara, financeRejectProposal, {
      proposalId: rejDraft.id,
      expectedVersion: rejDraft.version,
      reason: 'Wrong amount',
    });
    expect(rejRes.status).toBe('ok');

    // 5. Posted entry reversed -> dossier is ready again with reason `reversed`.
    const reversedDossier = await seedDossier({
      adminId: std,
      counterpartyId: supplier,
      issueDate: '2026-04-05',
      invoiceNumber: 'REV-1',
      net: 6000,
      vat: 1260,
      vatRate: '21',
    });
    const revDraft = await draftForDossier(reversedDossier);
    const appRes = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: revDraft.id,
      expectedVersion: revDraft.version,
      idempotencyKey: key(),
    });
    expect(appRes.status).toBe('ok');
    if (appRes.status !== 'ok') throw new Error('approve failed');
    const revRes = await t.commit(IDS.mara, financeReverseEntry, {
      entryId: appRes.result.entryId,
      entryDate: '2026-04-06',
      reason: 'Correction',
      idempotencyKey: key(),
    });
    expect(revRes.status).toBe('ok');

    // 6. Ready dossier that can be drafted right now (never drafted yet) -> `drafting`.
    const waitingDraftDossier = await seedDossier({
      adminId: std,
      counterpartyId: supplier,
      issueDate: '2026-04-07',
      invoiceNumber: 'WAIT-1',
      net: 7000,
      vat: 1470,
      vatRate: '21',
    });

    // 7. Failing-checks dossier in `needs_review` gets no `noDraftReason`.
    const badCheckDossier = await seedDossier({
      adminId: std,
      counterpartyId: supplier,
      issueDate: '2026-04-08',
      invoiceNumber: 'BAD-1',
      net: 7000,
      vat: 1470,
      vatRate: '21',
    });
    await db()
      .update(financeDossiers)
      .set({ status: 'needs_review', checks: [{ id: 'sums', ok: false, fields: ['totalGross'] }] })
      .where(eq(financeDossiers.id, badCheckDossier));

    // At session minor 75, every ready dossier without a draft carries its structured `noDraftReason`.
    const todo = await apiCall<FinanceTodoList>(
      'finance.todo',
      { query: { limit: 50 } },
      FINANCE_NO_DRAFT_REASON_MINOR,
    );
    const byDossier = (id: string) => todo.items.find((i) => i.key === `d:${id}`);

    expect(byDossier(usdDossier)?.noDraftReason).toEqual({
      code: 'fx_rate',
      currency: 'USD',
      baseCurrency: 'EUR',
      wantsEcb: true,
    });
    expect(byDossier(arsDossier)?.noDraftReason).toEqual({
      code: 'fx_rate',
      currency: 'ARS',
      baseCurrency: 'EUR',
    });
    expect(byDossier(roleDossier)?.noDraftReason).toEqual({
      code: 'missing_role',
      role: 'payables',
    });
    expect(byDossier(rejectedDossier)?.noDraftReason).toEqual({ code: 'rejected' });
    expect(byDossier(reversedDossier)?.noDraftReason).toEqual({ code: 'reversed' });
    expect(byDossier(waitingDraftDossier)?.noDraftReason).toEqual({ code: 'drafting' });
    expect(byDossier(badCheckDossier)?.noDraftReason).toBeUndefined();

    // Below minor 75, `noDraftReason` is omitted on the wire.
    const older = await apiCall<FinanceTodoList>(
      'finance.todo',
      { query: { limit: 50 } },
      FINANCE_NO_DRAFT_REASON_MINOR - 1,
    );
    for (const id of [
      usdDossier,
      arsDossier,
      roleDossier,
      rejectedDossier,
      reversedDossier,
      waitingDraftDossier,
    ]) {
      const row = older.items.find((i) => i.key === `d:${id}`);
      expect(row).toBeDefined();
      expect('noDraftReason' in (row as Record<string, unknown>)).toBe(false);
    }
  });

  it('uses the late-purchase booking-day scheme when computing noDraftReason instead of showing drafting forever', async () => {
    // Business was under KOR in Q1 (closed month 2026-03) and switched to standard VAT in Q2, with no vat_receivable role.
    const adminId = (
      await apiCall('finance.administrationsCreate', {
        body: adminBody('NoDraftLate', {
          formKind: 'eenmanszaak',
          legalForm: 'Eenmanszaak',
          vatPeriod: 'quarter',
          vatFiling: 'returns',
          vatSchemes: [
            { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'kor' },
            { startsOn: '2026-04-01', endsOn: null, scheme: 'standard' },
          ],
        }),
      })
    ).administration.id as string;

    // Remove the vat_receivable role from the chart so standard VAT drafting fails while KOR gross drafting succeeds.
    await db()
      .update(financeAccounts)
      .set({ role: null })
      .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.role, 'vat_receivable')));

    // Close March 2026 so a receipt dated in March drafts on 2026-04-01 (in Q2, standard VAT).
    const closed = await t.commit(IDS.mara, financeClosePeriod, {
      administrationId: adminId,
      period: '2026-03',
    });
    expect(closed.status).toBe('ok');

    const supplier = await seedParty(adminId, 'Voorbeeld Winkel B.V.', {
      country: 'NL',
      vatId: 'NL001122341B01',
      accountCode: '4220',
      vatCode: 'nl_high',
    });

    // Receipt dated in Q1 (KOR, closed March) with arrivedOn in Q3 (standard VAT):
    // issue-day drafting succeeds under KOR, yet booking-day drafting fails for missing `vat_receivable`.
    const lateReceipt = await seedDossier({
      adminId,
      counterpartyId: supplier,
      kind: 'receipt',
      issueDate: '2026-03-15',
      invoiceNumber: 'RCP-LATE-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
    });
    await db()
      .update(financeDossiers)
      .set({
        arrivedOn: '2026-07-10',
        receipt: {
          shop: 'Voorbeeld Winkel B.V.',
          date: '2026-03-15',
          total: 12100,
          currency: 'EUR',
          bought: 'other',
          vat: { kind: 'amounts', parts: [{ rate: '21', vat: 2100 }] },
          shopAddress: true,
          abroad: false,
          typingSeconds: 5,
          deductible: true,
          checks: [],
        },
      })
      .where(eq(financeDossiers.id, lateReceipt));

    // Confirm booking itself cannot draft this dossier (it stays ready without a draft).
    const drafted = await t.commit(IDS.mara, financeDraftDossiers, { dossierIds: [lateReceipt] });
    expect(drafted.status).toBe('ok');
    if (drafted.status === 'ok') expect(drafted.result.made).toHaveLength(0);

    const todo = await apiCall<FinanceTodoList>(
      'finance.todo',
      { query: { administrationId: adminId, limit: 50 } },
      FINANCE_NO_DRAFT_REASON_MINOR,
    );
    const row = todo.items.find((i) => i.key === `d:${lateReceipt}`);
    expect(row?.noDraftReason).toEqual({ code: 'missing_role', role: 'vat_receivable' });
  });
});
