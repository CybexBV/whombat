/**
 * A draft's origin, edited mark and linesBy (docs/architecture/finance.md): every bank-line draft records why Finance
 * built it (`match`, `bank_fee`, `fallback`, `manual`), while other drafts have none; `updateProposal` sets `edited`
 * when lines, date, counterparty or invoice number change and `linesBy` only when lines change; the VAT correction's
 * copy keeps the original's origin only when posted unedited at version 1; and sessions below minor 36 omit `origin`
 * and `edited`. Needs Postgres: drafts, postings, VAT corrections and sessions are rows written through the pipeline.
 */
import { randomBytes } from 'node:crypto';
import { newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import { FINANCE_GUARDS_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  financeProposals,
} from '../../db/schema/index';
import { TEST_WAYS, type TestSessionClient } from '../../managed/testing';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useManagedRuntime } from '../../test/managed';
import { financeCreateProposal, financeUpdateProposal } from '../commands/booking';
import { matchStoredBankLines } from './bank-lines';
import { draftReadyDossiers } from './dossiers';
import { isHandWork, isManualHandWork, isUnedited } from './drafts';

const m = useManagedRuntime({ seed: true });
const B = { burrow: 'burrow-hq' };
type Ok = { t: 'result'; output: Record<string, unknown> };

let owner: TestSessionClient;
let older: TestSessionClient;
let adminId = '';
let bankAccountId = '';
let acme = '';
let otherParty = '';

const db = () => m.t.services.db;
const now = () => new Date();

async function ok(c: TestSessionClient, op: string, input: Record<string, unknown>) {
  const res = (await c.request(op, input)) as unknown as Ok;
  expect(res, JSON.stringify(res)).toMatchObject({ t: 'result' });
  return res.output;
}

function line(
  accountCode: string,
  debit: number,
  credit: number,
  extra: Partial<ProposalLine> = {},
): ProposalLine {
  return {
    accountCode,
    debit,
    credit,
    description: 'Test',
    vatCode: null,
    vatRate: null,
    vatBase: null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId: null,
    itemRef: null,
    documentId: null,
    bankLineId: null,
    ...extra,
  };
}

async function seedBankLine(input: {
  amount: number;
  bookingDate: string;
  description: string;
}): Promise<string> {
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/xml',
      originalName: 'afschrift.xml',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      createdAt: now(),
      updatedAt: now(),
    });
  const statementId = newId('financeStatement');
  await db().insert(financeBankStatements).values({
    id: statementId,
    burrowId: TEST_BURROW_ID,
    adminId,
    bankAccountId,
    documentId,
    statementRef: statementId,
    fromDate: input.bookingDate,
    toDate: input.bookingDate,
    openingBalance: 0,
    closingBalance: input.amount,
    currency: 'EUR',
    createdAt: now(),
  });
  const id = newId('financeBankLine');
  await db()
    .insert(financeBankLines)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      statementId,
      bankAccountId,
      adminId,
      bookingDate: input.bookingDate,
      amount: input.amount,
      currency: 'EUR',
      counterpartyName: null,
      counterpartyIban: null,
      description: input.description,
      lineHash: randomBytes(16).toString('hex'),
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

const proposalRow = async (id: string) => {
  const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, id));
  if (!row) throw new Error(`proposal ${id} missing`);
  return row;
};

beforeAll(async () => {
  m.runtime.trust.ways = () => TEST_WAYS;
  const identity = await m.enroll(IDS.mara);
  owner = await m.client(identity, { minor: FINANCE_GUARDS_MINOR });
  older = await m.client(identity, { minor: FINANCE_GUARDS_MINOR - 1 });

  await ok(owner, 'finance.setEnabled', { params: B, body: { enabled: true } });
  const created = await ok(owner, 'finance.administrationsCreate', {
    params: B,
    body: {
      name: 'Holding',
      legalName: 'Voorbeeld Holding B.V.',
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: '12345678',
      vatId: 'NL000099998B57',
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2027-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    },
  });
  adminId = (created.administration as { id: string }).id;
  const bank = await ok(owner, 'finance.bankAccountsUpsert', {
    params: { ...B, administrationId: adminId },
    body: { iban: 'NL91ABNA0417164300', name: 'Main', accountCode: '1100' },
  });
  bankAccountId = (bank.bankAccount as { id: string }).id;
  acme = newId('financeCounterparty');
  otherParty = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values([
      {
        id: acme,
        burrowId: TEST_BURROW_ID,
        name: 'Acme Supplies B.V.',
        nameNorm: 'acme supplies',
        country: 'NL',
        defaultAccountCode: { [adminId]: '4220' },
        createdAt: now(),
        updatedAt: now(),
      },
      {
        id: otherParty,
        burrowId: TEST_BURROW_ID,
        name: 'Beta Services B.V.',
        nameNorm: 'beta services',
        country: 'NL',
        createdAt: now(),
        updatedAt: now(),
      },
    ]);
});

describe('draft origins at every storeDraftProposal call site', () => {
  it('sets match, bank_fee, fallback, manual on bank-line drafts and null on dossier/memorial drafts', async () => {
    // 1. Dossier draft -> origin null, linesBy 'rule'
    const dossierId = newId('financeDossier');
    await db()
      .insert(financeDossiers)
      .values({
        id: dossierId,
        burrowId: TEST_BURROW_ID,
        adminId,
        kind: 'purchase_invoice',
        status: 'ready',
        counterpartyId: acme,
        fields: {
          ...emptyInvoiceFields(),
          documentType: 'invoice',
          currency: 'EUR',
          invoiceNumber: 'INV-100',
          issueDate: '2027-03-01',
          supplier: { ...emptyInvoiceFields().supplier, name: 'Acme Supplies B.V.' },
          totalNet: 1000,
          totalVat: 210,
          totalGross: 1210,
          vat: [{ vatCode: null, rate: '21', base: 1000, vat: 210 }],
        },
        createdAt: now(),
        updatedAt: now(),
      });
    await draftReadyDossiers(m.t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
    const [dossierDraft] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.dossierId, dossierId));
    if (!dossierDraft) throw new Error('no dossier draft');
    expect(dossierDraft).toMatchObject({ origin: null, edited: false, linesBy: 'rule', madeBy: 'rule' });
    // Approve invoice so it opens an item for matching.
    await ok(owner, 'finance.proposalsApprove', {
      params: { ...B, proposalId: dossierDraft.id },
      body: { expectedVersion: dossierDraft.version, idempotencyKey: `approve-${dossierDraft.id}` },
    });

    // 2. Match draft -> origin { kind: 'match' }, linesBy 'rule'
    const matchLineId = await seedBankLine({
      amount: -1210,
      bookingDate: '2027-03-05',
      description: 'Factuur INV-100',
    });
    await matchStoredBankLines(m.t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [matchLineId] });
    const [matchDraft] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.bankLineId, matchLineId));
    if (!matchDraft) throw new Error('no match draft');
    expect(matchDraft).toMatchObject({
      origin: { kind: 'match' },
      edited: false,
      linesBy: 'rule',
      madeBy: 'rule',
    });

    // 3. Bank fee draft -> origin { kind: 'bank_fee' }, linesBy 'rule'
    const feeLineId = await seedBankLine({
      amount: -1500,
      bookingDate: '2027-03-06',
      description: 'Bankkosten maart',
    });
    await matchStoredBankLines(m.t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [feeLineId] });
    const [feeDraft] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.bankLineId, feeLineId));
    if (!feeDraft) throw new Error('no fee draft');
    expect(feeDraft).toMatchObject({
      origin: { kind: 'bank_fee' },
      edited: false,
      linesBy: 'rule',
      madeBy: 'rule',
    });

    // 4. Fallback draft (*Make a booking* on unmatched line) -> origin { kind: 'fallback' }, linesBy 'rule', madeBy 'person'
    const fallbackLineId = await seedBankLine({
      amount: -2500,
      bookingDate: '2027-03-07',
      description: 'Onbekende betaling',
    });
    const fbOut = await ok(owner, 'finance.bankAct', {
      params: { ...B, bankLineId: fallbackLineId },
      body: { action: 'propose' },
    });
    const fbRow = await proposalRow((fbOut.proposal as { id: string }).id);
    expect(fbRow).toMatchObject({
      origin: { kind: 'fallback' },
      edited: false,
      linesBy: 'rule',
      madeBy: 'person',
    });
    expect(isHandWork(fbRow)).toBe(false);
    expect(isUnedited(fbRow)).toBe(true);

    // 5. Manual draft on a bank line -> origin { kind: 'manual' }, linesBy 'person'
    const manualLineId = await seedBankLine({
      amount: -3000,
      bookingDate: '2027-03-08',
      description: 'Handmatige boeking',
    });
    const manualOut = await ok(owner, 'finance.proposalsCreate', {
      params: B,
      body: {
        administrationId: adminId,
        kind: 'bank',
        entryDate: '2027-03-08',
        description: 'Manual',
        bankLineId: manualLineId,
        lines: [line('1100', 0, 3000), line('4220', 3000, 0)],
      },
    });
    const manualRow = await proposalRow((manualOut.proposal as { id: string }).id);
    expect(manualRow).toMatchObject({
      origin: { kind: 'manual' },
      edited: false,
      linesBy: 'person',
      madeBy: 'person',
    });
    expect(isHandWork(manualRow)).toBe(true);
    expect(isManualHandWork(manualRow)).toBe(true);

    // 6. Memorial draft without a bank line -> origin null
    const memOut = await ok(owner, 'finance.proposalsCreate', {
      params: B,
      body: {
        administrationId: adminId,
        kind: 'memorial',
        entryDate: '2027-03-08',
        description: 'Memorial',
        lines: [line('4220', 500, 0), line('1100', 0, 500)],
      },
    });
    const memRow = await proposalRow((memOut.proposal as { id: string }).id);
    expect(memRow).toMatchObject({ origin: null, edited: false, linesBy: 'person', madeBy: 'person' });
    expect(isHandWork(memRow)).toBe(false);
  });
});

describe('updateProposal edited and linesBy per field and authorship scenarios', () => {
  async function freshFallback(): Promise<{ id: string; bankLineId: string; version: number }> {
    const bankLineId = await seedBankLine({
      amount: -4000,
      bookingDate: '2027-03-10',
      description: 'Unsure payment',
    });
    const out = await ok(owner, 'finance.bankAct', {
      params: { ...B, bankLineId },
      body: { action: 'propose' },
    });
    const p = out.proposal as { id: string; version: number };
    return { id: p.id, bankLineId, version: p.version };
  }

  it('leaves edited and linesBy alone on description-only change (still bumps version, no longer unedited)', async () => {
    const d = await freshFallback();
    await ok(owner, 'finance.proposalsUpdate', {
      params: { ...B, proposalId: d.id },
      body: { expectedVersion: d.version, description: 'Clarifying note' },
    });
    const row = await proposalRow(d.id);
    expect(row).toMatchObject({ edited: false, linesBy: 'rule', madeBy: 'person', version: 2 });
    expect(isUnedited(row)).toBe(false);
    expect(isHandWork(row)).toBe(false);
  });

  it('sets edited without changing linesBy for booking date, counterparty and invoice number individually', async () => {
    const dDate = await freshFallback();
    await ok(owner, 'finance.proposalsUpdate', {
      params: { ...B, proposalId: dDate.id },
      body: { expectedVersion: dDate.version, entryDate: '2027-03-11' },
    });
    const rDate = await proposalRow(dDate.id);
    expect(rDate).toMatchObject({ edited: true, linesBy: 'rule', madeBy: 'person' });
    expect(isHandWork(rDate)).toBe(false);

    const dParty = await freshFallback();
    await ok(owner, 'finance.proposalsUpdate', {
      params: { ...B, proposalId: dParty.id },
      body: { expectedVersion: dParty.version, counterpartyId: otherParty },
    });
    expect(await proposalRow(dParty.id)).toMatchObject({ edited: true, linesBy: 'rule', madeBy: 'person' });

    const dInv = await freshFallback();
    await ok(owner, 'finance.proposalsUpdate', {
      params: { ...B, proposalId: dInv.id },
      body: { expectedVersion: dInv.version, invoiceNumber: 'INV-999' },
    });
    expect(await proposalRow(dInv.id)).toMatchObject({ edited: true, linesBy: 'rule', madeBy: 'person' });
  });

  it('sets both edited and linesBy when lines change (and compares after withBankLine/keepPlaceholders)', async () => {
    const d = await freshFallback();
    const before = await proposalRow(d.id);
    // Assistant re-sending the suspense lines without placeholder keeps placeholder via keepPlaceholders -> lines unchanged!
    const noPlaceholder = before.lines.map(({ placeholder: _, ...rest }) => rest);
    const asstNoop = await m.t.services.pipeline.commit(
      financeUpdateProposal,
      { proposalId: d.id, expectedVersion: before.version, lines: noPlaceholder },
      { burrowId: TEST_BURROW_ID, actorId: IDS.dusty, onBehalfOf: { principalId: IDS.mara } },
    );
    expect(asstNoop.status).toBe('ok');
    const afterNoop = await proposalRow(d.id);
    expect(afterNoop).toMatchObject({ edited: false, linesBy: 'rule', madeBy: 'assistant', version: 2 });

    // Owner changes the suspense line to an expense account -> lines changed, edited = true, linesBy = 'person'.
    await ok(owner, 'finance.proposalsUpdate', {
      params: { ...B, proposalId: d.id },
      body: {
        expectedVersion: afterNoop.version,
        lines: [line('1100', 0, 4000), line('4220', 4000, 0)],
      },
    });
    const afterOwner = await proposalRow(d.id);
    expect(afterOwner).toMatchObject({ edited: true, linesBy: 'person', madeBy: 'person', version: 3 });
    expect(isHandWork(afterOwner)).toBe(true);
    expect(isManualHandWork(afterOwner)).toBe(false);
  });

  it('handles owner moving date of assistant draft, owner note after assistant edit, and rollback assistant save', async () => {
    // 1. Assistant creates manual draft on bank line; owner moves only its date -> stays assistant's.
    const bl1 = await seedBankLine({ amount: -1800, bookingDate: '2027-03-12', description: 'Asst manual' });
    const created = await m.t.services.pipeline.commit(
      financeCreateProposal,
      {
        administrationId: adminId,
        kind: 'bank',
        entryDate: '2027-03-12',
        description: 'Asst draft',
        counterpartyId: null,
        invoiceNumber: null,
        dossierId: null,
        bankLineId: bl1,
        lines: [line('1100', 0, 1800), line('4220', 1800, 0)],
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.dusty, onBehalfOf: { principalId: IDS.mara } },
    );
    expect(created.status).toBe('ok');
    const p1 = created.status === 'ok' ? created.result : null;
    if (!p1) throw new Error('expected created');
    expect(p1).toMatchObject({ origin: { kind: 'manual' }, linesBy: 'assistant', madeBy: 'assistant' });
    expect(isHandWork(p1)).toBe(false);

    await ok(owner, 'finance.proposalsUpdate', {
      params: { ...B, proposalId: p1.id },
      body: { expectedVersion: p1.version, entryDate: '2027-03-13' },
    });
    const moved = await proposalRow(p1.id);
    expect(moved).toMatchObject({ edited: true, linesBy: 'assistant', madeBy: 'person' });
    expect(isHandWork(moved)).toBe(false);

    // 2. Owner saves a note after assistant edited lines -> still not hand work.
    await ok(owner, 'finance.proposalsUpdate', {
      params: { ...B, proposalId: p1.id },
      body: { expectedVersion: moved.version, description: 'Owner note' },
    });
    const noted = await proposalRow(p1.id);
    expect(noted).toMatchObject({ linesBy: 'assistant', madeBy: 'person' });
    expect(isHandWork(noted)).toBe(false);

    // 3. Owner manual draft, then assistant change saved by an older runtime after rollback (madeBy changed, linesBy untouched).
    const bl2 = await seedBankLine({
      amount: -1900,
      bookingDate: '2027-03-12',
      description: 'Rollback test',
    });
    const ownManual = await ok(owner, 'finance.proposalsCreate', {
      params: B,
      body: {
        administrationId: adminId,
        kind: 'bank',
        entryDate: '2027-03-12',
        description: 'Owner manual',
        bankLineId: bl2,
        lines: [line('1100', 0, 1900), line('4220', 1900, 0)],
      },
    });
    const p2Id = (ownManual.proposal as { id: string }).id;
    expect(isHandWork(await proposalRow(p2Id))).toBe(true);
    // Simulate older runtime saving assistant edit: updates madeBy & version, leaves linesBy as 'person'.
    await db()
      .update(financeProposals)
      .set({ madeBy: 'assistant', version: 2 })
      .where(eq(financeProposals.id, p2Id));
    expect(isHandWork(await proposalRow(p2Id))).toBe(false);
    expect(isUnedited(await proposalRow(p2Id))).toBe(false);
  });
});

describe('VAT correction copy keeps origin only when original posted unedited at version 1', () => {
  async function postBankFee(
    description: string,
    beforeApprove?: (id: string, version: number) => Promise<number>,
  ) {
    const bankLineId = await seedBankLine({ amount: -1000, bookingDate: '2027-03-15', description });
    await matchStoredBankLines(m.t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [bankLineId] });
    const [draft] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.bankLineId, bankLineId));
    if (!draft) throw new Error('no fee draft');
    const version = beforeApprove ? await beforeApprove(draft.id, draft.version) : draft.version;
    const posted = await ok(owner, 'finance.proposalsApprove', {
      params: { ...B, proposalId: draft.id },
      body: { expectedVersion: version, idempotencyKey: `approve-${draft.id}` },
    });
    const entry = posted.entry as { id: string; lines: { id: string; accountCode: string }[] };
    const costLine = entry.lines.find((l) => l.accountCode === '4900');
    if (!costLine) throw new Error('no 4900 line');
    const corrected = await ok(owner, 'finance.entriesSetVat', {
      params: { ...B, entryId: entry.id },
      body: { lineId: costLine.id, vatCode: 'none', idempotencyKey: `setvat-${entry.id}` },
    });
    const copyId = (corrected.correction as { proposalId: string }).proposalId;
    return proposalRow(copyId);
  }

  it('keeps origin when original was posted unedited at version 1', async () => {
    const copy = await postBankFee('Bankkosten origineel');
    expect(copy.origin).toEqual({ kind: 'bank_fee' });
    expect(copy.edited).toBe(false);
  });

  it('drops origin when original was edited before posting', async () => {
    const copy = await postBankFee('Bankkosten bewerkt', async (id, version) => {
      const res = await ok(owner, 'finance.proposalsUpdate', {
        params: { ...B, proposalId: id },
        body: { expectedVersion: version, entryDate: '2027-03-16' },
      });
      return (res.proposal as { version: number }).version;
    });
    expect(copy.origin).toBeNull();
  });

  it('drops origin when original had its version bumped before posting (description change alone)', async () => {
    const copy = await postBankFee('Bankkosten notitie', async (id, version) => {
      const res = await ok(owner, 'finance.proposalsUpdate', {
        params: { ...B, proposalId: id },
        body: { expectedVersion: version, description: 'Changed note' },
      });
      return (res.proposal as { version: number }).version;
    });
    expect(copy.origin).toBeNull();
  });
});

describe('protocol minor 36 gating on proposalsGet and proposalsList', () => {
  it('sends origin and edited to a minor 36 session and leaves both out for minor 35', async () => {
    const bankLineId = await seedBankLine({
      amount: -750,
      bookingDate: '2027-03-20',
      description: 'Bankkosten minor test',
    });
    await matchStoredBankLines(m.t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [bankLineId] });
    const [draft] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.bankLineId, bankLineId));
    if (!draft) throw new Error('no draft');

    const get36 = (await ok(owner, 'finance.proposalsGet', { params: { ...B, proposalId: draft.id } }))
      .proposal as Record<string, unknown>;
    expect(get36.origin).toEqual({ kind: 'bank_fee' });
    expect(get36.edited).toBe(false);

    const get35 = (await ok(older, 'finance.proposalsGet', { params: { ...B, proposalId: draft.id } }))
      .proposal as Record<string, unknown>;
    expect('origin' in get35).toBe(false);
    expect('edited' in get35).toBe(false);

    const list36 = (await ok(owner, 'finance.proposalsList', { params: B, query: { bankLineId } }))
      .proposals as Record<string, unknown>[];
    expect(list36[0]?.origin).toEqual({ kind: 'bank_fee' });
    expect(list36[0]?.edited).toBe(false);

    const list35 = (await ok(older, 'finance.proposalsList', { params: B, query: { bankLineId } }))
      .proposals as Record<string, unknown>[];
    expect(list35).toHaveLength(1);
    expect('origin' in (list35[0] as object)).toBe(false);
    expect('edited' in (list35[0] as object)).toBe(false);
  });
});

describe('one item-drop helper and dossier payment lookup', () => {
  it('drops itemRef on non-receivables/payables lines in createProposal and updateProposal', async () => {
    const ref = itemRefFor(acme, 'INV-DROP-1');
    const created = await ok(owner, 'finance.proposalsCreate', {
      params: B,
      body: {
        administrationId: adminId,
        kind: 'memorial',
        entryDate: '2027-03-21',
        description: 'Drop on create',
        counterpartyId: acme,
        invoiceNumber: 'INV-DROP-1',
        lines: [
          line('4220', 1000, 0, { counterpartyId: acme, itemRef: ref }),
          line('1600', 0, 1000, { counterpartyId: acme, itemRef: ref }),
        ],
      },
    });
    const p = created.proposal as { id: string; version: number; lines: ProposalLine[] };
    expect(p.lines.map((l) => [l.accountCode, l.itemRef])).toEqual([
      ['4220', null],
      ['1600', ref],
    ]);

    // Move the payables line off 1600 onto 1100 while still sending the old itemRef (as an older app would).
    const updated = await ok(owner, 'finance.proposalsUpdate', {
      params: { ...B, proposalId: p.id },
      body: {
        expectedVersion: p.version,
        lines: [
          line('4220', 1000, 0, { counterpartyId: acme, itemRef: null }),
          line('1100', 0, 1000, { counterpartyId: acme, itemRef: ref }),
        ],
      },
    });
    const p2 = updated.proposal as { lines: ProposalLine[] };
    expect(p2.lines.map((l) => [l.accountCode, l.itemRef])).toEqual([
      ['4220', null],
      ['1100', null],
    ]);
  });

  it('dossierPayment reads an item only on a receivables or payables line', async () => {
    const dossierId = newId('financeDossier');
    const ref = itemRefFor(acme, 'INV-PAY-ONLY-AP');
    await db()
      .insert(financeDossiers)
      .values({
        id: dossierId,
        burrowId: TEST_BURROW_ID,
        adminId,
        kind: 'purchase_invoice',
        status: 'ready',
        counterpartyId: acme,
        fields: {
          ...emptyInvoiceFields(),
          documentType: 'invoice',
          currency: 'EUR',
          invoiceNumber: 'INV-PAY-ONLY-AP',
          issueDate: '2027-03-22',
          supplier: { ...emptyInvoiceFields().supplier, name: 'Acme Supplies B.V.' },
          totalNet: 2000,
          totalVat: 420,
          totalGross: 2420,
          vat: [{ vatCode: null, rate: '21', base: 2000, vat: 420 }],
        },
        createdAt: now(),
        updatedAt: now(),
      });

    // A bank line whose draft was stored before A1 with an itemRef left on an expense account (4220).
    const blId = await seedBankLine({
      amount: -2420,
      bookingDate: '2027-03-23',
      description: 'Payment',
    });
    const staleDraft = await ok(owner, 'finance.proposalsCreate', {
      params: B,
      body: {
        administrationId: adminId,
        kind: 'bank',
        entryDate: '2027-03-23',
        description: 'Expense',
        bankLineId: blId,
        lines: [line('1100', 0, 2420), line('4220', 2420, 0)],
      },
    });
    const staleId = (staleDraft.proposal as { id: string }).id;
    // Simulate a pre-A1 draft row carrying itemRef on 4220 (expense, not payables).
    await db()
      .update(financeProposals)
      .set({
        lines: [
          line('1100', 0, 2420, { bankLineId: blId }),
          line('4220', 2420, 0, { counterpartyId: acme, itemRef: ref }),
        ],
      })
      .where(eq(financeProposals.id, staleId));

    const ignored = await ok(owner, 'finance.dossiersGet', { params: { ...B, dossierId } });
    expect(ignored.payment).toBeNull();

    // Once that itemRef is on 1600 (payables), dossierPayment finds the payment.
    await db()
      .update(financeProposals)
      .set({
        lines: [
          line('1100', 0, 2420, { bankLineId: blId }),
          line('1600', 2420, 0, { counterpartyId: acme, itemRef: ref }),
        ],
      })
      .where(eq(financeProposals.id, staleId));

    const found = await ok(owner, 'finance.dossiersGet', { params: { ...B, dossierId } });
    expect((found.payment as { bankLine: { id: string } } | null)?.bankLine.id).toBe(blId);
  });
});
