/**
 * Whombat Finance's dated VAT schemes when they change:
 * - corrected dates make the drafts nobody edited again and hold an edited one (also in *Book all*, and older apps see
 *   neither the new reason nor dated periods in the history); a credit note's draft follows its invoice being booked
 *   and reversed; approving such a draft never teaches the supplier “no VAT”;
 * - the way of filing changes without touching the periods, a cleared confirmation clears them, and no scheme changes
 *   after today except a business's own first day; today's `vatFiling` follows the periods;
 * - a quarter without standard days has no regular return, one that combines returns waits for the accountant's 5g,
 *   and a fiscal unity's KOR quarter is no unity payment.
 * Needs Postgres: administrations, dated schemes, dossiers, drafts, entries and bank answers work together here.
 */
import {
  DraftLookReason,
  type FinanceAdministrationChange,
  newId,
  type ProposalLine,
  type VatSchemePeriod,
} from '@whombat/core';
import { shiftFinanceDay } from '@whombat/core/finance';
import { FINANCE_VAT_SCHEME_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeAdminChanges, financeAdministrations, financeCounterparties } from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import {
  financeApproveProposal,
  financeBankAnswer,
  financeReverseEntry,
  financeUpdateProposal,
} from './commands/booking';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const {
  db,
  key,
  serverToday,
  apiCall,
  adminBody,
  versionOf,
  seedParty,
  seedDossier,
  draftForDossier,
  pendingDraftOf,
  seedBankLine,
} = kit;

beforeAll(() => kit.init());

/** What a minor-42 app knows of live `look` reasons: none of the dated schemes' own. */
const MINOR_43_LOOK_CODES = new Set([
  'vat_sale_in_no_returns',
  'vat_eu_goods_threshold',
  'vat_credit_note_scheme',
  'vat_gross_in_returns',
]);
const DraftLookReason42 = DraftLookReason.options.filter((o) => !MINOR_43_LOOK_CODES.has(o.shape.code.value));
const knownAt42 = (reason: unknown) => DraftLookReason42.some((o) => o.safeParse(reason).success);

const splits = (lines: readonly ProposalLine[]) => lines.some((l) => l.accountCode === '1520');
const books = (lines: readonly ProposalLine[], code: ProposalLine['vatCode']) =>
  lines.some((l) => l.vatCode === code);

async function korBusiness(name: string, over: Parameters<typeof adminBody>[1] = {}) {
  const made = await apiCall('finance.administrationsCreate', {
    body: adminBody(name, {
      formKind: 'eenmanszaak',
      legalForm: 'Eenmanszaak',
      vatFiling: 'kor',
      vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'kor' }],
      ...over,
    }),
  });
  return made.administration.id as string;
}

const lookOf = async (adminId: string, proposalId: string, minor = FINANCE_VAT_SCHEME_MINOR) => {
  const todo = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 30 } }, minor);
  const row = todo.items.find((i: { proposal?: { id: string } }) => i.proposal?.id === proposalId);
  return (row?.proposal?.lookReasons ?? []) as { code: string }[];
};

describe('corrected scheme dates', () => {
  it('make the untouched drafts again, hold an edited one, and never teach the supplier “no VAT”', async () => {
    const adminId = await korBusiness('Corrected');
    const party = await seedParty(adminId, 'Voorbeeld Kantoor B.V.', {
      accountCode: '4100',
      vatCode: 'nl_high',
    });
    const dossier = (n: string) =>
      seedDossier({
        adminId,
        counterpartyId: party,
        issueDate: '2026-04-10',
        invoiceNumber: n,
        net: 10_000,
        vat: 2_100,
        vatRate: '21',
      });
    const untouched = await dossier('COR-1');
    const edited = await dossier('COR-2');
    const p1 = await draftForDossier(untouched);
    const p2 = await draftForDossier(edited);
    expect(books(p1.lines, 'none')).toBe(true);
    const owned = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: p2.id,
      expectedVersion: p2.version,
      lines: p2.lines.map((l, i) => (i === 0 ? { ...l, description: 'Bureaustoelen' } : l)),
    });
    expect(owned.status).toBe('ok');

    // KOR really ended on 31 March.
    const corrected = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: {
          vatSchemes: [
            { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'kor' },
            { startsOn: '2026-04-01', endsOn: null, scheme: 'standard' },
          ],
        },
      },
    });
    expect(corrected.administration.vatFiling).toBe('returns');

    const again = await pendingDraftOf(untouched);
    expect(again && splits(again.lines)).toBe(true);
    const kept = await pendingDraftOf(edited);
    if (!kept) throw new Error('edited draft gone');
    expect(books(kept.lines, 'none')).toBe(true);
    expect(await lookOf(adminId, kept.id)).toContainEqual({ code: 'vat_gross_in_returns' });
    expect((await lookOf(adminId, kept.id, FINANCE_VAT_SCHEME_MINOR - 1)).every(knownAt42)).toBe(true);

    // *Book all* skips it under its lock; an older app's refusal names only reasons it knows.
    const bookAll = (minor: number) =>
      apiCall(
        'finance.proposalsApprove',
        {
          params: { proposalId: kept.id },
          body: {
            expectedVersion: kept.version,
            idempotencyKey: key(),
            bookAll: { pressId: `press_gross_${minor}` },
          },
        },
        minor,
      );
    await expect(bookAll(FINANCE_VAT_SCHEME_MINOR)).rejects.toMatchObject({
      extra: { details: { code: 'needs_look', reasons: [{ code: 'vat_gross_in_returns' }] } },
    });
    const older = await bookAll(FINANCE_VAT_SCHEME_MINOR - 1).catch(
      (e: { extra: { details: unknown } }) => e,
    );
    const details = (older as { extra: { details: { code: string; reasons: unknown[] } } }).extra.details;
    expect(details.code).toBe('needs_look');
    expect(details.reasons.every(knownAt42)).toBe(true);

    // Booked as the owner chose, it teaches the account, never “no VAT”.
    const posted = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: kept.id,
      expectedVersion: kept.version,
      idempotencyKey: key(),
    });
    expect(posted.status).toBe('ok');
    const [party2] = await db()
      .select()
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, party));
    expect((party2?.defaultVatCode as Record<string, string> | undefined)?.[adminId]).not.toBe('none');
  });

  it('make a credit note’s draft again when the invoice it credits is booked and when that booking is reversed', async () => {
    const adminId = await korBusiness('CreditFollows');
    const party = await seedParty(adminId, 'Voorbeeld Meubel B.V.', {
      accountCode: '4100',
      vatCode: 'nl_high',
    });
    const invoice = await seedDossier({
      adminId,
      counterpartyId: party,
      issueDate: '2026-05-01',
      invoiceNumber: 'CNF-1',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    const credit = await seedDossier({
      adminId,
      counterpartyId: party,
      kind: 'purchase_credit_note',
      issueDate: '2026-06-01',
      invoiceNumber: 'CNF-1-C',
      creditedInvoiceNumber: 'CNF-1',
      relatedDossierId: invoice,
      net: 5_000,
      vat: 1_050,
      vatRate: '21',
    });
    const invoiceDraft = await draftForDossier(invoice);
    const creditDraft = await draftForDossier(credit);
    // The invoice isn't booked yet: how to credit it is open.
    expect(splits(creditDraft.lines)).toBe(true);

    const posted = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: invoiceDraft.id,
      expectedVersion: invoiceDraft.version,
      idempotencyKey: key(),
    });
    if (posted.status !== 'ok') throw new Error('invoice not booked');
    const afterPost = await pendingDraftOf(credit);
    expect(afterPost && !splits(afterPost.lines) && books(afterPost.lines, 'none')).toBe(true);

    await t.commit(IDS.mara, financeReverseEntry, {
      entryId: posted.result.entryId,
      entryDate: '2026-05-02',
      reason: 'Wrong supplier',
      idempotencyKey: key(),
    });
    const afterReverse = await pendingDraftOf(credit);
    expect(afterReverse && splits(afterReverse.lines)).toBe(true);
  });
});

describe('changing how VAT is filed', () => {
  const korQuarter: VatSchemePeriod[] = [
    { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'kor' },
    { startsOn: '2026-04-01', endsOn: null, scheme: 'standard' },
  ];

  it('leaves the periods alone between returns, mixed and unity, also when an older app saved it', async () => {
    const adminId = await korBusiness('SameScheme', { vatFiling: 'returns', vatSchemes: korQuarter });
    const mixed = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: { vatFiling: 'mixed' },
        effectiveFrom: await serverToday(),
      },
    });
    expect(mixed.administration.vatSchemes).toEqual(korQuarter);

    // An older runtime's own edit, seen on the next read.
    await db()
      .update(financeAdministrations)
      .set({ vatFiling: 'unity' })
      .where(eq(financeAdministrations.id, adminId));
    await db()
      .insert(financeAdminChanges)
      .values({
        id: newId('financeAdminChange'),
        burrowId: TEST_BURROW_ID,
        adminId,
        version: (await versionOf(adminId)) + 1,
        effectiveFrom: await serverToday(),
        changed: { vatFiling: { from: 'mixed', to: 'unity' } },
        at: new Date(Date.now() + 60_000),
      });
    const read = await apiCall('finance.administrationsGet', { params: { administrationId: adminId } });
    expect(read.administration.vatSchemes).toEqual(korQuarter);
    expect(read.administration.vatFiling).toBe('unity');
  });

  it('clears the periods with the confirmation, on the save and on a fresh read', async () => {
    const adminId = await korBusiness('Cleared');
    const cleared = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: { expectedVersion: await versionOf(adminId), changes: { vatFiling: null } },
    });
    expect(cleared.administration.vatFiling).toBeNull();
    expect(cleared.administration.vatSchemes ?? []).toEqual([]);
    const read = await apiCall('finance.administrationsGet', { params: { administrationId: adminId } });
    expect(read.administration.vatFiling).toBeNull();
    expect(read.administration.vatSchemes ?? []).toEqual([]);
  });

  it('refuses a scheme that changes after today, except from a business’s own first day', async () => {
    const today = await serverToday();
    const tomorrow = shiftFinanceDay(today as Parameters<typeof shiftFinanceDay>[0], 1);
    const adminId = await korBusiness('NoFuture', { vatFiling: 'returns', vatSchemes: korQuarter });
    await expect(
      apiCall('finance.administrationsUpdate', {
        params: { administrationId: adminId },
        body: {
          expectedVersion: await versionOf(adminId),
          changes: { vatSchemes: [...korQuarter.slice(0, 1), { ...korQuarter[1], endsOn: today }] },
        },
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      apiCall('finance.administrationsUpdate', {
        params: { administrationId: adminId },
        body: {
          expectedVersion: await versionOf(adminId),
          changes: { vatFiling: 'kor' },
          effectiveFrom: tomorrow,
        },
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    // Set up ahead of its first day: KOR may start on that day.
    const firstDay = `${Number(today.slice(0, 4)) + 1}-01-01`;
    const ahead = await korBusiness('SetUpAhead', {
      startDate: firstDay,
      vatSchemes: [{ startsOn: firstDay, endsOn: null, scheme: 'kor' }],
    });
    const read = await apiCall('finance.administrationsGet', { params: { administrationId: ahead } });
    expect(read.administration.vatFiling).toBe('kor');
  });

  it('reports today’s VAT filing from the periods, whatever the stored copy says', async () => {
    const adminId = await korBusiness('Mirror', { vatFiling: 'returns', vatSchemes: korQuarter });
    await db()
      .update(financeAdministrations)
      .set({ vatFiling: 'kor' })
      .where(eq(financeAdministrations.id, adminId));
    const read = await apiCall('finance.administrationsGet', { params: { administrationId: adminId } });
    expect(read.administration.vatFiling).toBe('returns');
    const overview = await apiCall('finance.overview', { query: { administrationId: adminId } });
    expect(overview.businesses[0].vat?.scheme).toBe('standard');
  });

  it('keeps dated periods out of an older app’s history', async () => {
    const adminId = await korBusiness('History', { vatFiling: 'returns', vatSchemes: korQuarter });
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: {
          vatSchemes: [
            { startsOn: '2026-01-01', endsOn: '2026-02-28', scheme: 'kor' },
            { startsOn: '2026-03-01', endsOn: null, scheme: 'standard' },
          ],
        },
      },
    });
    const keys = async (minor: number) => {
      const got = await apiCall(
        'finance.administrationsGet',
        { params: { administrationId: adminId } },
        minor,
      );
      return (got.changes as FinanceAdministrationChange[]).flatMap((c) => Object.keys(c.changed));
    };
    expect(await keys(FINANCE_VAT_SCHEME_MINOR)).toContain('vatSchemes');
    expect(await keys(FINANCE_VAT_SCHEME_MINOR - 1)).not.toContain('vatSchemes');
  });
});

describe('a quarter’s regular return', () => {
  it('is none for a quarter of KOR then exempt, or of KOR from the books’ first day', async () => {
    const korExempt = await korBusiness('KorExempt', {
      vatFiling: 'exempt',
      vatSchemes: [
        { startsOn: '2026-01-01', endsOn: '2026-10-15', scheme: 'kor' },
        { startsOn: '2026-10-16', endsOn: null, scheme: 'exempt' },
      ],
    });
    const q4 = await apiCall('finance.reportsVat', {
      query: { administrationId: korExempt, period: '2026-Q4' },
    });
    expect(q4.vatScheme).toBe('exempt');

    const late = await korBusiness('LateStart', {
      startDate: '2026-08-15',
      vatSchemes: [{ startsOn: '2026-08-15', endsOn: null, scheme: 'kor' }],
    });
    const q3 = await apiCall('finance.reportsVat', { query: { administrationId: late, period: '2026-Q3' } });
    expect(q3.vatScheme).toBe('kor');
  });

  it('waits for the accountant’s 5g when it combines standard and KOR days', async () => {
    const adminId = await korBusiness('Combined', {
      vatSchemes: [
        { startsOn: '2026-01-01', endsOn: '2026-02-14', scheme: 'standard' },
        { startsOn: '2026-02-15', endsOn: null, scheme: 'kor' },
      ],
    });
    const customer = await seedParty(adminId, 'Voorbeeld Klant B.V.', { accountCode: '8000' });
    const sale = await seedDossier({
      adminId,
      counterpartyId: customer,
      kind: 'sales_invoice',
      issueDate: '2026-01-20',
      invoiceNumber: 'CMB-1',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    const draft = await draftForDossier(sale);
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: draft.id,
      expectedVersion: draft.version,
      idempotencyKey: key(),
    });
    const bank = await apiCall('finance.bankAccountsUpsert', {
      params: { administrationId: adminId },
      body: { iban: 'NL91ABNA0417164300', name: 'Checking', currency: 'EUR', accountCode: '1100' },
    });
    const line = await seedBankLine({
      adminId,
      bankAccountId: bank.bankAccount.id,
      amount: -2_100,
      bookingDate: '2026-04-25',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: 'NL86INGB0002445588',
      description: 'OB Q1 2026',
    });
    const answered = await t.commit(IDS.mara, financeBankAnswer, {
      bankLineId: line,
      body: { expectedDraft: null, answer: 'vat', vatPeriod: '2026-Q1' },
    });
    expect(answered.status).toBe('ok');
    const todo = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 30 } });
    const row = todo.items.find((i: { bankLine?: { id: string } }) => i.bankLine?.id === line);
    expect(row?.proposal?.lookReasons).toContainEqual(expect.objectContaining({ code: 'vat_incomplete' }));
  });

  it('of a fiscal unity’s KOR quarter is no unity payment', async () => {
    const adminId = await korBusiness('UnityKor', {
      vatFiling: 'unity',
      vatSchemes: [
        { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'kor' },
        { startsOn: '2026-04-01', endsOn: null, scheme: 'standard' },
      ],
    });
    const bank = await apiCall('finance.bankAccountsUpsert', {
      params: { administrationId: adminId },
      body: { iban: 'NL02ABNA0123456789', name: 'Checking', currency: 'EUR', accountCode: '1100' },
    });
    const pay = async (period: string, bookingDate: string) => {
      const line = await seedBankLine({
        adminId,
        bankAccountId: bank.bankAccount.id,
        amount: -1_000,
        bookingDate,
        counterpartyName: 'Belastingdienst',
        counterpartyIban: 'NL86INGB0002445588',
        description: `OB ${period}`,
      });
      await t.commit(IDS.mara, financeBankAnswer, {
        bankLineId: line,
        body: { expectedDraft: null, answer: 'vat', vatPeriod: period },
      });
      const todo = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 30 } });
      const row = todo.items.find((i: { bankLine?: { id: string } }) => i.bankLine?.id === line);
      return ((row?.proposal?.lookReasons ?? []) as { code: string }[]).map((r) => r.code);
    };
    expect(await pay('2026-Q1', '2026-04-20')).not.toContain('vat_unity');
    expect(await pay('2026-Q2', '2026-07-20')).toContain('vat_unity');
  });
});
