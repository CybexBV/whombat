/**
 * Shared live-`look` snapshot, *Book all* flag (`needs_look`, press id in signed event, hard-refusal precedence,
 * timeout refusal) and real-Postgres property comparison against `checkDraftFits`.
 * Needs Postgres: tests real SQL queries, transaction write locks, signed events and journal aggregation.
 */
import { randomBytes } from 'node:crypto';
import { newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  events,
  financeAcceptedTwinPairs,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { ApiError } from '../../lib/errors';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { financeApproveProposal, financeCreateProposal } from '../commands/booking';
import { approveAndPost, checkDraftFits } from '../ledger/approve';
import { evaluateDraftLook, loadLookSnapshot, loadSingleDraftLookSnapshot } from './look';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let holding = '';
let trading = '';
let holdingBank = '';
let acme = '';

const db = () => t.services.db;
const now = () => new Date();

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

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

let lineSeq = 0;

async function seedBankLine(input: {
  amount: number;
  bookingDate: string;
  description: string;
  counterpartyIban?: string | null;
}): Promise<string> {
  lineSeq += 1;
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 16,
      mediaType: 'application/xml',
      originalName: `stmt-${lineSeq}.xml`,
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      textExtracted: false,
      createdAt: now(),
      updatedAt: now(),
    });
  const statementId = newId('financeStatement');
  await db()
    .insert(financeBankStatements)
    .values({
      id: statementId,
      burrowId: TEST_BURROW_ID,
      adminId: holding,
      bankAccountId: holdingBank,
      documentId,
      statementRef: `STMT-${lineSeq}`,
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
      bankAccountId: holdingBank,
      adminId: holding,
      bookingDate: input.bookingDate,
      amount: input.amount,
      currency: 'EUR',
      counterpartyName: 'Acme Supplies',
      counterpartyIban: input.counterpartyIban ?? 'NL02BANK0123456789',
      description: input.description,
      lineHash: randomBytes(16).toString('hex'),
      status: 'new',
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

async function postPurchaseInvoice(
  invoiceNumber: string,
  amount: number,
  options: { entryDate?: string; adminId?: string; dossierId?: string } = {},
): Promise<{ proposalId: string; entryId: string; itemRef: string }> {
  const adminId = options.adminId ?? holding;
  const entryDate = options.entryDate ?? '2026-04-05';
  const itemRef = itemRefFor(acme, invoiceNumber) as string;
  const created = await t.commit(IDS.mara, financeCreateProposal, {
    administrationId: adminId,
    ...(options.dossierId ? { dossierId: options.dossierId } : {}),
    kind: 'purchase',
    entryDate,
    description: `Invoice ${invoiceNumber}`,
    counterpartyId: acme,
    invoiceNumber,
    lines: [line('4220', amount, 0), line('1600', 0, amount, { counterpartyId: acme, itemRef })],
  });
  expect(created.status).toBe('ok');
  if (created.status !== 'ok') throw new Error('expected ok');
  const approved = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId: created.result.id,
    expectedVersion: 1,
    idempotencyKey: `post-${created.result.id}`,
  });
  expect(approved.status).toBe('ok');
  if (approved.status !== 'ok') throw new Error('expected ok');
  return { proposalId: created.result.id, entryId: approved.result.entryId, itemRef };
}

async function acceptCrossKindPair(invId: string, rcptId: string, invoiceNumber: string): Promise<void> {
  const [aId, bId] = invId < rcptId ? [invId, rcptId] : [rcptId, invId];
  const [kindA, kindB] = invId < rcptId ? ['purchase_invoice', 'receipt'] : ['receipt', 'purchase_invoice'];
  const norm = invoiceNumber.toUpperCase();
  await db().insert(financeAcceptedTwinPairs).values({
    burrowId: TEST_BURROW_ID,
    adminId: holding,
    dossierAId: aId,
    dossierBId: bId,
    kindA,
    kindB,
    counterpartyId: acme,
    invoiceNumberNormA: norm,
    invoiceNumberNormB: norm,
    currency: null,
    totalGross: null,
    issueDate: null,
    ordinaryDossierId: invId,
    createdAt: now(),
    createdBy: IDS.mara,
  });
}

async function seedDossier(kind: string, invoiceNumber: string, relatedDossierId?: string): Promise<string> {
  const id = newId('financeDossier');
  await db()
    .insert(financeDossiers)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId: holding,
      kind,
      status: 'proposed',
      version: 1,
      fields: {
        ...emptyInvoiceFields(),
        documentType: kind === 'receipt' ? 'receipt' : kind.includes('credit') ? 'credit_note' : 'invoice',
        invoiceNumber,
        issueDate: '2026-04-05',
        currency: 'EUR',
        totalGross: 10_000,
        amountDue: 10_000,
      },
      counterpartyId: acme,
      invoiceNumberNorm: invoiceNumber.toUpperCase(),
      relatedDossierId: relatedDossierId ?? null,
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const on = await call('PUT', '/enabled', { enabled: true });
  expect(on.statusCode).toBe(200);
  const makeAdmin = async (name: string, legalName: string, vatId: string) => {
    const res = await call('POST', '/administrations', {
      name,
      legalName,
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: null,
      vatId,
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2026-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().administration.id as string;
  };
  holding = await makeAdmin('Holding', 'Voorbeeld Holding B.V.', 'NL000099998B57');
  trading = await makeAdmin('Trading', 'Example Trading B.V.', 'NL000099981B01');

  const ba1 = await call('PUT', `/administrations/${holding}/bank-accounts`, {
    name: 'Holding Bank',
    iban: 'NL91ABNA0417164300',
    accountCode: '1100',
  });
  expect(ba1.statusCode, ba1.body).toBeLessThan(300);
  holdingBank = ba1.json().bankAccount.id;

  acme = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values({
      id: acme,
      burrowId: TEST_BURROW_ID,
      name: 'Acme Supplies B.V.',
      nameNorm: 'acme supplies',
      country: 'NL',
      ibans: ['NL02BANK0123456789'],
      createdAt: now(),
      updatedAt: now(),
    });
});

describe('*Book all* flag and live look check', () => {
  it('posts a clean draft with bookAll and writes pressId (with no amounts) into the signed event', async () => {
    const inv = await postPurchaseInvoice('LOOK-CLEAN-1', 10_000);
    const blId = await seedBankLine({
      amount: -10_000,
      bookingDate: '2026-04-10',
      description: 'LOOK-CLEAN-1',
    });
    const draft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      bankLineId: blId,
      kind: 'bank',
      entryDate: '2026-04-10',
      description: 'Pay clean',
      counterpartyId: acme,
      invoiceNumber: 'LOOK-CLEAN-1',
      lines: [
        line('1100', 0, 10_000, { bankLineId: blId }),
        line('1600', 10_000, 0, { counterpartyId: acme, itemRef: inv.itemRef }),
      ],
    });
    expect(draft.status).toBe('ok');
    if (draft.status !== 'ok') return;

    const pressId = 'press_20260410_clean01';
    const res = await call('POST', `/proposals/${draft.result.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `bookall-${draft.result.id}`,
      bookAll: { pressId },
    });
    expect(res.statusCode, res.body).toBe(200);

    const postedEvents = await db()
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'finance.proposal_posted')));
    const matching = postedEvents.find(
      (e) => (e.payload as { proposalId?: string }).proposalId === draft.result.id,
    );
    expect(matching).toBeDefined();
    const payload = matching?.payload as Record<string, unknown>;
    expect(payload.bookAllPressId).toBe(pressId);
    expect(payload).not.toHaveProperty('amount');
    expect(payload).not.toHaveProperty('total');

    // Replay with the same idempotencyKey returns the earlier result even with bookAll.
    const replay = await call('POST', `/proposals/${draft.result.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `bookall-${draft.result.id}`,
      bookAll: { pressId },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().entry.id).toBe(res.json().entry.id);
  });

  it('refuses with needs_look on another_draft_first under bookAll, while explicit approval still posts', async () => {
    const inv = await postPurchaseInvoice('LOOK-COMP-1', 10_000);
    const bl1 = await seedBankLine({
      amount: -10_000,
      bookingDate: '2026-04-08',
      description: 'LOOK-COMP-1 A',
    });
    const bl2 = await seedBankLine({
      amount: -10_000,
      bookingDate: '2026-04-10',
      description: 'LOOK-COMP-1 B',
    });

    const older = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      bankLineId: bl1,
      kind: 'bank',
      entryDate: '2026-04-08',
      description: 'Older payment',
      counterpartyId: acme,
      invoiceNumber: 'LOOK-COMP-1',
      lines: [
        line('1100', 0, 10_000, { bankLineId: bl1 }),
        line('1600', 10_000, 0, { counterpartyId: acme, itemRef: inv.itemRef }),
      ],
    });
    const newer = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      bankLineId: bl2,
      kind: 'bank',
      entryDate: '2026-04-10',
      description: 'Newer payment',
      counterpartyId: acme,
      invoiceNumber: 'LOOK-COMP-1',
      lines: [
        line('1100', 0, 10_000, { bankLineId: bl2 }),
        line('1600', 10_000, 0, { counterpartyId: acme, itemRef: inv.itemRef }),
      ],
    });
    expect(older.status).toBe('ok');
    expect(newer.status).toBe('ok');
    if (older.status !== 'ok' || newer.status !== 'ok') return;

    // Ensure strict createdAt ordering so `older` reserves before `newer`.
    await db()
      .update(financeProposals)
      .set({ createdAt: new Date('2026-04-08T08:00:00Z') })
      .where(eq(financeProposals.id, older.result.id));
    await db()
      .update(financeProposals)
      .set({ createdAt: new Date('2026-04-10T08:00:00Z') })
      .where(eq(financeProposals.id, newer.result.id));

    // *Book all* refuses the newer competing draft with `needs_look` (`another_draft_first`).
    const refused = await call('POST', `/proposals/${newer.result.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `bookall-comp-${newer.result.id}`,
      bookAll: { pressId: 'press_competing_01' },
    });
    expect(refused.statusCode, refused.body).toBe(409);
    const details = refused.json().error.details;
    expect(details.code).toBe('needs_look');
    expect(details.reason).toMatchObject({
      code: 'another_draft_first',
      itemRef: inv.itemRef,
      side: 'payable',
      byProposalId: older.result.id,
    });

    // Without `bookAll`, explicit approval on the row still posts.
    const explicit = await call('POST', `/proposals/${newer.result.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `explicit-comp-${newer.result.id}`,
    });
    expect(explicit.statusCode, explicit.body).toBe(200);
  });

  it('refuses with needs_look on two_documents (invoice + receipt), but not for invoice + credit note', async () => {
    // Case A: two distinct opening-direction dossiers (purchase_invoice + receipt) on one item key.
    const d1 = await seedDossier('purchase_invoice', 'LOOK-TWODOC-1');
    const d2 = await seedDossier('receipt', 'LOOK-TWODOC-1');
    await acceptCrossKindPair(d1, d2, 'LOOK-TWODOC-1');
    const inv1 = await postPurchaseInvoice('LOOK-TWODOC-1', 6_000, { dossierId: d1 });
    await postPurchaseInvoice('LOOK-TWODOC-1', 4_000, { dossierId: d2 });

    const blDup = await seedBankLine({
      amount: -10_000,
      bookingDate: '2026-04-11',
      description: 'LOOK-TWODOC-1',
    });
    const payDup = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      bankLineId: blDup,
      kind: 'bank',
      entryDate: '2026-04-11',
      description: 'Pay two-doc item',
      counterpartyId: acme,
      invoiceNumber: 'LOOK-TWODOC-1',
      lines: [
        line('1100', 0, 10_000, { bankLineId: blDup }),
        line('1600', 10_000, 0, { counterpartyId: acme, itemRef: inv1.itemRef }),
      ],
    });
    expect(payDup.status).toBe('ok');
    if (payDup.status !== 'ok') return;

    const refused = await call('POST', `/proposals/${payDup.result.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `bookall-twodoc-${payDup.result.id}`,
      bookAll: { pressId: 'press_twodoc_01' },
    });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details.code).toBe('needs_look');
    expect(refused.json().error.details.reason).toEqual({
      code: 'two_documents',
      itemRef: inv1.itemRef,
      side: 'payable',
      documentCount: 2,
    });

    // Explicit approval without `bookAll` still posts.
    const posted = await call('POST', `/proposals/${payDup.result.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `explicit-twodoc-${payDup.result.id}`,
    });
    expect(posted.statusCode, posted.body).toBe(200);

    // Case B: invoice + linked credit note (credit note debits payables, not opening direction) -> documentCount === 1.
    const dInv = await seedDossier('purchase_invoice', 'LOOK-CN-1');
    const dCn = await seedDossier('purchase_credit_note', 'LOOK-CN-1', dInv);
    const invCn = await postPurchaseInvoice('LOOK-CN-1', 10_000, { dossierId: dInv });
    const cnProp = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      dossierId: dCn,
      kind: 'purchase',
      entryDate: '2026-04-06',
      description: 'Credit note LOOK-CN-1',
      counterpartyId: acme,
      invoiceNumber: 'LOOK-CN-1',
      lines: [
        line('1600', 3_000, 0, { counterpartyId: acme, itemRef: invCn.itemRef }),
        line('4220', 0, 3_000),
      ],
    });
    expect(cnProp.status).toBe('ok');
    if (cnProp.status !== 'ok') return;
    const cnPost = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: cnProp.result.id,
      expectedVersion: 1,
      idempotencyKey: `post-cn-${cnProp.result.id}`,
    });
    expect(cnPost.status).toBe('ok');

    const blCn = await seedBankLine({ amount: -7_000, bookingDate: '2026-04-12', description: 'LOOK-CN-1' });
    const payCn = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      bankLineId: blCn,
      kind: 'bank',
      entryDate: '2026-04-12',
      description: 'Pay net after credit note',
      counterpartyId: acme,
      invoiceNumber: 'LOOK-CN-1',
      lines: [
        line('1100', 0, 7_000, { bankLineId: blCn }),
        line('1600', 7_000, 0, { counterpartyId: acme, itemRef: invCn.itemRef }),
      ],
    });
    expect(payCn.status).toBe('ok');
    if (payCn.status !== 'ok') return;

    const okBookAll = await call('POST', `/proposals/${payCn.result.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `bookall-cn-${payCn.result.id}`,
      bookAll: { pressId: 'press_cn_ok_01' },
    });
    expect(okBookAll.statusCode, okBookAll.body).toBe(200);
  });

  it('refuses with hard errors (draft_outdated, proposal_problems) before needs_look under bookAll', async () => {
    const d1 = await seedDossier('purchase_invoice', 'LOOK-HARD-1');
    const d2 = await seedDossier('receipt', 'LOOK-HARD-1');
    await acceptCrossKindPair(d1, d2, 'LOOK-HARD-1');
    const inv = await postPurchaseInvoice('LOOK-HARD-1', 5_000, { dossierId: d1 });
    await postPurchaseInvoice('LOOK-HARD-1', 5_000, { dossierId: d2 });

    // Draft with BOTH `two_documents` and `before_start` (`proposal_problems`).
    const bl1 = await seedBankLine({
      amount: -10_000,
      bookingDate: '2025-12-20',
      description: 'LOOK-HARD-1',
    });
    const badDate = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      bankLineId: bl1,
      kind: 'bank',
      entryDate: '2025-12-20',
      description: 'Before start + two docs',
      counterpartyId: acme,
      invoiceNumber: 'LOOK-HARD-1',
      lines: [
        line('1100', 0, 10_000, { bankLineId: bl1 }),
        line('1600', 10_000, 0, { counterpartyId: acme, itemRef: inv.itemRef }),
      ],
    });
    expect(badDate.status).toBe('ok');
    if (badDate.status !== 'ok') return;

    const probRes = await call('POST', `/proposals/${badDate.result.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `bookall-hard-prob-${badDate.result.id}`,
      bookAll: { pressId: 'press_hard_01' },
    });
    expect(probRes.statusCode).toBe(409);
    expect(probRes.json().error.details.code).toBe('proposal_problems');

    // Draft with BOTH `two_documents` and `draft_outdated` (settles past open: 12_000 > 10_000).
    const bl2 = await seedBankLine({
      amount: -12_000,
      bookingDate: '2026-04-13',
      description: 'LOOK-HARD-2',
    });
    const overPay = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      bankLineId: bl2,
      kind: 'bank',
      entryDate: '2026-04-13',
      description: 'Overpay + two docs',
      counterpartyId: acme,
      invoiceNumber: 'LOOK-HARD-1',
      lines: [
        line('1100', 0, 12_000, { bankLineId: bl2 }),
        line('1600', 12_000, 0, { counterpartyId: acme, itemRef: inv.itemRef }),
      ],
    });
    expect(overPay.status).toBe('ok');
    if (overPay.status !== 'ok') return;

    const outRes = await call('POST', `/proposals/${overPay.result.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `bookall-hard-out-${overPay.result.id}`,
      bookAll: { pressId: 'press_hard_02' },
    });
    expect(outRes.statusCode).toBe(409);
    expect(outRes.json().error.details.code).toBe('draft_outdated');
  });

  it('refuses with unavailable (`look_timeout`), not needs_look, when the live look check exceeds its budget', async () => {
    const inv = await postPurchaseInvoice('LOOK-TO-1', 8_000);
    const bl = await seedBankLine({ amount: -8_000, bookingDate: '2026-04-14', description: 'LOOK-TO-1' });
    const draft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      bankLineId: bl,
      kind: 'bank',
      entryDate: '2026-04-14',
      description: 'Timeout test',
      counterpartyId: acme,
      invoiceNumber: 'LOOK-TO-1',
      lines: [
        line('1100', 0, 8_000, { bankLineId: bl }),
        line('1600', 8_000, 0, { counterpartyId: acme, itemRef: inv.itemRef }),
      ],
    });
    expect(draft.status).toBe('ok');
    if (draft.status !== 'ok') return;

    const fakeCtx = {
      burrow: { id: TEST_BURROW_ID },
      now: now(),
      actor: { id: IDS.mara, kind: 'person' as const },
      emit: async () => ({ id: 'evt_unused' }),
      publish: () => {},
    };
    await expect(
      db().transaction((tx) =>
        approveAndPost(
          tx,
          fakeCtx as never,
          {
            proposalId: draft.result.id,
            expectedVersion: 1,
            idempotencyKey: `bookall-to-${draft.result.id}`,
            bookAll: { pressId: 'press_timeout_01' },
            lookBudgetMs: 0,
          },
          IDS.mara,
        ),
      ),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ApiError);
      const apiErr = err as ApiError;
      expect(apiErr.code).toBe('unavailable');
      expect(apiErr.status).toBe(503);
      expect(apiErr.extra.details).toEqual({ code: 'look_timeout' });
      return true;
    });
  });

  it('property (real Postgres): loadLookSnapshot + evaluateDraftLook agrees with checkDraftFits across diverse drafts', async () => {
    const openInv = await postPurchaseInvoice('PROP-OPEN', 10_000);
    const smallInv = await postPurchaseInvoice('PROP-SMALL', 4_000);
    const settledInv = await postPurchaseInvoice('PROP-SETTLED', 5_000);
    const settleBl = await seedBankLine({
      amount: -5_000,
      bookingDate: '2026-04-06',
      description: 'Settle PROP-SETTLED',
    });
    const settleProp = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      bankLineId: settleBl,
      kind: 'bank',
      entryDate: '2026-04-06',
      description: 'Settle',
      counterpartyId: acme,
      invoiceNumber: 'PROP-SETTLED',
      lines: [
        line('1100', 0, 5_000, { bankLineId: settleBl }),
        line('1600', 5_000, 0, { counterpartyId: acme, itemRef: settledInv.itemRef }),
      ],
    });
    expect(settleProp.status).toBe('ok');
    if (settleProp.status !== 'ok') return;
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: settleProp.result.id,
      expectedVersion: 1,
      idempotencyKey: `settle-${settleProp.result.id}`,
    });

    // Over-credited item: invoice 5_000, credit note 8_000 -> open = -3_000.
    const overCredInv = await postPurchaseInvoice('PROP-OVERCRED', 5_000);
    const bigCn = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      kind: 'purchase',
      entryDate: '2026-04-07',
      description: 'Big CN',
      counterpartyId: acme,
      invoiceNumber: 'PROP-OVERCRED',
      lines: [
        line('1600', 8_000, 0, { counterpartyId: acme, itemRef: overCredInv.itemRef }),
        line('4220', 0, 8_000),
      ],
    });
    expect(bigCn.status).toBe('ok');
    if (bigCn.status !== 'ok') return;
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: bigCn.result.id,
      expectedVersion: 1,
      idempotencyKey: `cn-${bigCn.result.id}`,
    });

    const otherBizInv = await postPurchaseInvoice('PROP-OTHER-BIZ', 6_000, { adminId: trading });
    const missingItemRef = itemRefFor(acme, 'PROP-NEVER-BOOKED') as string;

    const scenarios: Array<{
      label: string;
      amount: number;
      lineAmount?: number;
      itemRef: string | null;
      origin: (typeof financeProposals.$inferInsert)['origin'];
      edited: boolean;
      madeBy: 'person' | 'assistant' | 'rule';
      linesBy: 'person' | 'assistant' | 'rule' | null;
      lineStatus?: 'proposed' | 'booked' | 'ignored';
    }> = [
      {
        label: 'clean match on open',
        amount: 10_000,
        itemRef: openInv.itemRef,
        origin: { kind: 'match' },
        edited: false,
        madeBy: 'rule',
        linesBy: 'rule',
      },
      {
        label: 'competing second match on open (note only)',
        amount: 10_000,
        itemRef: openInv.itemRef,
        origin: { kind: 'match' },
        edited: false,
        madeBy: 'rule',
        linesBy: 'rule',
      },
      {
        label: 'settles past open',
        amount: 6_000,
        itemRef: smallInv.itemRef,
        origin: { kind: 'match' },
        edited: false,
        madeBy: 'rule',
        linesBy: 'rule',
      },
      {
        label: 'settled item (match)',
        amount: 5_000,
        itemRef: settledInv.itemRef,
        origin: { kind: 'match' },
        edited: false,
        madeBy: 'rule',
        linesBy: 'rule',
      },
      {
        label: 'settled item (manual hand work)',
        amount: 5_000,
        itemRef: settledInv.itemRef,
        origin: { kind: 'manual' },
        edited: false,
        madeBy: 'person',
        linesBy: 'person',
      },
      {
        label: 'over-credited item (match)',
        amount: 3_000,
        itemRef: overCredInv.itemRef,
        origin: { kind: 'match' },
        edited: false,
        madeBy: 'rule',
        linesBy: 'rule',
      },
      {
        label: 'over-credited item (edited match)',
        amount: 3_000,
        itemRef: overCredInv.itemRef,
        origin: { kind: 'match' },
        edited: true,
        madeBy: 'person',
        linesBy: 'person',
      },
      {
        label: 'over-credited item (assistant manual)',
        amount: 3_000,
        itemRef: overCredInv.itemRef,
        origin: { kind: 'manual' },
        edited: false,
        madeBy: 'assistant',
        linesBy: 'assistant',
      },
      {
        label: 'over-credited item (pre-A1 null origin)',
        amount: 3_000,
        itemRef: overCredInv.itemRef,
        origin: null,
        edited: false,
        madeBy: 'person',
        linesBy: 'person',
      },
      {
        label: 'over-credited item (manual hand work exempt)',
        amount: 3_000,
        itemRef: overCredInv.itemRef,
        origin: { kind: 'manual' },
        edited: false,
        madeBy: 'person',
        linesBy: 'person',
      },
      {
        label: 'missing item in books',
        amount: 5_000,
        itemRef: missingItemRef,
        origin: { kind: 'manual' },
        edited: false,
        madeBy: 'person',
        linesBy: 'person',
      },
      {
        label: 'other business itemRef',
        amount: 6_000,
        itemRef: otherBizInv.itemRef,
        origin: { kind: 'match' },
        edited: false,
        madeBy: 'rule',
        linesBy: 'rule',
      },
      {
        label: 'bank line amount mismatch',
        amount: 10_000,
        lineAmount: -9_500,
        itemRef: openInv.itemRef,
        origin: { kind: 'match' },
        edited: false,
        madeBy: 'rule',
        linesBy: 'rule',
      },
      {
        label: 'bank line already booked',
        amount: 10_000,
        itemRef: openInv.itemRef,
        origin: { kind: 'match' },
        edited: false,
        madeBy: 'rule',
        linesBy: 'rule',
        lineStatus: 'booked',
      },
      {
        label: 'bank fee without item',
        amount: 500,
        itemRef: null,
        origin: { kind: 'bank_fee' },
        edited: false,
        madeBy: 'rule',
        linesBy: 'rule',
      },
    ];

    const createdRows: Array<{ label: string; id: string }> = [];
    for (const s of scenarios) {
      const blId = await seedBankLine({
        amount: s.lineAmount ?? -s.amount,
        bookingDate: '2026-04-15',
        description: s.label,
      });
      const propId = newId('financeProposal');
      await db()
        .insert(financeProposals)
        .values({
          id: propId,
          burrowId: TEST_BURROW_ID,
          adminId: holding,
          bankLineId: blId,
          kind: 'bank',
          status: 'draft',
          version: 1,
          entryDate: '2026-04-15',
          description: s.label,
          counterpartyId: s.itemRef ? acme : null,
          invoiceNumber: null,
          lines: s.itemRef
            ? [
                line('1100', 0, s.amount, { bankLineId: blId }),
                line('1600', s.amount, 0, { counterpartyId: acme, itemRef: s.itemRef }),
              ]
            : [line('1100', 0, s.amount, { bankLineId: blId }), line('4900', s.amount, 0)],
          madeBy: s.madeBy,
          origin: s.origin,
          edited: s.edited,
          linesBy: s.linesBy,
          createdAt: now(),
          updatedAt: now(),
        });
      await db()
        .update(financeBankLines)
        .set({ status: s.lineStatus ?? 'proposed', proposalId: propId })
        .where(eq(financeBankLines.id, blId));
      createdRows.push({ label: s.label, id: propId });
    }

    const dReady = await seedDossier('purchase_invoice', 'PROP-DOS-READY');
    const pReady = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: pReady,
        burrowId: TEST_BURROW_ID,
        adminId: holding,
        dossierId: dReady,
        kind: 'purchase',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-15',
        description: 'Ready dossier',
        counterpartyId: acme,
        invoiceNumber: 'PROP-DOS-READY',
        lines: [
          line('4220', 2_000, 0),
          line('1600', 0, 2_000, { counterpartyId: acme, itemRef: itemRefFor(acme, 'PROP-DOS-READY') }),
        ],
        madeBy: 'rule',
        origin: null,
        edited: false,
        linesBy: 'rule',
        createdAt: now(),
        updatedAt: now(),
      });
    createdRows.push({ label: 'ready dossier draft', id: pReady });

    const dOpenQ = await seedDossier('purchase_invoice', 'PROP-DOS-OPENQ');
    await db()
      .insert(financeQuestions)
      .values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        dossierId: dOpenQ,
        adminId: holding,
        reason: 'missing_vat',
        status: 'open',
        createdAt: now(),
      });
    const pOpenQ = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: pOpenQ,
        burrowId: TEST_BURROW_ID,
        adminId: holding,
        dossierId: dOpenQ,
        kind: 'purchase',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-15',
        description: 'Open question dossier',
        counterpartyId: acme,
        invoiceNumber: 'PROP-DOS-OPENQ',
        lines: [
          line('4220', 2_000, 0),
          line('1600', 0, 2_000, { counterpartyId: acme, itemRef: itemRefFor(acme, 'PROP-DOS-OPENQ') }),
        ],
        madeBy: 'rule',
        origin: null,
        edited: false,
        linesBy: 'rule',
        createdAt: now(),
        updatedAt: now(),
      });
    createdRows.push({ label: 'dossier with open question', id: pOpenQ });

    const rows = await Promise.all(
      createdRows.map(async (c) => {
        const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, c.id));
        if (!row) throw new Error(`missing ${c.id}`);
        return { label: c.label, row };
      }),
    );

    const batchedSnapshot = await loadLookSnapshot(
      db(),
      TEST_BURROW_ID,
      rows.map((r) => r.row),
    );

    for (const { label, row } of rows) {
      let fitsThrew = false;
      try {
        await checkDraftFits(db(), row, 'EUR');
      } catch {
        fitsThrew = true;
      }
      const batchedLook = evaluateDraftLook(row, batchedSnapshot);
      expect(batchedLook.refuses, `batched look.refuses mismatch for "${label}"`).toBe(fitsThrew);

      // Single-draft targeted snapshot must agree identically with the batched snapshot.
      const singleSnap = await loadSingleDraftLookSnapshot(db(), row);
      const singleLook = evaluateDraftLook(row, singleSnap);
      expect(singleLook, `single-draft look mismatch for "${label}"`).toEqual(batchedLook);
    }
  });
});
