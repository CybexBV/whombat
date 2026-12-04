/**
 * Whombat Finance's dated VAT schemes when they change:
 * - corrected dates make the drafts nobody edited again and hold an edited one (also in *Book all* and *Approve and
 *   book*, and older apps see neither the new reason nor dated periods in the history) until the owner keeps its VAT;
 *   a credit note's draft follows its invoice being booked and reversed; approving such a draft never teaches the
 *   supplier “no VAT”;
 * - the way of filing changes without touching the periods, a cleared confirmation clears them, and no scheme changes
 *   after today except a business's own first day; today's `vatFiling` follows the periods;
 * - a quarter without standard days has no regular return, one that combines returns shows the regular return's figure
 *   apart from what its KOR days owe and the input VAT booked on them (a reversal on its original's side), and waits
 *   for the accountant's 5g, and a fiscal unity's KOR quarter is no unity payment;
 * - what a change leaves behind: a full-amount draft set for a KOR day is held once its day is standard (a moved date and
 *   new words don't clear it, nor does a change of other days hold the owner's own), a credit note follows how its
 *   invoice is booked now (also after *No VAT on it*, and its reverse charge beside input VAT), a cleared answer holds
 *   full-amount drafts, a reversal never moves a rebuilt KOR start, an older release's drafts and credit notes are made
 *   again once (also when Finance is switched on later or a Settings save came first) and its owner's full-amount drafts
 *   are held as set under KOR, a redraft never replaces a draft changed after it read it, a business set up ahead
 *   reads by its first day, and a KOR quarter that deducts VAT says so everywhere.
 * Needs Postgres: administrations, dated schemes, dossiers, drafts, entries and bank answers work together here.
 */
import { readFileSync } from 'node:fs';
import {
  DraftLookReason,
  type FinanceAdministrationChange,
  newId,
  type ProposalLine,
  type VatSchemePeriod,
} from '@whombat/core';
import { shiftFinanceDay, vatPeriodOf } from '@whombat/core/finance';
import { FINANCE_VAT_SCHEME_MINOR } from '@whombat/protocol/session';
import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAdminChanges,
  financeAdministrations,
  financeCounterparties,
  financeEntries,
  financeProposals,
  financeVatSchemes,
} from '../db/schema/index';
import { callTool } from '../mcp/server';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import { replaceUntouchedDraft } from './booking/drafts';
import { financeRedraftForVatSchemes, redraftForVatSchemesOnce } from './booking/vat-update-redraft';
import {
  financeApproveProposal,
  financeBankAnswer,
  financeReverseEntry,
  financeUpdateProposal,
} from './commands/booking';
import { financeSetEnabled } from './commands/settings';
import { financeOverview } from './overview';
import { financeCsv } from './reports/csv';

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

/** What a minor-60 app knows of live `look` reasons: none of the dated schemes' own. */
const MINOR_54_LOOK_CODES = new Set([
  'vat_sale_in_no_returns',
  'vat_eu_goods_threshold',
  'vat_credit_note_scheme',
  'vat_gross_in_returns',
  'vat_credit_note_booking',
]);
const DraftLookReason53 = DraftLookReason.options.filter((o) => !MINOR_54_LOOK_CODES.has(o.shape.code.value));
const knownAt53 = (reason: unknown) => DraftLookReason53.some((o) => o.safeParse(reason).success);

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
    expect((await lookOf(adminId, kept.id, FINANCE_VAT_SCHEME_MINOR - 1)).every(knownAt53)).toBe(true);

    // New words are no choice about its VAT: it stays held.
    const renamed = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: kept.id,
      expectedVersion: kept.version,
      description: 'Bureaustoelen kantoor',
    });
    if (renamed.status !== 'ok') throw new Error('description not saved');
    expect(await lookOf(adminId, kept.id)).toContainEqual({ code: 'vat_gross_in_returns' });
    kept.version = renamed.result.version;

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
    expect(details.reasons.every(knownAt53)).toBe(true);

    // *Approve and book* refuses it too; an older app hears of a draft that no longer fits.
    expect(await approveRefusal(kept)).toMatchObject({
      code: 'needs_look',
      reasons: [{ code: 'vat_gross_in_returns' }],
    });
    expect(await approveRefusal(kept, FINANCE_VAT_SCHEME_MINOR - 1)).toMatchObject({
      code: 'draft_outdated',
    });

    // The owner keeps the VAT in the cost: booked as they chose, it teaches the account, never “no VAT”.
    const chosen = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: kept.id,
      expectedVersion: kept.version,
      keepVat: true,
    });
    if (chosen.status !== 'ok') throw new Error('VAT choice not saved');
    expect(books(chosen.result.lines, 'none')).toBe(true);
    expect(await lookOf(adminId, kept.id)).toEqual([]);
    const posted = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: kept.id,
      expectedVersion: chosen.result.version,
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
        effectiveFrom: '2026-01-01',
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
        effectiveFrom: '2026-01-01',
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

    // A KOR answer is a change from what the periods say, not from the stale copy, so it moves them.
    const today = await serverToday();
    const answered = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: { vatFiling: 'kor' },
        effectiveFrom: today,
      },
    });
    expect(answered.administration.vatSchemes.at(-1)).toEqual({
      startsOn: today,
      endsOn: null,
      scheme: 'kor',
    });
  });

  it('refuses an empty period list unless VAT filing is cleared with it', async () => {
    const adminId = await korBusiness('EmptyList', { vatFiling: 'returns', vatSchemes: korQuarter });
    await expect(
      apiCall('finance.administrationsUpdate', {
        params: { administrationId: adminId },
        body: { expectedVersion: await versionOf(adminId), changes: { vatSchemes: [] } },
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    const read = await apiCall('finance.administrationsGet', { params: { administrationId: adminId } });
    expect(read.administration.vatSchemes).toEqual(korQuarter);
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

  it('shows the regular return’s figure from its standard days, and its KOR days’ VAT due and deducted VAT apart', async () => {
    const adminId = await korBusiness('SplitQuarter', { vatFiling: 'returns', vatSchemes: standardOnly });
    const post = async (draft: { id: string; version: number }) =>
      expect((await approve(draft)).status).toBe('ok');
    // While June is a standard day, a Dutch supplier's €100 + €21 is booked with its €21 input VAT; then the KOR start
    // is set back to 15 May.
    const printer = await party(adminId, 'Voorbeeld Drukker B.V.');
    const deducted = await draftForDossier(await invoiceOf(adminId, printer, 'sq-0', '2026-06-05'));
    expect(splits(deducted.lines)).toBe(true);
    await post(deducted);
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: {
          vatFiling: 'kor',
          vatSchemes: [
            { startsOn: '2026-01-01', endsOn: '2026-05-14', scheme: 'standard' },
            { startsOn: '2026-05-15', endsOn: null, scheme: 'kor' },
          ],
        },
      },
    });
    // €210 VAT on a sale in April, a standard day.
    const customer = await seedParty(adminId, 'Voorbeeld Klant B.V.', { accountCode: '8000' });
    const sale = await seedDossier({
      adminId,
      counterpartyId: customer,
      kind: 'sales_invoice',
      issueDate: '2026-04-10',
      invoiceNumber: 'SQ-1',
      buyerName: 'Voorbeeld Klant B.V.',
      net: 100_000,
      vat: 21_000,
      vatRate: '21',
    });
    await post(await draftForDossier(sale));
    // €21 VAT due on a service from abroad in June, a KOR day.
    const supplier = await seedParty(adminId, 'Example Cloud GmbH', {
      accountCode: '4100',
      country: 'DE',
      vatId: 'DE123456789',
      vatCode: 'eu_services',
    });
    const service = await seedDossier({
      adminId,
      counterpartyId: supplier,
      issueDate: '2026-06-10',
      invoiceNumber: 'sq-2',
      supplierName: 'Example Cloud GmbH',
      supplierVatId: 'DE123456789',
      net: 10_000,
      vat: 0,
      vatRate: '21',
      vatCode: 'eu_services',
    });
    await post(await draftForDossier(service));

    const report = await apiCall('finance.reportsVat', {
      query: { administrationId: adminId, period: '2026-Q2' },
    });
    expect(report.vatScheme).toBe('changed');
    expect(report.rubrics.find((r: { rubric: string }) => r.rubric === '5g')?.vat).toBe(21_000);
    expect(report.split).toEqual({ regular: 21_000, incidental: 2_100, inputVat: 2_100 });
    const older = await apiCall(
      'finance.reportsVat',
      { query: { administrationId: adminId, period: '2026-Q2' } },
      FINANCE_VAT_SCHEME_MINOR - 1,
    );
    expect(older.split).toBeUndefined();

    const overview = await financeOverview(
      db(),
      TEST_BURROW_ID,
      '2026-06-20',
      adminId,
      FINANCE_VAT_SCHEME_MINOR,
    );
    expect(overview.businesses[0]?.vat).toMatchObject({
      period: '2026-Q2',
      scheme: 'changed',
      due: '2026-07-31',
      split: { regular: 21_000, incidental: 2_100, inputVat: 2_100 },
    });
  });

  it('counts a reversal on the side of the entry it reverses', async () => {
    const adminId = await korBusiness('SplitReversal', {
      vatFiling: 'returns',
      vatSchemes: [
        { startsOn: '2026-01-01', endsOn: '2026-05-14', scheme: 'kor' },
        { startsOn: '2026-05-15', endsOn: null, scheme: 'standard' },
      ],
    });
    // €210 VAT on a sale in June, a standard day.
    const customer = await seedParty(adminId, 'Voorbeeld Klant B.V.', { accountCode: '8000' });
    const sale = await seedDossier({
      adminId,
      counterpartyId: customer,
      kind: 'sales_invoice',
      issueDate: '2026-06-05',
      invoiceNumber: 'SR-1',
      buyerName: 'Voorbeeld Klant B.V.',
      net: 100_000,
      vat: 21_000,
      vatRate: '21',
    });
    expect((await approve(await draftForDossier(sale))).status).toBe('ok');
    // Two services from abroad on KOR days in May, €21 and €10.50 VAT due; the second is reversed on 20 June.
    const supplier = await seedParty(adminId, 'Example Cloud GmbH', {
      accountCode: '4100',
      country: 'DE',
      vatId: 'DE123456789',
      vatCode: 'eu_services',
    });
    const service = (invoiceNumber: string, issueDate: string, net: number) =>
      seedDossier({
        adminId,
        counterpartyId: supplier,
        issueDate,
        invoiceNumber,
        supplierName: 'Example Cloud GmbH',
        supplierVatId: 'DE123456789',
        net,
        vat: 0,
        vatRate: '21',
        vatCode: 'eu_services',
      });
    expect((await approve(await draftForDossier(await service('sr-2', '2026-05-10', 10_000)))).status).toBe(
      'ok',
    );
    const second = await approve(await draftForDossier(await service('sr-3', '2026-05-11', 5_000)));
    if (second.status !== 'ok') throw new Error('service not booked');
    const reversed = await t.commit(IDS.mara, financeReverseEntry, {
      entryId: second.result.entryId,
      entryDate: '2026-06-20',
      reason: 'Booked twice',
      idempotencyKey: key(),
    });
    expect(reversed.status).toBe('ok');

    const report = await apiCall('finance.reportsVat', {
      query: { administrationId: adminId, period: '2026-Q2' },
    });
    expect(report.split).toEqual({ regular: 21_000, incidental: 2_100 });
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

const party = (adminId: string, name: string) =>
  seedParty(adminId, name, { accountCode: '4100', vatCode: 'nl_high' });
const invoiceOf = (adminId: string, counterpartyId: string, invoiceNumber: string, issueDate: string) =>
  seedDossier({ adminId, counterpartyId, issueDate, invoiceNumber, net: 10_000, vat: 2_100, vatRate: '21' });
const creditOf = (
  adminId: string,
  counterpartyId: string,
  invoice: string,
  invoiceNumber: string,
  issueDate: string,
) =>
  seedDossier({
    adminId,
    counterpartyId,
    kind: 'purchase_credit_note',
    issueDate,
    invoiceNumber,
    creditedInvoiceNumber: invoiceNumber.replace(/-[a-z]$/, ''),
    relatedDossierId: invoice,
    net: 5_000,
    vat: 1_050,
    vatRate: '21',
  });
const editDescription = (
  draft: { id: string; version: number; lines: ProposalLine[] },
  description: string,
) =>
  t.commit(IDS.mara, financeUpdateProposal, {
    proposalId: draft.id,
    expectedVersion: draft.version,
    lines: draft.lines.map((l, i) => (i === 0 ? { ...l, description } : l)),
  });
const approve = (draft: { id: string; version: number }) =>
  t.commit(IDS.mara, financeApproveProposal, {
    proposalId: draft.id,
    expectedVersion: draft.version,
    idempotencyKey: key(),
  });
const bookAllRefusal = async (draft: { id: string; version: number }) => {
  const refused = await apiCall('finance.proposalsApprove', {
    params: { proposalId: draft.id },
    body: {
      expectedVersion: draft.version,
      idempotencyKey: key(),
      bookAll: { pressId: `press_${draft.id}` },
    },
  }).catch((e: { extra?: { details?: { code: string; reasons?: unknown[] } } }) => e);
  return (refused as { extra?: { details?: { code: string; reasons?: unknown[] } } }).extra?.details ?? null;
};
/** What *Approve and book* refuses with, at a session minor (null when it books). */
const approveRefusal = async (draft: { id: string; version: number }, minor = FINANCE_VAT_SCHEME_MINOR) => {
  const refused = await apiCall(
    'finance.proposalsApprove',
    {
      params: { proposalId: draft.id },
      body: { expectedVersion: draft.version, idempotencyKey: key() },
    },
    minor,
  ).catch((e: { extra?: { details?: { code: string; reasons?: unknown[] } } }) => e);
  return (refused as { extra?: { details?: { code: string; reasons?: unknown[] } } }).extra?.details ?? null;
};
const standardOnly: VatSchemePeriod[] = [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }];

/** What an older release left: KOR from the books' first day, no dated periods, and its drafts not caught up. */
async function asOlderRelease(adminId: string) {
  await db().delete(financeVatSchemes).where(eq(financeVatSchemes.adminId, adminId));
  await db().delete(financeAdminChanges).where(eq(financeAdminChanges.adminId, adminId));
  await db()
    .update(financeAdministrations)
    .set({ vatFiling: 'kor', vatSchemesCaughtUpAt: null })
    .where(eq(financeAdministrations.id, adminId));
  await db()
    .insert(financeAdminChanges)
    .values({
      id: newId('financeAdminChange'),
      burrowId: TEST_BURROW_ID,
      adminId,
      version: await versionOf(adminId),
      effectiveFrom: '2026-01-01',
      changed: { vatFiling: { from: null, to: 'kor' } },
      at: new Date(),
    });
}

describe('what a scheme change leaves behind', () => {
  it('keeps ready a standard business’s purchase the owner booked at the full amount', async () => {
    const adminId = await korBusiness('HotelAbroad', { vatFiling: 'returns', vatSchemes: standardOnly });
    const hotel = await seedParty(adminId, 'Example Hotel GmbH', {
      accountCode: '4100',
      country: 'DE',
      vatId: 'DE123456789',
    });
    const dossier = await seedDossier({
      adminId,
      counterpartyId: hotel,
      issueDate: '2026-05-04',
      invoiceNumber: 'hot-1',
      net: 10_000,
      vat: 1_900,
      vatRate: '19',
      supplierName: 'Example Hotel GmbH',
      supplierVatId: 'DE123456789',
    });
    const draft = await draftForDossier(dossier);
    // German VAT is no Dutch input VAT: the owner books the hotel at its full amount.
    const payable = draft.lines.find((l) => l.credit === 11_900);
    const cost = draft.lines.find((l) => l.accountCode === '4100');
    if (!payable || !cost) throw new Error('unexpected draft');
    const owned = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: draft.id,
      expectedVersion: draft.version,
      lines: [{ ...cost, debit: 11_900, credit: 0, vatCode: 'none', vatRate: null, vatBase: null }, payable],
    });
    expect(owned.status).toBe('ok');
    const kept = await pendingDraftOf(dossier);
    if (!kept) throw new Error('draft gone');
    expect(await lookOf(adminId, kept.id)).toEqual([]);

    // A KOR spell in March, closed, changes no day of May's: the hotel stays as the owner booked it.
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: {
          vatSchemes: [
            { startsOn: '2026-01-01', endsOn: '2026-02-28', scheme: 'standard' },
            { startsOn: '2026-03-01', endsOn: '2026-03-31', scheme: 'kor' },
            { startsOn: '2026-04-01', endsOn: null, scheme: 'standard' },
          ],
        },
      },
    });
    expect(await lookOf(adminId, kept.id)).toEqual([]);
  });

  it('holds a full-amount draft of a KOR day moved to a standard day, and keeps it held when its words change', async () => {
    const adminId = await korBusiness('MovedOutOfKor', {
      vatFiling: 'returns',
      vatSchemes: [
        { startsOn: '2026-01-01', endsOn: '2026-06-30', scheme: 'kor' },
        { startsOn: '2026-07-01', endsOn: null, scheme: 'standard' },
      ],
    });
    const supplier = await party(adminId, 'Voorbeeld Drukwerk B.V.');
    const dossier = await invoiceOf(adminId, supplier, 'mo-1', '2026-06-30');
    const draft = await draftForDossier(dossier);
    expect(books(draft.lines, 'none')).toBe(true);
    expect(draft.lines.some((l) => l.debit === 12_100)).toBe(true);

    // The owner corrects only its day, to one with VAT returns: the €21 it could deduct is still in the cost.
    const moved = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: draft.id,
      expectedVersion: draft.version,
      entryDate: '2026-07-02',
    });
    expect(moved.status).toBe('ok');
    const held = await pendingDraftOf(dossier);
    if (!held) throw new Error('draft gone');
    expect(await lookOf(adminId, held.id)).toContainEqual({ code: 'vat_gross_in_returns' });
    expect(await bookAllRefusal(held)).toMatchObject({
      code: 'needs_look',
      reasons: [{ code: 'vat_gross_in_returns' }],
    });
    expect(await approveRefusal(held)).toMatchObject({
      code: 'needs_look',
      reasons: [{ code: 'vat_gross_in_returns' }],
    });
    expect(await approveRefusal(held, FINANCE_VAT_SCHEME_MINOR - 1)).toMatchObject({
      code: 'draft_outdated',
    });
    expect((await lookOf(adminId, held.id, FINANCE_VAT_SCHEME_MINOR - 1)).map((r) => r.code)).toEqual([
      'draft_outdated',
    ]);
    // Nor does the assistant get a card to post it.
    const asked = await callTool(t.services, await kit.ownerTurn(), 'finance_post', {
      proposalId: held.id,
      expectedVersion: held.version,
    });
    expect(asked.isError).toBe(true);
    expect(JSON.stringify(asked.structuredContent)).toContain('vat_gross_in_returns');

    expect((await editDescription(held, 'Drukwerk juli')).status).toBe('ok');
    const renamed = await pendingDraftOf(dossier);
    if (!renamed) throw new Error('draft gone');
    expect(await lookOf(adminId, renamed.id)).toContainEqual({ code: 'vat_gross_in_returns' });
  });

  it('holds a credit note whose VAT differs from how its invoice is booked now, and skips one made again', async () => {
    const adminId = await korBusiness('CreditMisfit', {
      vatFiling: 'returns',
      vatSchemes: [
        { startsOn: '2026-01-01', endsOn: '2026-06-30', scheme: 'kor' },
        { startsOn: '2026-07-01', endsOn: null, scheme: 'standard' },
      ],
    });
    const supplier = await party(adminId, 'Voorbeeld Stoelen B.V.');
    const invoice = await invoiceOf(adminId, supplier, 'cm-1', '2026-05-01');
    const editedCredit = await creditOf(adminId, supplier, invoice, 'cm-1-c', '2026-07-15');
    const untouchedCredit = await creditOf(adminId, supplier, invoice, 'cm-1-d', '2026-07-16');
    const invoiceDraft = await draftForDossier(invoice);
    expect(books(invoiceDraft.lines, 'none')).toBe(true);
    const editedDraft = await draftForDossier(editedCredit);
    const untouchedDraft = await draftForDossier(untouchedCredit);
    // The invoice isn't booked yet: the credit notes split the VAT, and the owner edits one of them.
    expect(splits(editedDraft.lines)).toBe(true);
    expect((await editDescription(editedDraft, 'Retour stoelen')).status).toBe('ok');

    expect((await approve(invoiceDraft)).status).toBe('ok');
    const kept = await pendingDraftOf(editedCredit);
    if (!kept) throw new Error('credit note draft gone');
    expect(splits(kept.lines)).toBe(true);
    const misfit = { code: 'vat_credit_note_booking', why: 'booked_without_vat' };
    expect(await lookOf(adminId, kept.id)).toContainEqual(misfit);
    expect((await lookOf(adminId, kept.id, FINANCE_VAT_SCHEME_MINOR - 1)).every(knownAt53)).toBe(true);
    const refused = await bookAllRefusal(kept);
    expect(refused?.code).toBe('needs_look');
    expect(refused?.reasons).toContainEqual(misfit);

    // The untouched one was made again when the invoice was booked: *Book all* skips what it had read.
    expect(await bookAllRefusal(untouchedDraft)).toMatchObject({ code: 'draft_outdated' });
  });

  it('makes an unedited credit note again when its invoice is set to no VAT', async () => {
    const adminId = await korBusiness('SetVatCredit', { vatFiling: 'returns', vatSchemes: standardOnly });
    const supplier = await party(adminId, 'Voorbeeld Lampen B.V.');
    const invoice = await invoiceOf(adminId, supplier, 'sv-1', '2026-04-10');
    const credit = await creditOf(adminId, supplier, invoice, 'sv-1-c', '2026-07-15');
    const invoiceDraft = await draftForDossier(invoice);
    const posted = await apiCall('finance.proposalsApprove', {
      params: { proposalId: invoiceDraft.id },
      body: { expectedVersion: invoiceDraft.version, idempotencyKey: key() },
    });
    const creditDraft = await draftForDossier(credit);
    expect(splits(creditDraft.lines)).toBe(true);
    const entry = posted.entry as { id: string; lines: { id: string; accountCode: string }[] };
    const cost = entry.lines.find((l) => l.accountCode === '4100');
    if (!cost) throw new Error('no cost line');
    await apiCall('finance.entriesSetVat', {
      params: { entryId: entry.id },
      body: { lineId: cost.id, vatCode: 'none', idempotencyKey: key() },
    });
    const again = await pendingDraftOf(credit);
    if (!again) throw new Error('credit note draft gone');
    expect(splits(again.lines)).toBe(false);
    expect(books(again.lines, 'none')).toBe(true);
    expect(await lookOf(adminId, again.id)).not.toContainEqual(
      expect.objectContaining({ code: 'vat_credit_note_booking' }),
    );
  });

  it('holds a credit note whose reverse-charge VAT due differs from its invoice’s, on either kind of day', async () => {
    const adminId = await korBusiness('CreditVatDue', {
      vatFiling: 'returns',
      vatSchemes: [
        { startsOn: '2026-01-01', endsOn: '2026-06-30', scheme: 'kor' },
        { startsOn: '2026-07-01', endsOn: null, scheme: 'standard' },
      ],
    });
    const supplier = await seedParty(adminId, 'Example Cloud GmbH', {
      accountCode: '4100',
      country: 'DE',
      vatId: 'DE123456789',
      vatCode: 'eu_services',
    });
    const document = (
      over: Partial<Parameters<typeof seedDossier>[0]> & { issueDate: string; invoiceNumber: string },
    ) =>
      seedDossier({
        adminId,
        counterpartyId: supplier,
        supplierName: 'Example Cloud GmbH',
        supplierVatId: 'DE123456789',
        net: 5_000,
        vat: 0,
        vatRate: '21',
        vatCode: 'eu_services',
        ...over,
      });
    const creditOn = (issueDate: string, invoiceNumber: string) =>
      document({
        kind: 'purchase_credit_note',
        issueDate,
        invoiceNumber,
        creditedInvoiceNumber: 'cd-1',
        relatedDossierId: invoice,
      });
    const due = (lines: readonly ProposalLine[]) => lines.some((l) => l.accountCode === '1530');
    const vatDue = { code: 'vat_credit_note_booking', why: 'vat_due' };

    // A KOR day's service from abroad: €21 VAT due, no input VAT.
    const invoice = await document({ issueDate: '2026-05-01', invoiceNumber: 'cd-1', net: 10_000 });
    const invoiceDraft = await draftForDossier(invoice);
    expect(due(invoiceDraft.lines)).toBe(true);
    const posted = await apiCall('finance.proposalsApprove', {
      params: { proposalId: invoiceDraft.id },
      body: { expectedVersion: invoiceDraft.version, idempotencyKey: key() },
    });

    // Its credit notes take the VAT due back, on a KOR day and on a standard day; the owner gives two of them new words
    // and puts the third's VAT in the cost.
    const korCredit = await creditOn('2026-06-10', 'cd-1-c');
    const standardCredit = await creditOn('2026-07-15', 'cd-1-d');
    const grossCredit = await creditOn('2026-07-16', 'cd-1-e');
    for (const credit of [korCredit, standardCredit]) {
      const draft = await draftForDossier(credit);
      expect(due(draft.lines)).toBe(true);
      expect((await editDescription(draft, 'Teruggave dienst')).status).toBe('ok');
    }
    const grossDraft = await draftForDossier(grossCredit);
    const cost = grossDraft.lines.find((l) => l.accountCode === '4100' && l.vatCode === 'eu_services');
    const payable = grossDraft.lines.find((l) => l.accountCode === '1600');
    if (!cost || !payable) throw new Error('unexpected credit note draft');
    const owned = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: grossDraft.id,
      expectedVersion: grossDraft.version,
      lines: [{ ...cost, vatCode: 'none', vatRate: null, vatBase: null }, payable],
    });
    expect(owned.status).toBe('ok');
    const gross = await pendingDraftOf(grossCredit);
    if (!gross) throw new Error('credit note draft gone');
    expect(await lookOf(adminId, gross.id)).toContainEqual(vatDue);
    expect(await bookAllRefusal(gross)).toMatchObject({
      code: 'needs_look',
      reasons: expect.arrayContaining([vatDue]),
    });

    // Reverse charge didn't apply after all: the invoice is booked again without VAT.
    const entry = posted.entry as {
      id: string;
      lines: { id: string; accountCode: string; vatCode: string }[];
    };
    const base = entry.lines.find((l) => l.accountCode === '4100' && l.vatCode === 'eu_services');
    if (!base) throw new Error('no cost line');
    await apiCall('finance.entriesSetVat', {
      params: { entryId: entry.id },
      body: { lineId: base.id, vatCode: 'none', idempotencyKey: key() },
    });
    for (const credit of [korCredit, standardCredit]) {
      const kept = await pendingDraftOf(credit);
      if (!kept) throw new Error('credit note draft gone');
      expect(due(kept.lines)).toBe(true);
      expect(await lookOf(adminId, kept.id)).toContainEqual(vatDue);
      expect(await bookAllRefusal(kept)).toMatchObject({
        code: 'needs_look',
        reasons: expect.arrayContaining([vatDue]),
      });
      // *Approve and book* refuses it as well, also an older app's.
      expect(await approveRefusal(kept)).toMatchObject({ code: 'needs_look', reasons: [vatDue] });
      expect(await approveRefusal(kept, FINANCE_VAT_SCHEME_MINOR - 1)).toMatchObject({
        code: 'draft_outdated',
      });
    }
    expect(await lookOf(adminId, gross.id)).not.toContainEqual(vatDue);
  });

  it('holds a credit note whose reverse charge differs from its invoice’s when both deduct input VAT', async () => {
    const adminId = await korBusiness('CreditRcInput', { vatFiling: 'returns', vatSchemes: standardOnly });
    const subcontractor = await seedParty(adminId, 'Voorbeeld Bouw B.V.', {
      accountCode: '4100',
      vatCode: 'nl_reverse_charge',
    });
    const supplier = await party(adminId, 'Voorbeeld Steigers B.V.');
    const due = (lines: readonly ProposalLine[]) => lines.some((l) => l.accountCode === '1530');
    const vatDue = { code: 'vat_credit_note_booking', why: 'vat_due' };
    const document = (
      over: Partial<Parameters<typeof seedDossier>[0]> & {
        counterpartyId: string;
        invoiceNumber: string;
        vatCode: ProposalLine['vatCode'];
      },
    ) => seedDossier({ adminId, issueDate: '2026-05-01', net: 10_000, vat: 0, vatRate: '21', ...over });
    const creditOn = (invoice: string, over: Parameters<typeof document>[0]) =>
      document({
        kind: 'purchase_credit_note',
        issueDate: '2026-06-01',
        relatedDossierId: invoice,
        creditedInvoiceNumber: over.invoiceNumber.replace(/-c$/, ''),
        net: 5_000,
        ...over,
      });

    // A Dutch subcontractor's €100 under domestic reverse charge on a standard day: €21 due and €21 input VAT. Its
    // credit note comes as a UBL with the supplier's own 21%, whose code wins over the one the supplier taught.
    const rcInvoice = await document({
      counterpartyId: subcontractor,
      invoiceNumber: 'rci-1',
      vatCode: 'nl_reverse_charge',
    });
    const rcInvoiceDraft = await draftForDossier(rcInvoice);
    expect(due(rcInvoiceDraft.lines) && splits(rcInvoiceDraft.lines)).toBe(true);
    expect((await approve(rcInvoiceDraft)).status).toBe('ok');
    const regularCredit = await creditOn(rcInvoice, {
      counterpartyId: subcontractor,
      invoiceNumber: 'rci-1-c',
      vat: 1_050,
      vatCode: 'nl_high',
    });
    const regularDraft = await draftForDossier(regularCredit);
    expect(splits(regularDraft.lines) && !due(regularDraft.lines)).toBe(true);

    // The other way round: an invoice with the supplier's VAT, and its credit note under reverse charge.
    const invoice = await document({
      counterpartyId: supplier,
      invoiceNumber: 'rci-2',
      vat: 2_100,
      vatCode: 'nl_high',
    });
    expect((await approve(await draftForDossier(invoice))).status).toBe('ok');
    const rcCredit = await creditOn(invoice, {
      counterpartyId: supplier,
      invoiceNumber: 'rci-2-c',
      vatCode: 'nl_reverse_charge',
    });
    const rcCreditDraft = await draftForDossier(rcCredit);
    expect(due(rcCreditDraft.lines) && splits(rcCreditDraft.lines)).toBe(true);

    for (const draft of [regularDraft, rcCreditDraft]) {
      expect(await lookOf(adminId, draft.id)).toContainEqual(vatDue);
      expect(await bookAllRefusal(draft)).toMatchObject({
        code: 'needs_look',
        reasons: expect.arrayContaining([vatDue]),
      });
      expect(await approveRefusal(draft)).toMatchObject({ code: 'needs_look', reasons: [vatDue] });
    }
  });

  it('holds an owner’s full-amount draft made before the update once a Settings save makes its day standard', async () => {
    const adminId = await korBusiness('OlderOwned');
    const supplier = await party(adminId, 'Voorbeeld Kozijnen B.V.');
    const dossier = await invoiceOf(adminId, supplier, 'oe-1', '2026-05-12');
    const draft = await draftForDossier(dossier);
    expect(books(draft.lines, 'none')).toBe(true);
    // As the release before left it: the owner's own draft at the full amount, with no record of its VAT's scheme.
    expect((await editDescription(draft, 'Kozijnen')).status).toBe('ok');
    await db().update(financeProposals).set({ vatSetUnder: null }).where(eq(financeProposals.id, draft.id));

    // KOR really ended on 30 April: 12 May has VAT returns, and the €21 the owner could deduct is in the cost.
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: {
          vatSchemes: [
            { startsOn: '2026-01-01', endsOn: '2026-04-30', scheme: 'kor' },
            { startsOn: '2026-05-01', endsOn: null, scheme: 'standard' },
          ],
        },
      },
    });
    const kept = await pendingDraftOf(dossier);
    if (!kept) throw new Error('draft gone');
    expect(kept.id).toBe(draft.id);
    expect(kept.vatSetUnder).toBeNull();
    expect(await lookOf(adminId, kept.id)).toContainEqual({ code: 'vat_gross_in_returns' });
    expect(await approveRefusal(kept)).toMatchObject({ code: 'needs_look' });
  });

  it('records with the update the KOR answer an older release drafted a business’s purchases under', async () => {
    const korId = await korBusiness('OlderRecord');
    const standardId = await korBusiness('OlderRecordStandard', {
      vatFiling: 'returns',
      vatSchemes: standardOnly,
    });
    const drafts = await Promise.all(
      [korId, standardId].map(async (adminId, i) => {
        const supplier = await party(adminId, `Voorbeeld Glas ${i} B.V.`);
        return draftForDossier(await invoiceOf(adminId, supplier, `or-${i}`, '2026-05-12'));
      }),
    );
    for (const d of drafts)
      await db().update(financeProposals).set({ vatSetUnder: null }).where(eq(financeProposals.id, d.id));

    const migration = readFileSync(
      new URL('../db/migrations/0096_finance_vat_schemes.sql', import.meta.url),
      'utf8',
    );
    for (const statement of migration.split('--> statement-breakpoint').map((x) => x.trim()))
      if (statement.startsWith('UPDATE')) await db().execute(sql.raw(statement));
    const [kor, standard] = await Promise.all(drafts.map((d) => pendingDraftOf(d.dossierId as string)));
    expect(kor?.vatSetUnder).toEqual({ scheme: 'kor', day: '2026-05-12' });
    expect(standard?.vatSetUnder).toBeNull();
  });

  it('holds a full-amount draft of a purchase that shows VAT once the VAT answer is cleared', async () => {
    const adminId = await korBusiness('ClearedGross');
    const supplier = await party(adminId, 'Voorbeeld Bureau B.V.');
    const dossier = await invoiceOf(adminId, supplier, 'cg-1', '2026-04-10');
    const draft = await draftForDossier(dossier);
    expect(books(draft.lines, 'none')).toBe(true);
    expect((await editDescription(draft, 'Bureau')).status).toBe('ok');
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: { expectedVersion: await versionOf(adminId), changes: { vatFiling: null } },
    });
    const kept = await pendingDraftOf(dossier);
    if (!kept) throw new Error('draft gone');
    expect(books(kept.lines, 'none')).toBe(true);
    expect(await lookOf(adminId, kept.id)).toContainEqual(
      expect.objectContaining({ code: 'vat_unconfirmed' }),
    );
  });

  it('keeps a rebuilt KOR start where it was when the purchase before it is reversed', async () => {
    const adminId = await korBusiness('ReversalKeepsStart', {
      vatFiling: 'returns',
      vatSchemes: standardOnly,
    });
    const supplier = await party(adminId, 'Voorbeeld Gereedschap B.V.');
    const draft = await draftForDossier(await invoiceOf(adminId, supplier, 'rks-1', '2026-09-10'));
    const posted = await approve(draft);
    if (posted.status !== 'ok') throw new Error('purchase not booked');
    // What an older release left: a purchase booked in September, then a first KOR answer in October, no periods.
    const [entry] = await db()
      .select({ at: financeEntries.at })
      .from(financeEntries)
      .where(eq(financeEntries.id, posted.result.entryId));
    if (!entry) throw new Error('no entry');
    const answeredAt = new Date(entry.at.getTime() + 1);
    await db().delete(financeVatSchemes).where(eq(financeVatSchemes.adminId, adminId));
    await db().delete(financeAdminChanges).where(eq(financeAdminChanges.adminId, adminId));
    await db()
      .update(financeAdministrations)
      .set({ vatFiling: 'kor' })
      .where(eq(financeAdministrations.id, adminId));
    await db()
      .insert(financeAdminChanges)
      .values({
        id: newId('financeAdminChange'),
        burrowId: TEST_BURROW_ID,
        adminId,
        version: await versionOf(adminId),
        effectiveFrom: '2026-10-01',
        changed: { vatFiling: { from: null, to: 'kor' } },
        at: answeredAt,
      });
    const rebuilt = [
      { startsOn: '2026-01-01', endsOn: '2026-09-30', scheme: 'standard' },
      { startsOn: '2026-10-01', endsOn: null, scheme: 'kor' },
    ];
    const read = () => apiCall('finance.administrationsGet', { params: { administrationId: adminId } });
    expect((await read()).administration.vatSchemes).toEqual(rebuilt);

    // The reversal comes after the answer, as it would in time.
    while (Date.now() <= answeredAt.getTime()) await Promise.resolve();
    const reversed = await t.commit(IDS.mara, financeReverseEntry, {
      entryId: posted.result.entryId,
      entryDate: '2026-09-11',
      reason: 'Wrong supplier',
      idempotencyKey: key(),
    });
    expect(reversed.status).toBe('ok');
    expect((await read()).administration.vatSchemes).toEqual(rebuilt);
  });

  it('makes an older release’s split drafts on KOR days again once, after the update', async () => {
    const adminId = await korBusiness('OlderKor', { vatFiling: 'returns', vatSchemes: standardOnly });
    const supplier = await party(adminId, 'Voorbeeld Papier B.V.');
    const dossier = await invoiceOf(adminId, supplier, 'ok-1', '2026-04-10');
    expect(splits((await draftForDossier(dossier)).lines)).toBe(true);
    await asOlderRelease(adminId);

    await redraftForVatSchemesOnce(t.services);
    await t.services.background.settle();
    const again = await pendingDraftOf(dossier);
    if (!again) throw new Error('draft gone');
    expect(splits(again.lines)).toBe(false);
    expect(books(again.lines, 'none')).toBe(true);
    const stored = await db().select().from(financeVatSchemes).where(eq(financeVatSchemes.adminId, adminId));
    expect(stored.map((r) => r.scheme)).toEqual(['kor']);

    // Done once: the business is marked, so another start makes nothing again.
    const second = await t.commit(IDS.mara, financeRedraftForVatSchemes, { administrationId: adminId });
    expect(second.status === 'ok' && second.result.made).toBe(0);
    expect((await pendingDraftOf(dossier))?.id).toBe(again.id);
  });

  it('catches up a business whose Finance was off at the update once Finance is switched on', async () => {
    const adminId = await korBusiness('OlderOff', { vatFiling: 'returns', vatSchemes: standardOnly });
    const supplier = await party(adminId, 'Voorbeeld Inkt B.V.');
    const dossier = await invoiceOf(adminId, supplier, 'oo-1', '2026-04-10');
    const split = await draftForDossier(dossier);
    expect(splits(split.lines)).toBe(true);
    await asOlderRelease(adminId);

    await t.commit(IDS.mara, financeSetEnabled, { enabled: false });
    try {
      await redraftForVatSchemesOnce(t.services);
      await t.services.background.settle();
    } finally {
      await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
    }
    // The start passed it over; switching Finance on catches it up.
    await t.services.background.settle();
    const again = await pendingDraftOf(dossier);
    if (!again) throw new Error('draft gone');
    expect(again.id).not.toBe(split.id);
    expect(books(again.lines, 'none')).toBe(true);
  });

  it('catches up an older release’s draft after a Settings save that keeps its day under KOR', async () => {
    const adminId = await korBusiness('OlderSaved', { vatFiling: 'returns', vatSchemes: standardOnly });
    const supplier = await party(adminId, 'Voorbeeld Nietjes B.V.');
    const dossier = await invoiceOf(adminId, supplier, 'os-1', '2026-04-10');
    expect(splits((await draftForDossier(dossier)).lines)).toBe(true);
    await asOlderRelease(adminId);
    // Before the catch-up ran, the owner says KOR ended on 30 June: the draft's day stays a KOR day.
    const periods: VatSchemePeriod[] = [
      { startsOn: '2026-01-01', endsOn: '2026-06-30', scheme: 'kor' },
      { startsOn: '2026-07-01', endsOn: null, scheme: 'standard' },
    ];
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: { expectedVersion: await versionOf(adminId), changes: { vatSchemes: periods } },
    });
    expect(splits((await pendingDraftOf(dossier))?.lines ?? [])).toBe(true);

    await redraftForVatSchemesOnce(t.services);
    await t.services.background.settle();
    const again = await pendingDraftOf(dossier);
    if (!again) throw new Error('draft gone');
    expect(books(again.lines, 'none')).toBe(true);
    const read = await apiCall('finance.administrationsGet', { params: { administrationId: adminId } });
    expect(read.administration.vatSchemes).toEqual(periods);
  });

  it('makes an older release’s split credit note again by how its invoice is booked, after the update', async () => {
    const adminId = await korBusiness('OlderCredit');
    const supplier = await party(adminId, 'Voorbeeld Mappen B.V.');
    const invoice = await invoiceOf(adminId, supplier, 'oc-1', '2026-04-10');
    const credit = await creditOf(adminId, supplier, invoice, 'oc-1-c', '2026-05-15');
    const invoiceDraft = await draftForDossier(invoice);
    expect(books(invoiceDraft.lines, 'none')).toBe(true);
    // While its invoice isn't booked, a credit note splits its VAT, as the older release always did.
    const splitCredit = await draftForDossier(credit);
    expect(splits(splitCredit.lines)).toBe(true);
    expect((await approve(invoiceDraft)).status).toBe('ok');
    const followed = await pendingDraftOf(credit);
    if (!followed) throw new Error('credit note draft gone');
    // What the older release left: the split credit note beside its invoice booked at the full amount.
    await db()
      .update(financeProposals)
      .set({ lines: splitCredit.lines })
      .where(eq(financeProposals.id, followed.id));
    await asOlderRelease(adminId);

    await redraftForVatSchemesOnce(t.services);
    await t.services.background.settle();
    const again = await pendingDraftOf(credit);
    if (!again) throw new Error('credit note draft gone');
    expect(again.id).not.toBe(followed.id);
    expect(splits(again.lines)).toBe(false);
    expect(books(again.lines, 'none')).toBe(true);
  });

  it('never replaces a draft that was edited or booked after it was read', async () => {
    const adminId = await korBusiness('Guarded');
    const supplier = await party(adminId, 'Voorbeeld Kabel B.V.');
    const editedDossier = await invoiceOf(adminId, supplier, 'g-1', '2026-04-10');
    const bookedDossier = await invoiceOf(adminId, supplier, 'g-2', '2026-04-11');
    const read1 = await draftForDossier(editedDossier);
    const read2 = await draftForDossier(bookedDossier);
    expect((await editDescription(read1, 'Kabels')).status).toBe('ok');
    expect((await approve(read2)).status).toBe('ok');
    const rowsOf = async (dossierId: string) =>
      (await db().select().from(financeProposals).where(eq(financeProposals.dossierId, dossierId))).length;
    const before = [await rowsOf(editedDossier), await rowsOf(bookedDossier)];
    for (const read of [read1, read2]) {
      const stored = await db().transaction((tx) =>
        replaceUntouchedDraft(
          tx,
          { id: read.id, version: read.version },
          {
            burrowId: TEST_BURROW_ID,
            adminId,
            kind: 'purchase',
            entryDate: read.entryDate,
            description: read.description,
            lines: read.lines,
            madeBy: 'rule',
            dossierId: read.dossierId,
          },
          new Date(),
        ),
      );
      expect(stored).toBeNull();
    }
    expect([await rowsOf(editedDossier), await rowsOf(bookedDossier)]).toEqual(before);
  });

  it('reads a business set up ahead by its first day', async () => {
    const today = await serverToday();
    const firstDay = `${Number(today.slice(0, 4)) + 1}-01-01`;
    const ahead = await korBusiness('AheadOverview', {
      startDate: firstDay,
      vatSchemes: [{ startsOn: firstDay, endsOn: null, scheme: 'kor' }],
    });
    const overview = await apiCall('finance.overview', { query: { administrationId: ahead } });
    const vat = overview.businesses[0].vat;
    expect(vat).toMatchObject({ period: `${firstDay.slice(0, 4)}-Q1`, scheme: 'kor' });
    expect(vat.due ?? null).toBeNull();
    const report = await apiCall('finance.reportsVat', {
      query: {
        administrationId: ahead,
        period: vatPeriodOf(today as Parameters<typeof vatPeriodOf>[0], 'quarter'),
      },
    });
    expect(report.vatScheme ?? null).toBeNull();
  });

  it('tells the input VAT a KOR quarter deducts after its dates were corrected', async () => {
    const today = await serverToday();
    const adminId = await korBusiness('DeductsInKor', { vatFiling: 'returns', vatSchemes: standardOnly });
    const supplier = await party(adminId, 'Voorbeeld Printers B.V.');
    const draft = await draftForDossier(await invoiceOf(adminId, supplier, 'dk-1', today));
    expect(splits(draft.lines)).toBe(true);
    expect((await approve(draft)).status).toBe('ok');
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: { vatFiling: 'kor', vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'kor' }] },
      },
    });
    const overview = await apiCall('finance.overview', { query: { administrationId: adminId } });
    expect(overview.businesses[0].vat).toMatchObject({ scheme: 'kor', inputVat: 2_100 });
    const older = await apiCall(
      'finance.overview',
      { query: { administrationId: adminId } },
      FINANCE_VAT_SCHEME_MINOR - 1,
    );
    expect(older.businesses[0].vat?.inputVat).toBeUndefined();

    // The accountant's file and the assistant say those bookings too, instead of “no input VAT”.
    const period = vatPeriodOf(today as Parameters<typeof vatPeriodOf>[0], 'quarter');
    const [row] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, adminId));
    if (!row) throw new Error('business gone');
    const { csv } = await financeCsv(db(), row, { report: 'vat', period }, today);
    const report = await callTool(t.services, await kit.ownerTurn(), 'finance_report', {
      administrationId: adminId,
      report: 'vat',
      period,
    });
    const note = (report.structuredContent as { note?: string }).note ?? '';
    for (const said of [csv, note]) {
      expect(said).toContain('deduct VAT');
      expect(said).not.toContain('booked gross');
    }
  });
});
