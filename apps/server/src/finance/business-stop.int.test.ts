/**
 * Stopping a business from a date (`endedOn`, docs/architecture/finance.md):
 * - setting and clearing `endedOn` persists, records in `finance_admin_changes`, and is omitted below minor 92;
 * - stopping a business re-routes untouched rule-routed dossiers dated after `endedOn` (or undated), superseding
 *   their untouched rule drafts, while leaving on/before-end and owner-answered dossiers untouched; waiting dossiers
 *   that previously conflicted with the stopped business's VAT id resolve to the remaining business; clearing
 *   `endedOn` routes waiting dossiers back;
 * - bank lines dated after `endedOn` stay out of To do, status counts and 14-day waiting reminders, and come back if
 *   `endedOn` is cleared; a draft about such a line holds nothing of an invoice for automatic matching;
 * - a draft approval refuses for its document (Whombat's untouched draft a stopped business will lose, or one of a
 *   document from before the books) holds nothing of an invoice anywhere, so a real payment still finds it;
 * - deadlines, VAT periods and the year-end checklist keep the period/fiscal year holding `endedOn` and stop later
 *   ones; Overview stays calm;
 * - `businessIdentity` includes other businesses' `vatTaxNumber` in `othersVatIds`.
 * Needs Postgres: settings history, routing/re-routing commands, bank-line queries, deadlines, year-end and Overview
 * run against the real schema and commit pipeline.
 */
import { type FinanceRouting, type InvoiceFields, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_BUSINESS_STOP_MINOR } from '@whombat/protocol/session';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAdministrations,
  financeBankLines,
  financeDossiers,
  financeMilestones,
  financeProposals,
  financeQuestions,
  financeVatFilings,
} from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { financeVatKit } from '../test/finance-vat';
import { useTestServer } from '../test/harness';
import { financeMatchBankLines } from './booking/bank-lines';
import { listenForReadyDossiers } from './booking/dossiers';
import { type OpenItemRow, openItems } from './booking/facts';
import { itemReservationKey, loadItemReservations } from './booking/reservations';
import { financeApproveProposal } from './commands/booking';
import { routeWaitingAgain } from './documents/route-again';
import { untouchedInStoppedBusiness, untouchedInStoppedBusinesses } from './documents/stopped';
import { businessIdentity } from './imports/read';
import { questionGroups, waitingLineGroups } from './inbox';
import { financeOverview } from './overview';
import { routingAdministrations } from './routing/facts';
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

/** A business of its own for one test, with its supplier, so other tests' documents don't count. */
async function newBusiness(name: string, vatId: string) {
  const id = (
    await apiCall('finance.administrationsCreate', {
      body: adminBody(name, {
        legalName: `${name} Voorbeeld B.V.`,
        vatId,
        startDate: '2025-01-01',
        formKind: 'bv',
        vatFiling: 'returns',
        vatPeriod: 'quarter',
      }),
    })
  ).administration.id as string;
  const party = await seedParty(id, 'Voorbeeld Leverancier B.V.', {
    accountCode: '4220',
    vatCode: 'nl_high',
  });
  const routing: FinanceRouting = {
    decision: 'assigned',
    rule: 'buyer_vat_id',
    evidence: [{ field: 'buyer.vatId', value: vatId }],
    candidates: [id],
    reason: null,
  };
  /** A purchase invoice routing placed in this business by its VAT id. */
  const invoice = async (invoiceNumber: string, issueDate: string, createdAt?: Date) => {
    const dossierId = await seedDossier({
      adminId: id,
      counterpartyId: party,
      issueDate,
      invoiceNumber,
      net: 10000,
      vat: 2100,
      vatRate: '21',
    });
    await db()
      .update(financeDossiers)
      .set({
        fields: purchaseFields(issueDate, { vatId, name: `${name} Voorbeeld B.V.` }),
        routing,
        ...(createdAt ? { createdAt } : {}),
      })
      .where(eq(financeDossiers.id, dossierId));
    return dossierId;
  };
  /** Saves the stop day as another tab would, before routing again has run. */
  const stopOn = (endedOn: string | null) =>
    db().update(financeAdministrations).set({ endedOn }).where(eq(financeAdministrations.id, id));
  return { id, party, routing, invoice, stopOn };
}

async function setEndedOn(id: string, endedOn: string | null) {
  const { administration } = await getAdmin(id);
  return apiCall('finance.administrationsUpdate', {
    params: { administrationId: id },
    body: { expectedVersion: administration.version, changes: { endedOn } },
  });
}

describe('stopping a business from a date', () => {
  it('persists endedOn, records settings history, rejects impossible dates and gates below minor 92', async () => {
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

    // Minor 92 sees endedOn on detail, list, status and history.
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

    // Below minor 92 omits endedOn from detail, list, status and history.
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

  it('keeps questions and drafts about bank lines after endedOn out of To do, the Inbox and status, and brings them back when cleared', async () => {
    await setEndedOn(oldCoId, null);
    const line = (bookingDate: string, description: string) =>
      seedBankLine({ adminId: oldCoId, bankAccountId: oldBankId, bookingDate, amount: -42_00, description });
    const ask = async (bankLineId: string, adminId: string) => {
      const id = newId('financeQuestion');
      await db().insert(financeQuestions).values({
        id,
        burrowId: TEST_BURROW_ID,
        adminId,
        dossierId: null,
        bankLineId,
        reason: 'paid_by_other',
        status: 'open',
        createdAt: new Date(),
      });
      return id;
    };
    const draft = async (bankLineId: string, entryDate: string) => {
      const id = newId('financeProposal');
      await db().insert(financeProposals).values({
        id,
        burrowId: TEST_BURROW_ID,
        adminId: oldCoId,
        kind: 'bank',
        status: 'draft',
        entryDate,
        description: 'Voorbeeld',
        bankLineId,
        lines: [],
        madeBy: 'person',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      return id;
    };
    // An October payment another business's invoice asks about, an October draft, and a September question that stays.
    const october = await line('2025-10-15', 'Paid for ActiveCo');
    const afterQuestion = await ask(october, activeCoId);
    const octoberDraft = await draft(await line('2025-10-20', 'Drafted after stop'), '2025-10-20');
    const september = await line('2025-09-10', 'Paid before stop');
    const beforeQuestion = await ask(september, activeCoId);

    const read = async () => {
      const [active, old, status, groups] = await Promise.all([
        financeTodo(
          db(),
          TEST_BURROW_ID,
          { administrationId: activeCoId, limit: 200 },
          MINOR,
          true,
          '2026-12-05',
        ),
        financeTodo(
          db(),
          TEST_BURROW_ID,
          { administrationId: oldCoId, limit: 200 },
          MINOR,
          true,
          '2026-12-05',
        ),
        apiCall('finance.status', {}, MINOR),
        questionGroups(db(), TEST_BURROW_ID),
      ]);
      const counts = (id: string) =>
        status.administrations.find((a: { id: string }) => a.id === id).counts as {
          openQuestions: number;
          draftProposals: number;
        };
      return {
        todo: JSON.stringify([active.items, old.items]),
        questions: counts(activeCoId).openQuestions,
        drafts: counts(oldCoId).draftProposals,
        inbox: groups.find((g) => g.adminId === activeCoId && g.reason === 'paid_by_other')?.count ?? 0,
      };
    };
    const open = await read();
    expect(open.todo).toContain(afterQuestion);
    expect(open.todo).toContain(octoberDraft);
    expect(open.todo).toContain(beforeQuestion);

    await setEndedOn(oldCoId, '2025-09-30');
    const stopped = await read();
    expect(stopped.todo).not.toContain(afterQuestion);
    expect(stopped.todo).not.toContain(october);
    expect(stopped.todo).not.toContain(octoberDraft);
    expect(stopped.todo).toContain(beforeQuestion);
    expect(stopped.questions).toBe(open.questions - 1);
    expect(stopped.drafts).toBe(open.drafts - 1);
    expect(stopped.inbox).toBe(open.inbox - 1);
    // The records stay as they were.
    const [kept] = await db().select().from(financeQuestions).where(eq(financeQuestions.id, afterQuestion));
    expect(kept?.status).toBe('open');

    // Clearing the stop day brings them back.
    await setEndedOn(oldCoId, null);
    const back = await read();
    expect(back.todo).toContain(afterQuestion);
    expect(back.todo).toContain(octoberDraft);
    expect({ ...back, todo: null }).toEqual({ ...open, todo: null });
  });

  it('lets a payment before the stop day match an invoice a hidden draft after it also pays', async () => {
    const biz = await newBusiness('MatchCo', 'NL000077766B01');
    const bank = await apiCall('finance.bankAccountsUpsert', {
      params: { administrationId: biz.id },
      body: { iban: 'NL20INGB0001234567', name: 'MatchCo Checking', currency: 'EUR', accountCode: '1100' },
    });
    const bankAccountId = bank.bankAccount.id as string;
    const party = await seedParty(biz.id, 'Voorbeeld Stopleverancier B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const dossierId = await seedDossier({
      adminId: biz.id,
      counterpartyId: party,
      issueDate: '2025-09-01',
      invoiceNumber: 'STOPMATCH-20250901',
      net: 10000,
      vat: 2100,
      vatRate: '21',
      supplierName: 'Voorbeeld Stopleverancier B.V.',
    });
    const booked = await draftForDossier(dossierId);
    const approved = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: booked.id,
      expectedVersion: booked.version,
      idempotencyKey: `stopmatch-${booked.id}`,
    });
    expect(approved.status).toBe('ok');
    const itemRef = booked.lines.find((l) => l.itemRef)?.itemRef as string;
    expect(itemRef).toBeTruthy();

    const pays = (bookingDate: string) =>
      seedBankLine({
        adminId: biz.id,
        bankAccountId,
        bookingDate,
        amount: -121_00,
        counterpartyName: 'Voorbeeld Stopleverancier B.V.',
        description: 'Betaling STOPMATCH-20250901',
      });
    const draftOf = async (bankLineId: string) => {
      const matched = await t.commit(IDS.mara, financeMatchBankLines, { bankLineIds: [bankLineId] });
      expect(matched.status).toBe('ok');
      const [row] = await db()
        .select()
        .from(financeProposals)
        .where(and(eq(financeProposals.bankLineId, bankLineId), eq(financeProposals.status, 'draft')));
      return row ?? null;
    };

    // Whombat drafts the October payment against the invoice; then the business stops on 30 September.
    const octoberDraft = await draftOf(await pays('2025-10-10'));
    expect(octoberDraft?.lines.some((l) => l.itemRef === itemRef)).toBe(true);
    await setEndedOn(biz.id, '2025-09-30');

    // The hidden October draft takes nothing from what matching reads; the owner's own settlements still count it.
    const [openItem] = (await openItems(db(), [biz.id])).filter((i) => i.itemRef === itemRef);
    const remaining = async (withoutLinesAfterStop: boolean) =>
      (
        await loadItemReservations(db(), TEST_BURROW_ID, [openItem as OpenItemRow], { withoutLinesAfterStop })
      ).byItem.get(itemReservationKey(biz.id, 'payable', itemRef))?.remaining;
    expect(await remaining(false)).toBe(0);
    expect(await remaining(true)).toBe(121_00);

    // The September payment, imported later, gets its match.
    const septemberDraft = await draftOf(await pays('2025-09-25'));
    expect(septemberDraft?.lines.some((l) => l.itemRef === itemRef)).toBe(true);
    const [kept] = await db()
      .select({ status: financeProposals.status })
      .from(financeProposals)
      .where(eq(financeProposals.id, octoberDraft?.id as string));
    expect(kept?.status).toBe('draft');
  });

  describe('a draft approval refuses for its document', () => {
    /** A business with a bank account and a booked purchase invoice of €121, and a credit note's draft paying it off. */
    async function invoiceAndCreditNote(
      name: string,
      vatId: string,
      iban: string,
      days: Record<string, string>,
    ) {
      const biz = await newBusiness(name, vatId);
      const bank = await apiCall('finance.bankAccountsUpsert', {
        params: { administrationId: biz.id },
        body: { iban, name: `${name} Checking`, currency: 'EUR', accountCode: '1100' },
      });
      const invoiceNumber = `${name.toUpperCase()}-${days.invoice?.replaceAll('-', '')}`;
      const invoiceId = await seedDossier({
        adminId: biz.id,
        counterpartyId: biz.party,
        issueDate: days.invoice as string,
        invoiceNumber,
        net: 10000,
        vat: 2100,
        vatRate: '21',
      });
      const booked = await draftForDossier(invoiceId);
      const approved = await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: booked.id,
        expectedVersion: booked.version,
        idempotencyKey: `refused-doc-${booked.id}`,
      });
      expect(approved.status).toBe('ok');
      const itemRef = booked.lines.find((l) => l.itemRef)?.itemRef as string;
      const creditId = await seedDossier({
        adminId: biz.id,
        counterpartyId: biz.party,
        kind: 'purchase_credit_note',
        issueDate: days.creditNote as string,
        invoiceNumber: `${name.toUpperCase()}-CN-${days.creditNote?.replaceAll('-', '')}`,
        creditedInvoiceNumber: invoiceNumber,
        relatedDossierId: invoiceId,
        net: 10000,
        vat: 2100,
        vatRate: '21',
      });
      // Placed by routing's own rule, as a credit note sent to the business's VAT id is.
      await db()
        .update(financeDossiers)
        .set({ routing: biz.routing })
        .where(eq(financeDossiers.id, creditId));
      const creditDraft = await draftForDossier(creditId);
      expect(creditDraft.madeBy).toBe('rule');
      expect(creditDraft.lines.some((l) => l.itemRef === itemRef)).toBe(true);

      const [openItem] = (await openItems(db(), [biz.id])).filter((i) => i.itemRef === itemRef);
      const remaining = async (withoutLinesAfterStop = false) =>
        (
          await loadItemReservations(db(), TEST_BURROW_ID, [openItem as OpenItemRow], {
            withoutLinesAfterStop,
          })
        ).byItem.get(itemReservationKey(biz.id, 'payable', itemRef))?.remaining;
      // While the credit note's draft can post, it holds the invoice's balance.
      expect(await remaining()).toBe(0);

      /** A payment of the invoice on `day`, as matching drafts it on import. */
      const paymentOn = async (day: string) => {
        const lineId = await seedBankLine({
          adminId: biz.id,
          bankAccountId: bank.bankAccount.id as string,
          bookingDate: day,
          amount: -121_00,
          counterpartyName: 'Voorbeeld Leverancier B.V.',
          description: `Betaling ${invoiceNumber}`,
        });
        const matched = await t.commit(IDS.mara, financeMatchBankLines, { bankLineIds: [lineId] });
        expect(matched.status).toBe('ok');
        const [row] = await db()
          .select()
          .from(financeProposals)
          .where(and(eq(financeProposals.bankLineId, lineId), eq(financeProposals.status, 'draft')));
        return row ?? null;
      };
      const approveCredit = () =>
        t.commit(IDS.mara, financeApproveProposal, {
          proposalId: creditDraft.id,
          expectedVersion: creditDraft.version,
          idempotencyKey: `refused-doc-credit-${creditDraft.id}`,
        });
      return { biz, creditId, creditDraft, itemRef, remaining, paymentOn, approveCredit };
    }

    const lookReasonsOf = async (proposalId: string) =>
      (await apiCall('finance.proposalsGet', { params: { proposalId } })).proposal.lookReasons ?? [];

    it('lets a payment find its invoice past a pre-start credit note’s draft dated inside the books', async () => {
      const setup = await invoiceAndCreditNote('EarlyCredit', 'NL000055544B57', 'NL66RABO0123456781', {
        invoice: '2025-02-03',
        creditNote: '2025-02-10',
      });
      // The credit note turns out to be from December, before the books began: its draft keeps its February day.
      const [credit] = await db()
        .select()
        .from(financeDossiers)
        .where(eq(financeDossiers.id, setup.creditId));
      await db()
        .update(financeDossiers)
        .set({ fields: { ...(credit?.fields as InvoiceFields), issueDate: '2024-12-20' } })
        .where(eq(financeDossiers.id, setup.creditId));
      await expect(setup.approveCredit()).rejects.toMatchObject({
        extra: {
          details: expect.objectContaining({ code: 'proposal_problems', problems: ['before_start'] }),
        },
      });

      // It can never post, so it holds nothing of the invoice, for matching or anything else.
      expect(await setup.remaining()).toBe(121_00);
      expect(await setup.remaining(true)).toBe(121_00);
      const payment = await setup.paymentOn('2025-03-01');
      expect(payment?.lines.some((l) => l.itemRef === setup.itemRef)).toBe(true);
      expect(await lookReasonsOf(payment?.id as string)).not.toContainEqual(
        expect.objectContaining({ code: 'another_draft_first' }),
      );

      // The draft itself stays, waiting in Needs a look for the owner.
      const [kept] = await db()
        .select({ status: financeProposals.status })
        .from(financeProposals)
        .where(eq(financeProposals.id, setup.creditDraft.id));
      expect(kept?.status).toBe('draft');
    });

    it('lets a payment find its invoice past a credit note’s rule draft its stopped business will lose', async () => {
      const setup = await invoiceAndCreditNote('StopCredit', 'NL000044433B57', 'NL36INGB0007654321', {
        invoice: '2025-08-01',
        creditNote: '2025-10-15',
      });
      // The stop is saved; routing again hasn't moved the October credit note yet.
      await setup.biz.stopOn('2025-09-30');
      await expect(setup.approveCredit()).rejects.toMatchObject({
        extra: { details: expect.objectContaining({ code: 'draft_outdated', reason: 'business_stopped' }) },
      });

      expect(await setup.remaining()).toBe(121_00);
      const payment = await setup.paymentOn('2025-09-20');
      expect(payment?.lines.some((l) => l.itemRef === setup.itemRef)).toBe(true);
      expect(await lookReasonsOf(payment?.id as string)).not.toContainEqual(
        expect.objectContaining({ code: 'another_draft_first' }),
      );

      // A draft the owner changed stays theirs to book, so it holds the balance again.
      await db()
        .update(financeProposals)
        .set({ edited: true, version: 2 })
        .where(eq(financeProposals.id, setup.creditDraft.id));
      const owners = await loadItemReservations(
        db(),
        TEST_BURROW_ID,
        (await openItems(db(), [setup.biz.id])).filter((i) => i.itemRef === setup.itemRef),
        { exceptBankLineId: payment?.bankLineId ?? null },
      );
      expect(owners.byItem.get(itemReservationKey(setup.biz.id, 'payable', setup.itemRef))?.remaining).toBe(
        0,
      );
      await setup.biz.stopOn(null);
    });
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

    // Overview on 2026-12-05: result is capped at 2025-12-31, no thresholds, and the final return, never filed, is
    // still the VAT tile's.
    const overview = await financeOverview(db(), TEST_BURROW_ID, '2026-12-05', oldCoId, MINOR);
    const figs = overview.businesses[0];
    expect(figs?.result.to).toBe('2025-12-31');
    expect(figs?.vat?.period).toBe('2025-Q4');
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

  it('refuses a rule draft that stopping the business will route again, and books the owner’s own', async () => {
    await setEndedOn(oldCoId, null);
    const routing: FinanceRouting = {
      decision: 'assigned',
      rule: 'buyer_vat_id',
      evidence: [{ field: 'buyer.vatId', value: 'NL000099998B57' }],
      candidates: [oldCoId],
      reason: null,
    };
    const october = async (invoiceNumber: string) => {
      const id = await seedDossier({
        adminId: oldCoId,
        counterpartyId: supplierId,
        issueDate: '2025-10-15',
        invoiceNumber,
        net: 10000,
        vat: 2100,
        vatRate: '21',
      });
      await db()
        .update(financeDossiers)
        .set({
          fields: purchaseFields('2025-10-15', { vatId: 'NL000099998B57', name: 'Oude Voorbeeld B.V.' }),
          routing,
        })
        .where(eq(financeDossiers.id, id));
      return draftForDossier(id);
    };
    const ruleDraft = await october('RACE-RULE');
    const ownDraft = await october('RACE-OWN');
    await db()
      .update(financeProposals)
      .set({ edited: true, version: 2 })
      .where(eq(financeProposals.id, ownDraft.id));

    // The stop is saved in another tab; routing again hasn't run yet.
    await db()
      .update(financeAdministrations)
      .set({ endedOn: '2025-09-30' })
      .where(eq(financeAdministrations.id, oldCoId));
    const approve = (proposalId: string, expectedVersion: number) =>
      t.commit(IDS.mara, financeApproveProposal, {
        proposalId,
        expectedVersion,
        idempotencyKey: `race-${proposalId}`,
      });
    await expect(approve(ruleDraft.id, ruleDraft.version)).rejects.toMatchObject({
      extra: { details: expect.objectContaining({ code: 'draft_outdated', reason: 'business_stopped' }) },
    });
    const [kept] = await db().select().from(financeProposals).where(eq(financeProposals.id, ruleDraft.id));
    expect(kept?.status).toBe('draft');
    // The owner's own draft is theirs to book.
    const own = await approve(ownDraft.id, 2);
    expect(own.status).toBe('ok');
    await db()
      .update(financeAdministrations)
      .set({ endedOn: null })
      .where(eq(financeAdministrations.id, oldCoId));
  });

  it('routes a stopped business’s documents first when more wait than one round takes', async () => {
    // One invoice waits in staging, and the stopped business holds at least one untouched one from after its stop.
    const staged = await seedDossier({
      adminId: activeCoId,
      issueDate: '2025-11-02',
      invoiceNumber: 'STAGED-1',
      net: 1000,
      vat: 210,
      vatRate: '21',
    });
    await db()
      .update(financeDossiers)
      .set({
        adminId: null,
        routing: { decision: 'ask', rule: null, evidence: [], candidates: [], reason: 'no_evidence' },
      })
      .where(eq(financeDossiers.id, staged));
    const stopped = await seedDossier({
      adminId: oldCoId,
      counterpartyId: supplierId,
      issueDate: '2025-10-20',
      invoiceNumber: 'STOPPED-FIRST',
      net: 10000,
      vat: 2100,
      vatRate: '21',
    });
    await db()
      .update(financeDossiers)
      .set({
        fields: purchaseFields('2025-10-20', { vatId: 'NL000099998B57', name: 'Oude Voorbeeld B.V.' }),
        routing: {
          decision: 'assigned',
          rule: 'buyer_vat_id',
          evidence: [{ field: 'buyer.vatId', value: 'NL000099998B57' }],
          candidates: [oldCoId],
          reason: null,
        },
      })
      .where(eq(financeDossiers.id, stopped));
    await db()
      .update(financeAdministrations)
      .set({ endedOn: '2025-09-30' })
      .where(eq(financeAdministrations.id, oldCoId));
    const inStopped = async () =>
      (
        await db()
          .select({ id: financeDossiers.id })
          .from(financeDossiers)
          .where(
            and(
              eq(financeDossiers.adminId, oldCoId),
              sql`${financeDossiers.fields}->>'issueDate' > '2025-09-30'`,
            ),
          )
      ).length;
    const before = await inStopped();
    // A round that takes one: the stopped business's oldest goes, not the staged invoice.
    const round = await routeWaitingAgain(t.services, TEST_BURROW_ID, 1);
    expect(round).toMatchObject({ looked: 1, changed: 1 });
    expect(await inStopped()).toBe(before - 1);
    await db()
      .update(financeAdministrations)
      .set({ endedOn: null })
      .where(eq(financeAdministrations.id, oldCoId));
  });
  it('keeps a rule draft its stopped business will lose out of Ready and Book all, saying why', async () => {
    const biz = await newBusiness('LateCo', 'NL000077766B57');
    const ruleDraft = await draftForDossier(await biz.invoice('LATE-RULE', '2025-10-15'));
    const ownDraft = await draftForDossier(await biz.invoice('LATE-OWN', '2025-10-15'));
    await db()
      .update(financeProposals)
      .set({ edited: true, version: 2 })
      .where(eq(financeProposals.id, ownDraft.id));
    await biz.stopOn('2025-09-30');

    const todo = await financeTodo(
      db(),
      TEST_BURROW_ID,
      { administrationId: biz.id, limit: 50 },
      MINOR,
      true,
      '2026-12-05',
    );
    const itemOf = (id: string) => todo.items.find((i) => i.proposal?.id === id);
    // Needs a look, not Ready (which *Book all* books), with the stop as its reason.
    expect(itemOf(ruleDraft.id)?.group).toBe('look');
    expect(itemOf(ruleDraft.id)?.proposal?.refuses).toBe(true);
    expect(itemOf(ruleDraft.id)?.proposal?.lookReasons).toContainEqual({ code: 'business_stopped' });
    // The owner's own draft stays theirs to book.
    expect(itemOf(ownDraft.id)?.proposal?.refuses).toBe(false);
    expect(itemOf(ownDraft.id)?.proposal?.lookReasons).not.toContainEqual({ code: 'business_stopped' });

    // The document's page says the same; an app from before stopping a business reads a draft that no longer fits.
    const read = async (minor: number) =>
      (await apiCall('finance.proposalsGet', { params: { proposalId: ruleDraft.id } }, minor)).proposal;
    expect((await read(MINOR)).lookReasons).toContainEqual({ code: 'business_stopped' });
    const older = await read(MINOR - 1);
    expect(older.refuses).toBe(true);
    expect(older.lookReasons).toContainEqual({ code: 'draft_outdated' });
    expect(older.lookReasons).not.toContainEqual({ code: 'business_stopped' });
    await biz.stopOn(null);
  });

  it('routes again only what it can move: answered, edited, redrafted or rejected work stays out of the round', async () => {
    const biz = await newBusiness('KeepCo', 'NL000066655B57');
    const at = (minute: number) => new Date(`2026-01-01T00:0${minute}:00Z`);
    // Older documents the owner already worked on.
    const answered = await biz.invoice('KEEP-ANSWERED', '2025-10-15', at(1));
    await db()
      .insert(financeQuestions)
      .values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        dossierId: answered,
        adminId: biz.id,
        reason: 'unknown_vat',
        status: 'answered',
        dossierVersion: 1,
        createdAt: at(1),
      });
    const edited = await biz.invoice('KEEP-EDITED', '2025-10-15', at(2));
    const editedDraft = await draftForDossier(edited);
    await db().update(financeProposals).set({ edited: true }).where(eq(financeProposals.id, editedDraft.id));
    const redrafted = await biz.invoice('KEEP-REDRAFTED', '2025-10-15', at(3));
    const redraft = await draftForDossier(redrafted);
    await db().update(financeProposals).set({ version: 2 }).where(eq(financeProposals.id, redraft.id));
    const rejected = await biz.invoice('KEEP-REJECTED', '2025-10-15', at(4));
    const rejectedDraft = await draftForDossier(rejected);
    await db()
      .update(financeProposals)
      .set({ status: 'rejected' })
      .where(eq(financeProposals.id, rejectedDraft.id));
    // The newest one is Whombat's own and untouched.
    const untouched = await biz.invoice('MOVE-ME', '2025-10-15', at(5));
    await draftForDossier(untouched);
    await biz.stopOn('2025-09-30');

    // The list's SQL and the per-document test agree.
    const all = [answered, edited, redrafted, rejected, untouched];
    const admins = await routingAdministrations(db(), TEST_BURROW_ID);
    const rows = await db().select().from(financeDossiers).where(inArray(financeDossiers.id, all));
    const movable = new Set<string>();
    for (const row of rows) if ((await untouchedInStoppedBusiness(db(), row, admins)).ok) movable.add(row.id);
    expect(movable).toEqual(new Set([untouched]));
    expect(await untouchedInStoppedBusinesses(db(), TEST_BURROW_ID, all)).toEqual(new Set([untouched]));

    // A round that takes one reaches the one that can move, though four older ones sit in the same business.
    const round = await routeWaitingAgain(t.services, TEST_BURROW_ID, 1);
    expect(round).toMatchObject({ looked: 1, moved: 1 });
    const placed = await db()
      .select({ id: financeDossiers.id, adminId: financeDossiers.adminId })
      .from(financeDossiers)
      .where(inArray(financeDossiers.id, all));
    expect(placed.filter((d) => d.adminId === biz.id).map((d) => d.id)).toEqual(
      expect.arrayContaining([answered, edited, redrafted, rejected]),
    );
    expect(placed.find((d) => d.id === untouched)?.adminId).not.toBe(biz.id);
    await biz.stopOn(null);
  });

  it('hides a stopped business’s VAT tile once its final return is marked filed', async () => {
    const biz = await newBusiness('FiledCo', 'NL000055544B57');
    await biz.stopOn('2025-12-31');
    const vatTile = async () =>
      (await financeOverview(db(), TEST_BURROW_ID, '2026-01-20', biz.id, MINOR)).businesses[0]?.vat ?? null;
    // In January the final quarter's return is still to file.
    expect((await vatTile())?.period).toBe('2025-Q4');

    const filingId = newId('financeVatFiling');
    await db()
      .insert(financeVatFilings)
      .values({
        id: filingId,
        burrowId: TEST_BURROW_ID,
        adminId: biz.id,
        periodKey: '2025-Q4',
        filedOn: '2026-01-15',
        filedBy: 'owner',
        fiveG: 0,
        computedFiveG: 0,
        computedFiveGCents: 0,
        rubrics: [],
        manual: [],
        cutoffEntryNumber: 0,
        createdAt: new Date('2026-01-15T10:00:00Z'),
      });
    expect(await vatTile()).toBeNull();

    // Marked not filed after all: the return is open again.
    await db()
      .update(financeVatFilings)
      .set({ withdrawnAt: new Date('2026-01-16T10:00:00Z') })
      .where(eq(financeVatFilings.id, filingId));
    expect((await vatTile())?.period).toBe('2025-Q4');
  });

  it('keeps a stopped business’s final VAT return on Overview, however late, by the cadence of its stop day', async () => {
    const biz = await newBusiness('FinalCo', 'NL000055533B57');
    // Quarterly until the end of 2025, monthly from 2026; stopped in November 2025, so its final return is 2025-Q4.
    const { administration } = await getAdmin(biz.id);
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: biz.id },
      body: {
        expectedVersion: administration.version,
        changes: { vatPeriod: 'month' },
        effectiveFrom: '2026-01-01',
      },
    });
    await biz.stopOn('2025-11-15');
    const vatTile = async () =>
      (await financeOverview(db(), TEST_BURROW_ID, '2026-03-20', biz.id, MINOR)).businesses[0]?.vat ?? null;
    // Seven weeks past its due day, out of the reminder window, the return is still to file.
    const tile = await vatTile();
    expect(tile?.period).toBe('2025-Q4');
    expect(tile?.due).toBe('2026-01-31');

    // Marked done: the tile goes calmly.
    await apiCall('finance.deadlinesSet', {
      params: { administrationId: biz.id },
      body: { kind: 'vat', period: '2025-Q4', done: true },
    });
    expect(await vatTile()).toBeNull();
  });

  it('opens a stopped business only up to its stop day when its first day moves earlier or a month reopens', async () => {
    // Books from 2026, stopped on 15 June 2025: before them.
    const vatId = 'NL000044433B57';
    const id = (
      await apiCall('finance.administrationsCreate', {
        body: adminBody('EarlyStopCo', {
          legalName: 'Vroeg Gestopt Voorbeeld B.V.',
          vatId,
          startDate: '2026-01-01',
          endedOn: '2025-06-15',
          formKind: 'bv',
          vatFiling: 'returns',
          vatPeriod: 'quarter',
        }),
      })
    ).administration.id as string;
    const party = await seedParty(id, 'Voorbeeld Leverancier B.V.', {
      accountCode: '4220',
      vatCode: 'nl_high',
    });
    const bankId = (
      await apiCall('finance.bankAccountsUpsert', {
        params: { administrationId: id },
        body: {
          iban: 'NL44RABO0123456789',
          name: 'EarlyStopCo Checking',
          currency: 'EUR',
          accountCode: '1100',
        },
      })
    ).bankAccount.id as string;

    // Bank lines before and after the stop day, each looked at already.
    const looked = new Date('2026-02-01T00:00:00Z');
    const line = async (bookingDate: string) => {
      const lineId = await seedBankLine({ adminId: id, bankAccountId: bankId, bookingDate, amount: -121_00 });
      await db().update(financeBankLines).set({ updatedAt: looked }).where(eq(financeBankLines.id, lineId));
      return lineId;
    };
    const lines = {
      march: await line('2025-03-10'),
      juneBefore: await line('2025-06-10'),
      juneAfter: await line('2025-06-20'),
      september: await line('2025-09-10'),
    };
    const reopened = async () => {
      const rows = await db()
        .select({
          id: financeBankLines.id,
          createdAt: financeBankLines.createdAt,
          updatedAt: financeBankLines.updatedAt,
        })
        .from(financeBankLines)
        .where(inArray(financeBankLines.id, Object.values(lines)));
      return Object.entries(lines)
        .filter(([, lineId]) => {
          const row = rows.find((r) => r.id === lineId);
          return row?.updatedAt.getTime() === row?.createdAt.getTime();
        })
        .map(([name]) => name)
        .sort();
    };

    // Documents set aside as before the books: one dated before the stop day, one after it.
    const setAside = async (issueDate: string) => {
      const dossierId = await seedDossier({
        adminId: id,
        counterpartyId: party,
        issueDate,
        invoiceNumber: `ES-${issueDate}`,
        net: 10000,
        vat: 2100,
        vatRate: '21',
      });
      await db()
        .update(financeDossiers)
        .set({
          fields: purchaseFields(issueDate, { vatId, name: 'Vroeg Gestopt Voorbeeld B.V.' }),
          routing: {
            decision: 'assigned',
            rule: 'buyer_vat_id',
            evidence: [{ field: 'buyer.vatId', value: vatId }],
            candidates: [id],
            reason: null,
          },
          status: 'not_invoice',
          beforeStartAt: looked,
        })
        .where(eq(financeDossiers.id, dossierId));
      return dossierId;
    };
    const before = await setAside('2025-03-01');
    const after = await setAside('2025-09-01');

    // The books now start on 1 January 2025.
    const stopReady = listenForReadyDossiers();
    try {
      const { administration } = await getAdmin(id);
      await apiCall('finance.administrationsUpdate', {
        params: { administrationId: id },
        body: { expectedVersion: administration.version, changes: { startDate: '2025-01-01' } },
      });
      await t.services.background.settle();
    } finally {
      stopReady();
    }
    expect(await reopened()).toEqual(['juneBefore', 'march']);
    const dossier = async (dossierId: string) =>
      (await db().select().from(financeDossiers).where(eq(financeDossiers.id, dossierId)))[0];
    const draftsIn = async (dossierId: string) =>
      db()
        .select({ adminId: financeProposals.adminId })
        .from(financeProposals)
        .where(
          and(
            eq(financeProposals.dossierId, dossierId),
            inArray(financeProposals.status, ['draft', 'approved']),
          ),
        );
    // Before the stop day: back in the business and drafted there.
    expect((await dossier(before))?.adminId).toBe(id);
    expect((await draftsIn(before)).map((d) => d.adminId)).toEqual([id]);
    // After it: back, never drafted in the stopped business, and routed again out of it.
    const moved = await dossier(after);
    expect(moved?.beforeStartAt).toBeNull();
    expect(moved?.adminId).not.toBe(id);
    expect((await draftsIn(after)).filter((d) => d.adminId === id)).toEqual([]);

    // June reopened: only its days up to the stop go back to matching.
    await db()
      .update(financeBankLines)
      .set({ updatedAt: looked })
      .where(inArray(financeBankLines.id, Object.values(lines)));
    await apiCall('finance.periodsClose', { params: { administrationId: id, period: '2025-06' } });
    await apiCall('finance.periodsReopen', {
      params: { administrationId: id, period: '2025-06' },
      body: { reason: 'A late invoice' },
    });
    expect(await reopened()).toEqual(['juneBefore']);
  });
});
