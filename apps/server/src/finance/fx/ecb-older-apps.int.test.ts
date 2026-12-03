/**
 * An app older than the ECB rates (session minor below `FINANCE_ECB_RATES_MINOR`) never sees a draft's ECB day or its
 * rate note, also not in the proposal a stale change or a stale approval answers with, nor the rate a document page
 * names; an app at that minor sees them.
 * Needs Postgres: the rates, the draft and its changes are rows written through the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_ECB_RATES_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
} from '../../db/schema/index';
import { TEST_WAYS, type TestSessionClient } from '../../managed/testing';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useManagedRuntime } from '../../test/managed';
import { draftReadyDossiers } from '../booking/dossiers';
import { financeSigner } from '../principal';
import { financeStoreFxRates } from './rates';

const m = useManagedRuntime({ seed: true });
const B = { burrow: 'burrow-hq' };
type Answer = { t: string; output?: Record<string, unknown>; details?: Record<string, unknown> };

let current: TestSessionClient;
let older: TestSessionClient;
let adminId = '';
let supplier = '';
let approvals = 0;

const db = () => m.t.services.db;
const now = () => new Date();

async function ok(c: TestSessionClient, op: string, input: Record<string, unknown>) {
  const res = (await c.request(op, input)) as unknown as Answer;
  expect(res, JSON.stringify(res)).toMatchObject({ t: 'result' });
  return res.output as Record<string, unknown>;
}

/** The proposal a refused change answers with, as `c`'s session reads it. */
async function staleAnswer(c: TestSessionClient, op: string, input: Record<string, unknown>) {
  const res = (await c.request(op, input)) as unknown as Answer;
  expect(res, JSON.stringify(res)).toMatchObject({ t: 'error', details: { code: 'stale' } });
  return res.details?.current as { fxDate?: unknown; readyNotes?: { code: string }[]; version: number };
}

/** A ready dollar invoice of 27 November, drafted at that day's ECB rate. */
async function ecbDraft(number: string) {
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/pdf',
      originalName: 'invoice.pdf',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      createdAt: now(),
      updatedAt: now(),
    });
  const dossierId = newId('financeDossier');
  await db()
    .insert(financeDossiers)
    .values({
      id: dossierId,
      burrowId: TEST_BURROW_ID,
      adminId,
      kind: 'purchase_invoice',
      status: 'ready',
      counterpartyId: supplier,
      fields: {
        ...emptyInvoiceFields(),
        documentType: 'invoice',
        currency: 'USD',
        invoiceNumber: number,
        issueDate: '2026-11-27',
        supplier: { ...emptyInvoiceFields().supplier, name: 'Example Tools Inc.' },
        totalNet: 10000,
        totalVat: 2100,
        totalGross: 12100,
        vat: [{ vatCode: null, rate: '21', base: 10000, vat: 2100 }],
      },
      createdAt: now(),
      updatedAt: now(),
    });
  await db()
    .insert(financeDossierDocuments)
    .values({ burrowId: TEST_BURROW_ID, dossierId, documentId, role: 'pdf', createdAt: now() });
  await draftReadyDossiers(m.t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
  const [draft] = await db().select().from(financeProposals).where(eq(financeProposals.dossierId, dossierId));
  if (!draft) throw new Error('no draft');
  expect(draft.fxDate).toBe('2026-11-27');
  return draft;
}

beforeAll(async () => {
  m.runtime.trust.ways = () => TEST_WAYS;
  const identity = await m.enroll(IDS.mara);
  current = await m.client(identity, { minor: FINANCE_ECB_RATES_MINOR });
  older = await m.client(identity, { minor: FINANCE_ECB_RATES_MINOR - 1 });
  await ok(current, 'finance.setEnabled', { params: B, body: { enabled: true } });
  const created = await ok(current, 'finance.administrationsCreate', {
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
      startDate: '2026-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    },
  });
  adminId = (created.administration as { id: string }).id;
  supplier = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values({
      id: supplier,
      burrowId: TEST_BURROW_ID,
      name: 'Example Tools Inc.',
      nameNorm: 'example tools',
      country: 'NL',
      defaultAccountCode: { [adminId]: '4220' },
      createdAt: now(),
      updatedAt: now(),
    });
  // The ECB's dollar quote of 27 November 2026, as a refresh stores it.
  const stored = await m.t.services.pipeline.commit(
    financeStoreFxRates,
    {
      askedAt: now().toISOString(),
      quotes: [{ currency: 'USD', day: '2026-11-27', quote: '1.0957' }],
      currencies: [{ currency: 'USD', state: 'known', coveredThrough: '2026-11-27' }],
    },
    { burrowId: TEST_BURROW_ID, actorId: await financeSigner(m.t.services, TEST_BURROW_ID) },
  );
  expect(stored.status).toBe('ok');
});

const hasEcbNote = (p: { readyNotes?: { code: string }[] }) =>
  (p.readyNotes ?? []).some((n) => n.code === 'ecb_rate');

describe('an app older than the ECB rates', () => {
  it('gets a stale change’s proposal without the ECB day or note', async () => {
    const draft = await ecbDraft('2026-2001');
    // Changed on another device: the description only, so the draft keeps its ECB day.
    await ok(current, 'finance.proposalsUpdate', {
      params: { ...B, proposalId: draft.id },
      body: { expectedVersion: draft.version, description: 'Tools, changed elsewhere' },
    });
    const input = {
      params: { ...B, proposalId: draft.id },
      body: { expectedVersion: draft.version, description: 'Tools' },
    };
    const toOlder = await staleAnswer(older, 'finance.proposalsUpdate', input);
    expect(toOlder.version).toBe(draft.version + 1);
    expect(toOlder).not.toHaveProperty('fxDate');
    expect(hasEcbNote(toOlder)).toBe(false);
    const toCurrent = await staleAnswer(current, 'finance.proposalsUpdate', input);
    expect(toCurrent.fxDate).toBe('2026-11-27');
    expect(hasEcbNote(toCurrent)).toBe(true);
  });

  it('gets a stale approval’s proposal without the ECB day or note', async () => {
    const draft = await ecbDraft('2026-2002');
    await ok(current, 'finance.proposalsUpdate', {
      params: { ...B, proposalId: draft.id },
      body: { expectedVersion: draft.version, description: 'Tools, changed elsewhere' },
    });
    const approve = () => ({
      params: { ...B, proposalId: draft.id },
      body: { expectedVersion: draft.version, idempotencyKey: `older-app-approval-${++approvals}` },
    });
    const toOlder = await staleAnswer(older, 'finance.proposalsApprove', approve());
    expect(toOlder).not.toHaveProperty('fxDate');
    expect(hasEcbNote(toOlder)).toBe(false);
    const toCurrent = await staleAnswer(current, 'finance.proposalsApprove', approve());
    expect(toCurrent.fxDate).toBe('2026-11-27');
    expect(hasEcbNote(toCurrent)).toBe(true);
  });

  it('gets a document page without the rate it takes', async () => {
    const draft = await ecbDraft('2026-2003');
    const params = { ...B, dossierId: draft.dossierId };
    const toOlder = await ok(older, 'finance.dossiersGet', { params });
    expect(toOlder).not.toHaveProperty('ecbRate');
    expect(toOlder).not.toHaveProperty('invoiceRate');
    expect(toOlder).not.toHaveProperty('rateRefused');
    const toCurrent = await ok(current, 'finance.dossiersGet', { params });
    expect(toCurrent.ecbRate).toMatchObject({ currency: 'USD', date: '2026-11-27' });
  });
});
