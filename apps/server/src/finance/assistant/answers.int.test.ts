/**
 * The assistant takes To do's questions off the owner's hands (docs/architecture/finance.md, “The assistant”): it reads
 * what waits in To do, payments grouped by who was paid, and where the money stands; the answers the owner gives in
 * their own message are saved at once, without a card, each through the owner's own command, one refused by its own
 * command left as it was and named while the rest are saved; a call naming an item twice, one that doesn't wait or a
 * payment something may be paired with saves nothing and names each; only a turn the owner's own message started may
 * save; *Private* for a supplier takes out the invoices waiting now; the payroll answer that can't be used says why and
 * what to give instead; a file the owner sent in Chat goes into Finance as their own upload; and a thread started from
 * To do with a business and VAT period picked keeps its digest, question cards and answers to them.
 * Needs Postgres: bank lines, drafts, uploads and the savepoint each answer runs in are real rows.
 */
import { newId } from '@whombat/core';
import { addDays, emptyInvoiceFields, proposalLine } from '@whombat/core/finance';
import { FINANCE_ASSISTANT_HELP_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../../auth/agent-tokens';
import { startChat } from '../../chats/commands';
import { sendMessage } from '../../commands/messages';
import {
  approvals,
  attachments,
  financeAdministrations,
  financeCounterparties,
  financeDocumentSources,
  financeDossiers,
  financeProposals,
  financeQuestions,
  financeSetupDismissals,
  financeUploads,
  messages,
} from '../../db/schema/index';
import { callTool } from '../../mcp/server';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { makePng, upload } from '../../test/files';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { agentTokenFor, sessionFor } from '../../test/tokens';
import { financeApproveProposal, financeCreateProposal } from '../commands/booking';
import { ANSWERS_ONLY_FROM_OWNER } from '../module';

const t = useTestServer({ seed: true, app: true });
const kit = financeVatKit(t);
const db = () => t.services.db;
const MINOR = FINANCE_ASSISTANT_HELP_MINOR;
const TELECOM = 'Voorbeeld Telecom B.V.';
const OFFICE = 'Voorbeeld Kantoor B.V.';

let biz = '';
let bank = '';
let day = 0;

async function call(auth: AgentAuth, name: string, args: Record<string, unknown>) {
  const res = await callTool(t.services, auth, name, args);
  const text = res.content.map((c) => ('text' in c ? c.text : '')).join('\n');
  // biome-ignore lint/suspicious/noExplicitAny: a tool's answer, read by the test
  return { isError: res.isError === true, text, body: (res.structuredContent ?? {}) as any };
}

/** What a saving call answered: saved at once, never a card. */
function saved(res: Awaited<ReturnType<typeof call>>) {
  expect(res.isError, res.text).toBe(false);
  expect(res.body.status, res.text).toBe('ok');
  return res.body.answers as { done: number; refused: { at: number; code: string }[]; partly?: unknown[] };
}

/** A payment out of the business's account, each on a day of its own. */
async function paid(party: string, amount: number): Promise<string> {
  day += 1;
  return kit.seedBankLine({
    adminId: biz,
    bankAccountId: bank,
    amount: -amount,
    bookingDate: `2026-03-${String(day).padStart(2, '0')}`,
    counterpartyName: party,
    description: `${party} subscription`,
  });
}

/** The answer a bank line's waiting draft was made from, or null without one. */
async function answerOf(bankLineId: string): Promise<string | null> {
  const rows = await db()
    .select({ origin: financeProposals.origin, status: financeProposals.status })
    .from(financeProposals)
    .where(eq(financeProposals.bankLineId, bankLineId));
  const draft = rows.find((r) => r.status === 'draft');
  return (draft?.origin as { answer?: string } | null)?.answer ?? null;
}

const payment = (bankLineId: string, answer: string) => ({
  kind: 'payment',
  bankLineId,
  answer: { answer },
});

beforeAll(async () => {
  await kit.init();
  const created = await kit.apiCall(
    'finance.administrationsCreate',
    { body: kit.adminBody('Answers Biz') },
    MINOR,
  );
  biz = created.administration.id;
  const account = await kit.apiCall(
    'finance.bankAccountsUpsert',
    {
      params: { administrationId: biz },
      body: { iban: 'NL76INGB0007770001', name: 'Checking', currency: 'EUR', accountCode: '1100' },
    },
    MINOR,
  );
  bank = account.bankAccount.id;
});

describe('what the assistant reads', () => {
  it('reads what waits by kind, payments grouped by who was paid with every one of them by id', async () => {
    const lines = [await paid(TELECOM, 6000), await paid(TELECOM, 6000), await paid(TELECOM, 6500)];
    const read = await call(await kit.ownerTurn(), 'finance_todo_digest', { administrationId: biz });
    expect(read.isError, read.text).toBe(false);
    const group = read.body.payments.groups.find((g: { party: string }) => g.party === TELECOM);
    expect(group).toMatchObject({ count: 3, total: -18500, direction: 'out', administrationId: biz });
    expect(group.bankLineIds).toEqual(expect.arrayContaining(lines));
    expect(read.body.payments.waiting).toBeGreaterThanOrEqual(3);
  });

  it('reads where the money stands per business, by name', async () => {
    const read = await call(await kit.ownerTurn(), 'finance_money_summary', {});
    expect(read.isError, read.text).toBe(false);
    const mine = read.body.businesses.find((b: { name: string }) => b.name === 'Answers Biz');
    expect(mine.figures.administrationId).toBe(biz);
    expect(read.body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('saving the owner’s answers', () => {
  it('saves them at once as the owner’s own taps, with no card', async () => {
    const a = await paid(TELECOM, 4000);
    const b = await paid(TELECOM, 5000);
    const c = await paid(OFFICE, 2500);
    const before = await db().select({ id: approvals.id }).from(approvals);
    const done = saved(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [payment(a, 'for_accountant'), payment(b, 'for_accountant'), payment(c, 'current_account')],
      }),
    );
    expect(done).toMatchObject({ done: 3, refused: [] });
    expect([await answerOf(a), await answerOf(b), await answerOf(c)]).toEqual([
      'for_accountant',
      'for_accountant',
      'current_account',
    ]);
    expect(await db().select({ id: approvals.id }).from(approvals)).toHaveLength(before.length);
  });

  it('saves many in one call', async () => {
    const lines: string[] = [];
    for (let i = 0; i < 40; i++)
      lines.push(
        await kit.seedBankLine({
          adminId: biz,
          bankAccountId: bank,
          amount: -7_636,
          bookingDate: addDays('2026-06-01', i),
          counterpartyName: 'Voorbeeld Hosting B.V.',
          description: 'Hosting',
        }),
      );
    const done = saved(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: lines.map((id) => payment(id, 'for_accountant')),
      }),
    );
    expect(done.done).toBe(40);
    expect(await answerOf(lines[39] as string)).toBe('for_accountant');
  });

  it('refuses a call with an item twice, one that doesn’t wait or one to pair, naming each, and saves nothing', async () => {
    const line = await paid(OFFICE, 1300);
    const billed = await paid(TELECOM, 2_420);
    await kit.seedDossier({
      adminId: biz,
      issueDate: '2026-02-20',
      invoiceNumber: 'INV-TEL-ANS',
      net: 2_000,
      vat: 420,
      vatRate: '21',
      supplierName: TELECOM,
    });
    const refused = await call(await kit.ownerTurn(), 'finance_propose_answers', {
      answers: [
        payment(line, 'for_accountant'),
        payment(line, 'current_account'),
        payment(newId('financeBankLine'), 'for_accountant'),
        { kind: 'payment', bankLineId: billed, answer: { answer: 'receipt_lost', accountCode: '4210' } },
      ],
    });
    expect(refused.isError).toBe(true);
    const problems = refused.body.error.details.problems as { at: number; code: string }[];
    expect(problems.map((p) => [p.at, p.code])).toEqual([
      [1, 'twice'],
      [2, 'gone'],
      [3, 'document_fits'],
    ]);
    expect(refused.text).toContain('answer 2');
    expect(await answerOf(line)).toBeNull();
  });

  it('says why the payroll answer can’t be used, and what to give instead', async () => {
    // No payroll runs in Whombat for this business: its accountant books the salaries.
    day += 1;
    const salary = await kit.seedBankLine({
      adminId: biz,
      bankAccountId: bank,
      amount: -320_000,
      bookingDate: `2026-03-${String(day).padStart(2, '0')}`,
      counterpartyName: 'Sam Jansen',
      counterpartyIban: 'NL20INGB0001234567',
      description: 'Salaris Februari 2026',
    });
    const payroll = (bankLineId: string, part: string, period: string) => ({
      kind: 'payment',
      bankLineId,
      answer: { answer: 'payroll', part, period },
    });
    const noRun = await call(await kit.ownerTurn(), 'finance_propose_answers', {
      answers: [payroll(salary, 'net_salary', '2026-02')],
    });
    expect(noRun.isError).toBe(true);
    const [why] = noRun.body.error.details.problems as { code: string; reason: string }[];
    expect(why?.code).toBe('payroll_no_run');
    expect(why?.reason).toContain('for_accountant');

    // A business that runs its payroll here: May's run booked a little payroll tax and no salaries.
    const created = await kit.apiCall(
      'finance.administrationsCreate',
      { body: kit.adminBody('Runs Payroll Biz') },
      MINOR,
    );
    const runs = created.administration.id as string;
    const account = await kit.apiCall(
      'finance.bankAccountsUpsert',
      {
        params: { administrationId: runs },
        body: { iban: 'NL49INGB0007770002', name: 'Checking', currency: 'EUR', accountCode: '1100' },
      },
      MINOR,
    );
    const run = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: runs,
      kind: 'payroll',
      entryDate: '2026-05-31',
      description: 'Payroll run 2026-05',
      lines: [
        proposalLine('4000', 10_000, { description: 'Wages', vatCode: 'none' }),
        proposalLine('1760', -10_000, { description: 'Payroll tax', vatCode: 'none' }),
      ],
    });
    if (run.status !== 'ok') throw new Error(run.status);
    const booked = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: run.result.id,
      expectedVersion: run.result.version,
      idempotencyKey: kit.key(),
    });
    expect(booked.status).toBe('ok');
    const line = (amount: number, bookingDate: string, description: string, party: string) =>
      kit.seedBankLine({
        adminId: runs,
        bankAccountId: account.bankAccount.id as string,
        amount,
        bookingDate,
        counterpartyName: party,
        description,
      });
    const june = await line(-320_000, '2026-06-25', 'Salaris Juni 2026', 'Sam Jansen');
    const more = await line(-186_420, '2026-06-09', 'Loonheffing mei', 'Voorbeeld Salarisdienst');
    const refused = await call(await kit.ownerTurn(), 'finance_propose_answers', {
      answers: [payroll(june, 'net_salary', '2026-06'), payroll(more, 'payroll_tax', '2026-05')],
    });
    expect(refused.isError).toBe(true);
    const codes = (refused.body.error.details.problems as { code: string }[]).map((p) => p.code);
    expect(codes).toEqual(['payroll_run_first', 'payroll_more_than_run']);
  });

  it('is only for a turn the owner’s own message started', async () => {
    const line = await paid(OFFICE, 1400);
    const posted = await t.commit(IDS.mara, sendMessage, { conversationId: IDS.general, text: 'Any news?' });
    if (posted.status !== 'ok') throw new Error(posted.status);
    const general = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.general, {
      trigger: 'mention',
      messageId: posted.result.id,
    });
    // In the owner's own Chat, but woken by a card's yes rather than by what the owner said.
    const said = await t.commit(IDS.mara, sendMessage, { conversationId: IDS.dmDusty, text: 'Thanks' });
    if (said.status !== 'ok') throw new Error(said.status);
    const woken = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
      trigger: 'approval_granted',
      messageId: said.result.id,
    });
    const ask = (dispatchId: string) =>
      call({ dispatchId, agentId: IDS.dusty, burrowId: t.burrowId }, 'finance_propose_answers', {
        answers: [payment(line, 'for_accountant')],
      });
    // Outside the owner's Chat, Finance's tools aren't there at all.
    expect((await ask(general.dispatchId)).isError).toBe(true);
    const refused = await ask(woken.dispatchId);
    // Woken by the yes, Finance is served, and saving is what refuses.
    expect(refused.body.error, refused.text).toMatchObject({
      details: { code: 'owner_only' },
      message: ANSWERS_ONLY_FROM_OWNER,
    });
    expect(await answerOf(line)).toBeNull();
  });
});

describe('other answers', () => {
  it('chooses a supplier’s category and puts a setup question off, each through the owner’s own command', async () => {
    const made = await kit.apiCall(
      'finance.administrationsCreate',
      {
        body: kit.adminBody('Supplier Biz', {
          vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }],
        }),
      },
      MINOR,
    );
    const admin = made.administration.id as string;
    const cloud = await kit.seedParty(admin, 'Example Cloud Ltd', { country: 'IE', vatId: 'IE0000000AB' });
    for (const n of [1, 2]) {
      const dossier = await kit.seedDossier({
        adminId: admin,
        counterpartyId: cloud,
        issueDate: `2026-05-0${n}`,
        invoiceNumber: `IE-${n}`,
        net: 10000,
        vat: 0,
        vatRate: '0',
        supplierName: 'Example Cloud Ltd',
        supplierVatId: 'IE0000000AB',
        lineDescription: n === 2 ? 'Cloud storage, May' : 'Cloud storage, April',
      });
      await kit.draftForDossier(dossier);
    }
    // A bank account without any statement: To do's setup list asks for its statements.
    const savings = await kit.apiCall(
      'finance.bankAccountsUpsert',
      {
        params: { administrationId: admin },
        body: { iban: 'NL20INGB0001234567', name: 'Savings', currency: 'EUR', accountCode: '1100' },
      },
      MINOR,
    );
    const read = await call(await kit.ownerTurn(), 'finance_todo_digest', { administrationId: admin });
    const card = read.body.suppliers.cards.find(
      (c: { counterpartyId: string }) => c.counterpartyId === cloud,
    );
    // The card names its invoices and what the newest says it is for, read from what Finance read on them.
    expect(card).toMatchObject({ about: 'Cloud storage, May' });
    expect(card.samples.map((s: { invoiceNumber: string }) => s.invoiceNumber)).toEqual(['IE-1', 'IE-2']);
    // Where the owner keeps the books, the assistant reads that a supplier's for_accountant is theirs to decide later.
    const ownBooks = async () =>
      (await call(await kit.ownerTurn(), 'finance_todo_digest', { administrationId: admin })).body.suppliers
        .cards[0]?.ownBooks;
    expect(await ownBooks()).toBeUndefined();
    const setFiler = (officialFiler: 'whombat' | 'accountant') =>
      db().update(financeAdministrations).set({ officialFiler }).where(eq(financeAdministrations.id, admin));
    await setFiler('whombat');
    expect(await ownBooks()).toBe(true);
    await setFiler('accountant');
    const fact = read.body.setup.find((f: { kind: string }) => f.kind === 'no_statements');
    expect(fact?.key).toContain(savings.bankAccount.id);

    const done = saved(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [
          { kind: 'supplier', administrationId: admin, counterpartyId: cloud, choice: 'software' },
          { kind: 'setup_later', administrationId: admin, key: fact.key },
        ],
      }),
    );
    expect(done).toMatchObject({ done: 2, refused: [] });
    const [party] = await db()
      .select()
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, cloud));
    expect(party?.supplierChoice[admin]?.choice).toBe('software');
    const [later] = await db()
      .select()
      .from(financeSetupDismissals)
      .where(and(eq(financeSetupDismissals.adminId, admin), eq(financeSetupDismissals.key, fact.key)));
    expect(later?.until).not.toBeNull();
    expect(later?.dismissedBy).toBe(IDS.dusty);
  });

  it('takes out as private the invoices of a supplier waiting now', async () => {
    const made = await kit.apiCall(
      'finance.administrationsCreate',
      {
        body: kit.adminBody('Private Biz', {
          vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }],
        }),
      },
      MINOR,
    );
    const admin = made.administration.id as string;
    const shop = 'Voorbeeld Supermarkt B.V.';
    const party = await kit.seedParty(admin, shop);
    const invoice = async (n: number) => {
      const id = await kit.seedDossier({
        adminId: admin,
        counterpartyId: party,
        issueDate: `2026-06-0${n}`,
        invoiceNumber: `SM-${n}`,
        net: 1000,
        vat: 90,
        vatRate: '9',
        supplierName: shop,
      });
      await kit.draftForDossier(id);
      return id;
    };
    const waiting = [await invoice(1), await invoice(2)];
    saved(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [{ kind: 'supplier', administrationId: admin, counterpartyId: party, choice: 'private' }],
      }),
    );
    const rows = await db()
      .select({
        id: financeDossiers.id,
        adminId: financeDossiers.adminId,
        privateAt: financeDossiers.privateAt,
      })
      .from(financeDossiers)
      .where(eq(financeDossiers.counterpartyId, party));
    for (const id of waiting)
      expect(rows.find((r) => r.id === id)).toMatchObject({ adminId: null, privateAt: expect.any(Date) });
  });

  it('saves a group’s business, leaves an answer its own command refuses as it was and saves the rest', async () => {
    const made = await kit.apiCall(
      'finance.administrationsCreate',
      { body: kit.adminBody('Stale Biz') },
      MINOR,
    );
    const admin = made.administration.id as string;
    await kit.apiCall(
      'finance.bankAccountsUpsert',
      {
        params: { administrationId: admin },
        body: { iban: 'NL69INGB0123456789', name: 'Spaar', currency: 'EUR', accountCode: '1100' },
      },
      MINOR,
    );
    const supplier = 'Voorbeeld Drukkerij B.V.';
    const party = await kit.seedParty(admin, supplier);
    const waiting = async (n: number) => {
      const id = newId('financeDossier');
      const at = new Date(Date.UTC(2026, 6, 1) + n * 1000);
      await db()
        .insert(financeDossiers)
        .values({
          id,
          burrowId: TEST_BURROW_ID,
          adminId: null,
          kind: 'purchase_invoice',
          status: 'needs_review',
          fields: {
            ...emptyInvoiceFields(),
            documentType: 'invoice',
            currency: 'EUR',
            issueDate: '2026-07-01',
            invoiceNumber: `DR-${n}`,
            supplier: { ...emptyInvoiceFields().supplier, name: supplier },
            lines: [
              { description: ' ', quantity: null, net: 2_000 + n, rate: '0' },
              { description: `Folders, batch ${n}`, quantity: null, net: 0, rate: '0' },
            ],
            totalNet: 2_000 + n,
            totalVat: 0,
            totalGross: 2_000 + n,
            amountDue: 2_000 + n,
          },
          counterpartyId: party,
          checks: [{ id: 'sums', ok: true, fields: [] }],
          routing: { decision: 'ask', rule: null, evidence: [], candidates: [], reason: 'no_evidence' },
          createdAt: at,
          updatedAt: at,
        });
      await db()
        .insert(financeQuestions)
        .values({
          id: newId('financeQuestion'),
          burrowId: TEST_BURROW_ID,
          dossierId: id,
          adminId: null,
          reason: 'choose_administration',
          status: 'open',
          dossierVersion: 1,
          createdAt: at,
        });
      return id;
    };
    const [first, second] = [await waiting(1), await waiting(2)];
    const read = await call(await kit.ownerTurn(), 'finance_todo_digest', {});
    const group = read.body.whichBusiness.groups.find((g: { name: string | null }) => g.name === supplier);
    expect(group).toMatchObject({ waiting: 2, suppliers: [{ name: supplier, count: 2 }] });
    expect(group.documents.map((d: { dossierId: string; about: string }) => [d.dossierId, d.about])).toEqual([
      [first, 'Folders, batch 1'],
      [second, 'Folders, batch 2'],
    ]);
    const setup = await call(await kit.ownerTurn(), 'finance_todo_digest', { administrationId: admin });
    const fact = setup.body.setup.find((f: { kind: string }) => f.kind === 'no_statements');
    expect(fact).toBeDefined();
    // The group's answer takes both documents; the second answer, for one of them alone, then finds it answered and is
    // left as it was, named, while the rest stay saved.
    const done = saved(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [
          {
            kind: 'business_group',
            by: group.by,
            key: group.key,
            answer: { to: 'business', administrationId: admin },
          },
          { kind: 'business', dossierId: first, administrationId: admin },
          { kind: 'setup_later', administrationId: admin, key: fact.key },
        ],
      }),
    );
    expect(done.done).toBe(2);
    expect(done.refused.map((r) => r.at)).toEqual([1]);
    for (const id of [first, second]) {
      const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, id));
      expect(row?.adminId).toBe(admin);
    }
    const [later] = await db()
      .select()
      .from(financeSetupDismissals)
      .where(and(eq(financeSetupDismissals.adminId, admin), eq(financeSetupDismissals.key, fact.key)));
    expect(later?.until).not.toBeNull();
  });
});

describe('a file from Chat', () => {
  /** A turn woken by the owner's message with a picture on it, and the picture's id. */
  async function turnWithPicture(from: string = IDS.mara) {
    const posted = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'Here’s a receipt',
    });
    if (posted.status !== 'ok') throw new Error(posted.status);
    const { cookie } = await sessionFor(t.services, IDS.mara);
    const picture = await upload(t.api, { cookie }, IDS.dmDusty, 'receipt.png', makePng(9, 7), 'image/png');
    await db()
      .update(attachments)
      .set({ messageId: posted.result.id, uploadedById: from })
      .where(eq(attachments.id, picture.id));
    const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
      trigger: 'dm',
      messageId: posted.result.id,
    });
    return { auth: { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId }, attachmentId: picture.id };
  }

  it('goes into Finance as the owner’s own upload, a photo as a receipt, once', async () => {
    const { auth, attachmentId } = await turnWithPicture();
    // The owner has more than one business here, so the receipt isn't placed in the one the assistant named: placing
    // it is the owner's choice.
    const businesses = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, auth.burrowId));
    expect(businesses.length).toBeGreaterThan(1);
    const added = await call(auth, 'finance_add_document', { attachmentId, administrationId: biz });
    expect(added.isError, added.text).toBe(false);
    expect(added.body).toMatchObject({ status: 'ok', added: 'new', as: 'receipt', waitsForBusiness: true });
    const [row] = await db()
      .select()
      .from(financeUploads)
      .where(and(eq(financeUploads.personId, IDS.mara), eq(financeUploads.purpose, 'receipt')));
    expect(row).toMatchObject({ status: 'stored', adminId: null });
    const sources = await db()
      .select()
      .from(financeDocumentSources)
      .where(eq(financeDocumentSources.documentId, row?.documentId ?? ''));
    expect(sources.map((s) => s.source)).toEqual(['upload']);

    const again = await call(auth, 'finance_add_document', { attachmentId, administrationId: biz });
    expect(again.body).toMatchObject({ status: 'ok', added: 'already_there' });
  });

  it('keeps the business the owner named for an invoice as its hint', async () => {
    const { auth, attachmentId } = await turnWithPicture();
    const added = await call(auth, 'finance_add_document', {
      attachmentId,
      administrationId: biz,
      as: 'document',
    });
    expect(added.body).toMatchObject({ status: 'ok', as: 'document', waitsForBusiness: false });
    const [row] = await db()
      .select()
      .from(financeUploads)
      .where(and(eq(financeUploads.personId, IDS.mara), eq(financeUploads.purpose, 'dossier')));
    expect(row?.adminId).toBe(biz);
  });

  it('takes only a file the owner sent', async () => {
    const { auth, attachmentId } = await turnWithPicture(IDS.dusty);
    const refused = await call(auth, 'finance_add_document', { attachmentId });
    expect(refused.isError).toBe(true);
  });
});

describe('a thread started from To do with a business and a VAT period picked', () => {
  const PARTY = 'Voorbeeld Hosting B.V.';
  const Q1 = '2026-Q1';

  /** The owner asks from To do with the selection; the assistant's turn on that first message. */
  async function scopedTurn(scope: Record<string, string>): Promise<{ auth: AgentAuth; root: string }> {
    const started = await t.commit(IDS.mara, startChat, {
      text: 'Can you go through my To do with me?',
      finance: { scope, label: 'Answers Biz · Q1 2026' },
    });
    if (started.status !== 'ok') throw new Error(started.status);
    const root = started.result.messageId;
    const { dispatchId } = await agentTokenFor(
      t.services,
      t.burrowId,
      IDS.dusty,
      started.result.conversationId,
      {
        trigger: 'dm',
        messageId: root,
        threadRootId: root,
      },
    );
    return { auth: { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId }, root };
  }

  it('keeps the digest, its questions and the answers to that business and period', async () => {
    const inside = await kit.seedBankLine({
      adminId: biz,
      bankAccountId: bank,
      amount: -4_200,
      bookingDate: '2026-02-11',
      counterpartyName: PARTY,
      description: `${PARTY} hosting`,
    });
    const outside = await kit.seedBankLine({
      adminId: biz,
      bankAccountId: bank,
      amount: -4_300,
      bookingDate: '2026-05-11',
      counterpartyName: PARTY,
      description: `${PARTY} hosting`,
    });
    const { auth, root } = await scopedTurn({ administrationId: biz, period: Q1 });
    const [first] = await db().select().from(messages).where(eq(messages.id, root));
    expect(first?.finance).toBe(true);
    expect(first?.card).toMatchObject({ kind: 'pill', financeScope: { administrationId: biz, period: Q1 } });

    const digest = await call(auth, 'finance_todo_digest', {});
    expect(digest.isError, digest.text).toBe(false);
    expect(digest.body.scope).toMatchObject({ administrationId: biz, period: Q1, thread: true });
    expect(digest.body.readiness).toMatchObject({ period: Q1, ready: false });
    expect(digest.body.setup).toEqual([]);
    const lines = (digest.body.payments.groups as { bankLineIds: string[] }[]).flatMap((g) => g.bankLineIds);
    expect(lines).toContain(inside);
    expect(lines).not.toContain(outside);
    // Every question card it names asks one row: nothing that gathers other periods.
    for (const g of digest.body.payments.groups as { card: string | null }[])
      expect(g.card === null || !g.card.startsWith('payment_group:')).toBe(true);

    const elsewhere = await call(auth, 'finance_todo_digest', { period: '2026-Q2' });
    expect(elsewhere.isError).toBe(true);

    const refused = await call(auth, 'finance_propose_answers', {
      answers: [payment(outside, 'for_accountant')],
    });
    expect(refused.isError).toBe(true);
    expect(await answerOf(outside)).toBeNull();

    const shown = await call(auth, 'finance_show_question', {
      entry: `b:${outside}`,
      question: 'What was this?',
    });
    expect(shown.isError).toBe(true);

    const done = saved(
      await call(auth, 'finance_propose_answers', { answers: [payment(inside, 'for_accountant')] }),
    );
    expect(done.done).toBe(1);
    expect(await answerOf(inside)).toBe('for_accountant');
  });

  it('starts only for one of the box’s own businesses', async () => {
    await expect(
      t.commit(IDS.mara, startChat, {
        text: 'Can you go through my To do with me?',
        finance: { scope: { administrationId: newId('financeAdministration') }, label: 'Elsewhere' },
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});
