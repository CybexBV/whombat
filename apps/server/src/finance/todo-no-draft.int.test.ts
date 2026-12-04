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
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeDossiers } from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import { financeApproveProposal, financeRejectProposal, financeReverseEntry } from './commands/booking';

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
});
