/**
 * Stopping a business from a date (`endedOn`, docs/architecture/finance.md):
 * - setting and clearing `endedOn` persists, records in `finance_admin_changes`, and is omitted below minor 90;
 * - stopping a business re-routes untouched rule-routed dossiers dated after `endedOn` (or undated), superseding
 *   their untouched rule drafts, while leaving on/before-end and owner-answered dossiers untouched; waiting dossiers
 *   that previously conflicted with the stopped business's VAT id resolve to the remaining business; clearing
 *   `endedOn` routes waiting dossiers back;
 * - bank lines dated after `endedOn` stay out of To do, status counts and 14-day waiting reminders, and come back if
 *   `endedOn` is cleared;
 * - deadlines, VAT periods and the year-end checklist keep the period/fiscal year holding `endedOn` and stop later
 *   ones; Overview stays calm;
 * - `businessIdentity` includes other businesses' `vatTaxNumber` in `othersVatIds`.
 * Needs Postgres: settings history, routing/re-routing commands, bank-line queries, deadlines, year-end and Overview
 * run against the real schema and commit pipeline.
 */
import { type FinanceRouting, type InvoiceFields, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_BUSINESS_STOP_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAdministrations,
  financeBankLines,
  financeDossiers,
  financeMilestones,
  financeProposals,
  financeQuestions,
} from '../db/schema/index';
import { TEST_BURROW_ID } from '../seed/test-world';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import { routeWaitingAgain } from './documents/route-again';
import { businessIdentity } from './imports/read';
import { waitingLineGroups } from './inbox';
import { financeOverview } from './overview';
import { financeTodo } from './todo';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, adminBody, seedParty, seedDossier, draftForDossier, seedBankLine } = kit;
const MINOR = FINANCE_BUSINESS_STOP_MINOR;

// biome-ignore lint/suspicious/noExplicitAny: contract-checked inside `kit.apiCall`
const apiCall = <R = any>(id: Parameters<typeof kit.apiCall>[0], input: object, minor = MINOR) =>
  kit.apiCall<R>(id, input, minor);

let oldCoId = '';
let activeCoId = '';
let oldBankId = '';
let supplierId = '';
let seq = 0;

function purchaseFields(
  issueDate: string | null,
  buyer: Partial<InvoiceFields['buyer']>,
  gross = 121_00,
): InvoiceFields {
  seq++;
  const net = Math.round(gross / 1.21);
  return {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    currency: 'EUR',
    issueDate,
    invoiceNumber: `STOP-${seq}`,
    supplier: { ...emptyInvoiceFields().supplier, name: 'Voorbeeld Leverancier B.V.' },
    buyer: { ...emptyInvoiceFields().buyer, ...buyer },
    totalNet: net,
    totalVat: gross - net,
    totalGross: gross,
    amountDue: gross,
  };
}

beforeAll(async () => {
  await kit.init();
  oldCoId = (
    await apiCall('finance.administrationsCreate', {
      body: adminBody('OldCo', {
        legalName: 'Oude Voorbeeld B.V.',
        vatId: 'NL000099998B57',
        vatTaxNumber: 'NL000099998B01',
        startDate: '2025-01-01',
        formKind: 'bv',
        vatFiling: 'returns',
        vatPeriod: 'quarter',
      }),
    })
  ).administration.id as string;

  activeCoId = (
    await apiCall('finance.administrationsCreate', {
      body: adminBody('ActiveCo', {
        legalName: 'Actief Voorbeeld B.V.',
        vatId: null,
        vatTaxNumber: 'NL000088877B01',
        startDate: '2025-01-01',
        formKind: 'bv',
        vatFiling: 'returns',
        vatPeriod: 'quarter',
      }),
    })
  ).administration.id as string;

  const bank = await apiCall('finance.bankAccountsUpsert', {
    params: { administrationId: oldCoId },
    body: { iban: 'NL91ABNA0417164300', name: 'OldCo Checking', currency: 'EUR', accountCode: '1100' },
  });
  oldBankId = bank.bankAccount.id as string;

  supplierId = await seedParty(oldCoId, 'Voorbeeld Leverancier B.V.', {
    accountCode: '4220',
    vatCode: 'nl_high',
  });
});

async function getAdmin(id: string, minor = MINOR) {
  return apiCall('finance.administrationsGet', { params: { administrationId: id } }, minor);
}

async function setEndedOn(id: string, endedOn: string | null) {
  const { administration } = await getAdmin(id);
  return apiCall('finance.administrationsUpdate', {
    params: { administrationId: id },
    body: { expectedVersion: administration.version, changes: { endedOn } },
  });
}

describe('stopping a business from a date', () => {
  it('persists endedOn, records settings history, rejects impossible dates and gates below minor 90', async () => {
    // Reject impossible calendar date.
    const { administration: before } = await getAdmin(oldCoId);
    await expect(
      apiCall('finance.administrationsUpdate', {
        params: { administrationId: oldCoId },
        body: { expectedVersion: before.version, changes: { endedOn: '2025-02-30' } },
      }),
    ).rejects.toThrow(/calendar date/);

    // Set endedOn.
    const updated = await setEndedOn(oldCoId, '2025-12-31');
    expect(updated.administration.endedOn).toBe('2025-12-31');

    // Minor 90 sees endedOn on detail, list, status and history.
    const detail90 = await getAdmin(oldCoId, MINOR);
    expect(detail90.administration.endedOn).toBe('2025-12-31');
    expect(detail90.changes.some((c: { changed: Record<string, unknown> }) => 'endedOn' in c.changed)).toBe(
      true,
    );
    const list90 = await apiCall('finance.administrationsList', {}, MINOR);
    expect(list90.administrations.find((a: { id: string }) => a.id === oldCoId)?.endedOn).toBe('2025-12-31');
    const status90 = await apiCall('finance.status', {}, MINOR);
    expect(status90.administrations.find((a: { id: string }) => a.id === oldCoId)?.endedOn).toBe(
      '2025-12-31',
    );

    // Below minor 90 omits endedOn from detail, list, status and history.
    const older = MINOR - 1;
    const detailOld = await getAdmin(oldCoId, older);
    expect('endedOn' in detailOld.administration).toBe(false);
    expect(detailOld.changes.some((c: { changed: Record<string, unknown> }) => 'endedOn' in c.changed)).toBe(
      false,
    );
    const listOld = await apiCall('finance.administrationsList', {}, older);
    expect('endedOn' in listOld.administrations.find((a: { id: string }) => a.id === oldCoId)).toBe(false);
    const statusOld = await apiCall('finance.status', {}, older);
    expect('endedOn' in statusOld.administrations.find((a: { id: string }) => a.id === oldCoId)).toBe(false);

    // Clear endedOn and verify undo.
    const cleared = await setEndedOn(oldCoId, null);
    expect(cleared.administration.endedOn).toBeNull();
  });

  it('re-routes untouched post-end and undated rule-routed dossiers, resolves waiting conflicts, and leaves answered and pre-end ones alone', async () => {
    const ruleRouting: FinanceRouting = {
      decision: 'assigned',
      rule: 'buyer_vat_id',
      evidence: [{ field: 'buyer.vatId', value: 'NL000099998B57' }],
      candidates: [oldCoId],
      reason: null,
    };
    const personRouting: FinanceRouting = {
      decision: 'assigned',
      rule: 'person',
      evidence: [],
      candidates: [oldCoId],
      reason: null,
    };

    // 1. Untouched rule-routed invoice after endedOn, with an untouched rule draft.
    const postEndUntouched = await seedDossier({
      adminId: oldCoId,
      counterpartyId: supplierId,
      issueDate: '2026-03-10',
      invoiceNumber: 'POST-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
    });
    await db()
      .update(financeDossiers)
      .set({
        fields: purchaseFields('2026-03-10', { vatId: 'NL000099998B57', name: 'Oude Voorbeeld B.V.' }),
        routing: ruleRouting,
      })
      .where(eq(financeDossiers.id, postEndUntouched));
    const draft = await draftForDossier(postEndUntouched);
    expect(draft.id).toBeTruthy();

    // 1b. Rule-routed invoice after endedOn whose draft was edited by the owner: must stay in OldCo untouched.
    const editedDraftDossier = await seedDossier({
      adminId: oldCoId,
      counterpartyId: supplierId,
      issueDate: '2026-03-14',
      invoiceNumber: 'POST-EDITED-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
    });
    await db()
      .update(financeDossiers)
      .set({
        fields: purchaseFields('2026-03-14', { vatId: 'NL000099998B57', name: 'Oude Voorbeeld B.V.' }),
        routing: ruleRouting,
      })
      .where(eq(financeDossiers.id, editedDraftDossier));
    const editedDraft = await draftForDossier(editedDraftDossier);
    await db()
      .update(financeProposals)
      .set({ edited: true, version: 2 })
      .where(eq(financeProposals.id, editedDraft.id));

    // 2. Untouched rule-routed invoice ON endedOn: must stay in OldCo.
    const onEnd = await seedDossier({
      adminId: oldCoId,
      counterpartyId: supplierId,
      issueDate: '2025-12-31',
      invoiceNumber: 'ON-END-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
    });
    await db()
      .update(financeDossiers)
      .set({
        fields: purchaseFields('2025-12-31', { vatId: 'NL000099998B57', name: 'Oude Voorbeeld B.V.' }),
        routing: ruleRouting,
      })
      .where(eq(financeDossiers.id, onEnd));

    // 3. Owner-answered invoice after endedOn: must stay in OldCo.
    const ownerAnswered = await seedDossier({
      adminId: oldCoId,
      counterpartyId: supplierId,
      issueDate: '2026-03-11',
      invoiceNumber: 'ANS-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
    });
    await db()
      .update(financeDossiers)
      .set({
        fields: purchaseFields('2026-03-11', { vatId: 'NL000099998B57', name: 'Oude Voorbeeld B.V.' }),
        routing: personRouting,
      })
      .where(eq(financeDossiers.id, ownerAnswered));

    // 4. Waiting invoice in staging with ActiveCo's legal name + OldCo's VAT id (conflict until OldCo stops).
    const conflictWaiting = newId('financeDossier');
    const now = new Date('2026-03-12T10:00:00Z');
    await db()
      .insert(financeDossiers)
      .values({
        id: conflictWaiting,
        burrowId: TEST_BURROW_ID,
        adminId: null,
        kind: 'purchase_invoice',
        status: 'needs_review',
        fields: purchaseFields('2026-03-12', { name: 'Actief Voorbeeld B.V.', vatId: 'NL000099998B57' }),
        counterpartyId: supplierId,
        checks: [{ id: 'sums', ok: true, fields: [] }],
        routing: {
          decision: 'ask',
          rule: null,
          evidence: [{ field: 'buyer.vatId', value: 'NL000099998B57' }],
          candidates: [oldCoId, activeCoId],
          reason: 'conflict',
        },
        createdAt: now,
        updatedAt: now,
      });
    await db()
      .insert(financeQuestions)
      .values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        dossierId: conflictWaiting,
        adminId: null,
        reason: 'choose_administration',
        status: 'open',
        dossierVersion: 1,
        createdAt: now,
      });

    // 5. Undated untouched rule-routed invoice in OldCo: moves out once OldCo is stopped.
    const undated = await seedDossier({
      adminId: oldCoId,
      counterpartyId: supplierId,
      issueDate: '2026-01-01',
      invoiceNumber: 'UNDATED-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
    });
    await db()
      .update(financeDossiers)
      .set({
        fields: purchaseFields(null, { vatId: 'NL000099998B57', name: 'Oude Voorbeeld B.V.' }),
        routing: ruleRouting,
      })
      .where(eq(financeDossiers.id, undated));

    // Stop OldCo on 2025-12-31 and run routeWaitingAgain synchronously.
    await setEndedOn(oldCoId, '2025-12-31');
    await routeWaitingAgain(t.services, TEST_BURROW_ID);

    const readDossier = async (id: string) =>
      (await db().select().from(financeDossiers).where(eq(financeDossiers.id, id)))[0];

    // 1 moved to staging, rule draft superseded, choose_administration question open.
    const d1 = await readDossier(postEndUntouched);
    expect(d1?.adminId).toBeNull();
    expect(d1?.status).toBe('needs_review');
    const [p1] = await db().select().from(financeProposals).where(eq(financeProposals.id, draft.id));
    expect(p1?.status).toBe('superseded');
    // 1b (edited draft) stayed in OldCo with its draft still live.
    expect((await readDossier(editedDraftDossier))?.adminId).toBe(oldCoId);
    const [p1b] = await db().select().from(financeProposals).where(eq(financeProposals.id, editedDraft.id));
    expect(p1b?.status).toBe('draft');
    const q1 = await db()
      .select()
      .from(financeQuestions)
      .where(eq(financeQuestions.dossierId, postEndUntouched));
    expect(q1.some((q) => q.reason === 'choose_administration' && q.status === 'open')).toBe(true);

    // 2 (on endedOn) stayed in OldCo.
    expect((await readDossier(onEnd))?.adminId).toBe(oldCoId);

    // 3 (owner-answered) stayed in OldCo.
    expect((await readDossier(ownerAnswered))?.adminId).toBe(oldCoId);

    // 4 (Coolblue-like conflict) routed automatically to ActiveCo!
    const d4 = await readDossier(conflictWaiting);
    expect(d4?.adminId).toBe(activeCoId);
    expect(d4?.routing?.rule).toBe('buyer_legal_name');

    // 5 (undated) moved out of OldCo to staging.
    expect((await readDossier(undated))?.adminId).toBeNull();

    // Clearing endedOn routes waiting invoice #1 back to OldCo.
    await setEndedOn(oldCoId, null);
    await routeWaitingAgain(t.services, TEST_BURROW_ID);
    expect((await readDossier(postEndUntouched))?.adminId).toBe(oldCoId);
  });

  it('hides bank lines after endedOn from To do, status and 14-day waiting reminders, and restores them when cleared', async () => {
    await setEndedOn(oldCoId, '2025-12-31');
    await db()
      .insert(financeMilestones)
      .values({ key: 'c1_answers', at: new Date('2025-01-01T00:00:00Z') })
      .onConflictDoUpdate({
        target: financeMilestones.key,
        set: { at: new Date('2025-01-01T00:00:00Z') },
      });

    const beforeLine = await seedBankLine({
      adminId: oldCoId,
      bankAccountId: oldBankId,
      bookingDate: '2025-12-20',
      amount: -50_00,
      description: 'Before stop',
    });
    const afterLine = await seedBankLine({
      adminId: oldCoId,
      bankAccountId: oldBankId,
      bookingDate: '2026-02-10',
      amount: -75_00,
      description: 'After stop',
    });
    const oldAt = new Date('2026-02-11T00:00:00Z');
    await db()
      .update(financeBankLines)
      .set({ waitingSince: oldAt, createdAt: oldAt })
      .where(eq(financeBankLines.id, beforeLine));
    await db()
      .update(financeBankLines)
      .set({ waitingSince: oldAt, createdAt: oldAt })
      .where(eq(financeBankLines.id, afterLine));

    const todoStopped = await financeTodo(
      db(),
      TEST_BURROW_ID,
      { administrationId: oldCoId, limit: 100 },
      MINOR,
      true,
      '2026-12-05',
    );
    const bankIds = todoStopped.items.filter((i) => i.bankLine).map((i) => i.bankLine?.id);
    expect(bankIds).toContain(beforeLine);
    expect(bankIds).not.toContain(afterLine);

    const statusStopped = await apiCall('finance.status', {}, MINOR);
    const oldSummary = statusStopped.administrations.find((a: { id: string }) => a.id === oldCoId);
    expect(oldSummary.counts.bankLinesToBook).toBe(1);

    const waiting = await waitingLineGroups(db(), TEST_BURROW_ID, new Date('2026-04-01T00:00:00Z'));
    expect(waiting.find((w) => w.adminId === oldCoId)?.count).toBe(1);

    // Clearing endedOn brings the post-end bank line back into To do.
    await setEndedOn(oldCoId, null);
    const todoReopened = await financeTodo(
      db(),
      TEST_BURROW_ID,
      { administrationId: oldCoId, limit: 100 },
      MINOR,
      true,
      '2026-12-05',
    );
    const reopenedIds = todoReopened.items.filter((i) => i.bankLine).map((i) => i.bankLine?.id);
    expect(reopenedIds).toContain(beforeLine);
    expect(reopenedIds).toContain(afterLine);
  });

  it('keeps deadlines, VAT periods and year-end through the end period and stops later ones, keeping Overview calm', async () => {
    await setEndedOn(oldCoId, '2025-12-31');

    // Deadlines list: VAT periods stop at 2025-Q4.
    const dl = await apiCall('finance.deadlinesList', { query: { administrationId: oldCoId } });
    const biz = dl.businesses.find((b: { administrationId: string }) => b.administrationId === oldCoId);
    expect(biz.vatPeriods[0]).toBe('2025-Q4');
    expect(biz.vatPeriods).not.toContain('2026-Q1');
    expect(biz.reportPeriods[0]).toBe('2025-Q4');

    // Saving a 2025 VPB deadline succeeds; saving a 2026 VPB or 2026-Q1 VAT deadline is refused.
    const saved2025 = await apiCall('finance.deadlinesSet', {
      params: { administrationId: oldCoId },
      body: { kind: 'vpb', period: '2025', dueDate: '2026-06-01' },
    });
    expect(saved2025.deadline.dueDate).toBe('2026-06-01');
    await expect(
      apiCall('finance.deadlinesSet', {
        params: { administrationId: oldCoId },
        body: { kind: 'vpb', period: '2026', dueDate: '2027-06-01' },
      }),
    ).rejects.toThrow(/stopped/);
    await expect(
      apiCall('finance.deadlinesSet', {
        params: { administrationId: oldCoId },
        body: { kind: 'vat', period: '2026-Q1', dueDate: '2026-04-30' },
      }),
    ).rejects.toThrow(/stopped/);

    // Year-end checklist: 2025 stays open on 2026-12-05; 2026 does not open and cannot be saved.
    const todo = await financeTodo(
      db(),
      TEST_BURROW_ID,
      { administrationId: oldCoId, limit: 50 },
      MINOR,
      true,
      '2026-12-05',
    );
    const years = (todo.yearEnd ?? []).map((y) => y.fiscalYear);
    expect(years).toContain(2025);
    expect(years).not.toContain(2026);
    await expect(
      apiCall('finance.yearEndSave', {
        body: {
          administrationId: oldCoId,
          fiscalYear: 2026,
          expectedVersion: 0,
          expectedFormKind: 'bv',
          expectedCurrency: 'EUR',
          expectedFrom: '2026-01-01',
          answers: { car: 'none' },
        },
      }),
    ).rejects.toThrow(/stopped/);

    // Overview on 2026-12-05: result is capped at 2025-12-31, VAT tile is hidden (past final period), no thresholds.
    const overview = await financeOverview(db(), TEST_BURROW_ID, '2026-12-05', oldCoId, MINOR);
    const figs = overview.businesses[0];
    expect(figs?.result.to).toBe('2025-12-31');
    expect(figs?.vat).toBeNull();
    expect(figs?.thresholds).toBeUndefined();

    // Stopped before books started (startDate 2026-01-01, endedOn 2025-12-31): no open year-end and calm Overview.
    const preBooksId = (
      await apiCall('finance.administrationsCreate', {
        body: adminBody('DormantBV', {
          legalName: 'Slapend Voorbeeld B.V.',
          startDate: '2026-01-01',
          endedOn: '2025-12-31',
          formKind: 'bv',
          vatFiling: 'returns',
          vatPeriod: 'quarter',
        }),
      })
    ).administration.id as string;
    const preTodo = await financeTodo(
      db(),
      TEST_BURROW_ID,
      { administrationId: preBooksId, limit: 50 },
      MINOR,
      true,
      '2026-12-05',
    );
    expect(preTodo.yearEnd).toEqual([]);
    const preOverview = await financeOverview(db(), TEST_BURROW_ID, '2026-12-05', preBooksId, MINOR);
    expect(preOverview.businesses[0]?.vat).toBeNull();
    expect(preOverview.businesses[0]?.result.amount).toBe(0);
  });

  it('includes other businesses’ vatTaxNumber in import othersVatIds', async () => {
    const [oldRow] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, oldCoId));
    expect(oldRow).toBeDefined();
    const id = await businessIdentity(db(), oldRow as typeof financeAdministrations.$inferSelect);
    // ActiveCo has vatId: null and vatTaxNumber: 'NL000088877B01' — must be recognized in othersVatIds.
    expect(id.othersVatIds).toContain('NL000088877B01');
  });
});
