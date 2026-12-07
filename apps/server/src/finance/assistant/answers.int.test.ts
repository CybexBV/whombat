/**
 * The assistant takes To do's questions off the owner's hands (docs/architecture/finance.md, “The assistant”): it reads
 * what waits in To do, payments grouped by who was paid, and where the money stands; many answers go on one card that
 * groups them by answer and lists every item once, and nothing changes before the owner's yes; on the yes each is used
 * through the owner's own command, one that changed since (a payment whose invoice came in meanwhile among them) is left
 * as it was and named to the assistant, and the rest go on; a no changes nothing; a call naming an item twice or one that doesn't wait is refused naming each; only the
 * owner's own turn may ask; *Private* for a supplier takes out only the invoices the card counted; a group answered in
 * part says how many of its documents were left, and a setup question the owner put off since stays as they left it,
 * and one solved since is left as already handled (a card that used nothing says it didn't happen in one plain line);
 * a card carries only as many answers as it shows in full, and the assistant hears how many fit; the payroll answer
 * that can't be used says why and what to give instead (no payroll in Whombat: the accountant's; else that month's run
 * first); and a file the owner sent in Chat goes into Finance as their own
 * upload.
 * Needs Postgres: bank lines, drafts, approvals, uploads and the savepoint each answer runs in are real rows.
 */
import { newId } from '@whombat/core';
import { addDays, emptyInvoiceFields, proposalLine } from '@whombat/core/finance';
import { FINANCE_ASSISTANT_HELP_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { grantedResultOf } from '../../approvals/granted-result';
import type { AgentAuth } from '../../auth/agent-tokens';
import { decideApproval } from '../../commands/approvals';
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
} from '../../db/schema/index';
import { callTool } from '../../mcp/server';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { makePng, upload } from '../../test/files';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { agentTokenFor, sessionFor } from '../../test/tokens';
import { financeApproveProposal, financeCreateProposal } from '../commands/booking';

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

async function cardOf(asked: Awaited<ReturnType<typeof call>>) {
  expect(asked.body.status, asked.text).toBe('pending_approval');
  const [card] = await db().select().from(approvals).where(eq(approvals.id, asked.body.approvalId));
  if (!card) throw new Error('no card');
  return card;
}

async function decide(card: { id: string; number: number }, decision: 'approve' | 'decline') {
  const res = await t.commit(IDS.mara, decideApproval, { number: card.number, decision });
  expect(res.status).toBe('ok');
  await t.services.background.settle();
  const [done] = await db().select().from(approvals).where(eq(approvals.id, card.id));
  return done?.execution;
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

describe('one card for many answers', () => {
  it('groups them by answer, lists every item once, changes nothing before the yes and uses each on it', async () => {
    const a = await paid(TELECOM, 4000);
    const b = await paid(TELECOM, 5000);
    const c = await paid(OFFICE, 2500);
    const card = await cardOf(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [payment(a, 'for_accountant'), payment(b, 'for_accountant'), payment(c, 'current_account')],
      }),
    );
    // One line for the two to the same party with their total and each of the two in it, and the one alone in its
    // group as itself (its amount, not a count of one).
    const telecom = card.whatHappens.filter((l) => l.includes(TELECOM));
    expect(telecom).toHaveLength(1);
    expect(telecom[0]).toMatch(/^2 /);
    for (const amount of ['90,00', '40,00', '50,00']) expect(telecom[0]).toContain(amount);
    const office = card.whatHappens.filter((l) => l.includes(OFFICE));
    expect(office).toHaveLength(1);
    expect(office[0]).toContain('25,00');
    // The card names neither amounts nor names in its question, as every Finance card.
    expect(card.question).not.toMatch(/Voorbeeld|90/);

    for (const id of [a, b, c]) expect(await answerOf(id)).toBeNull();
    expect((await decide(card, 'approve'))?.state).toBe('succeeded');
    expect([await answerOf(a), await answerOf(b), await answerOf(c)]).toEqual([
      'for_accountant',
      'for_accountant',
      'current_account',
    ]);
    // The assistant is woken with what was used.
    const result = await grantedResultOf(db(), t.services.custody, card.id);
    expect(result?.text).toMatch(/3/);
  });

  it('leaves one that changed since as it was, names it to the assistant, and uses the rest', async () => {
    const first = await paid(TELECOM, 7000);
    const second = await paid(TELECOM, 7100);
    const card = await cardOf(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [payment(first, 'for_accountant'), payment(second, 'for_accountant')],
      }),
    );
    // The owner answers the first one on To do themselves before saying yes.
    await kit.apiCall(
      'finance.bankAnswer',
      { params: { bankLineId: first }, body: { answer: 'current_account', expectedDraft: null } },
      MINOR,
    );
    expect((await decide(card, 'approve'))?.state).toBe('succeeded');
    expect(await answerOf(first)).toBe('current_account');
    expect(await answerOf(second)).toBe('for_accountant');
    const result = await grantedResultOf(db(), t.services.custody, card.id);
    expect(result?.text).toContain(TELECOM);
    expect(result?.text).toContain('70,00');
  });

  it('leaves a payment whose invoice came in while the card waited to be paired, and uses the rest', async () => {
    const billed = await paid(TELECOM, 2_420);
    const other = await paid(OFFICE, 1_600);
    const cost = (bankLineId: string) => ({
      kind: 'payment',
      bankLineId,
      answer: { answer: 'receipt_lost', accountCode: '4210' },
    });
    const card = await cardOf(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [cost(billed), payment(other, 'for_accountant')],
      }),
    );
    // While the card waits, the payment's invoice comes in: the payment is the invoice's now, not a cost of its own.
    await kit.seedDossier({
      adminId: biz,
      issueDate: '2026-02-20',
      invoiceNumber: 'INV-TEL-ANS',
      net: 2_000,
      vat: 420,
      vatRate: '21',
      supplierName: TELECOM,
    });
    expect((await decide(card, 'approve'))?.state).toBe('succeeded');
    expect(await answerOf(billed)).toBeNull();
    expect(await answerOf(other)).toBe('for_accountant');
    const result = await grantedResultOf(db(), t.services.custody, card.id);
    expect(result?.text).toContain('24,20');
    // Asked again, the box puts it on no card: the owner pairs it in Finance.
    const again = await call(await kit.ownerTurn(), 'finance_propose_answers', { answers: [cost(billed)] });
    expect(again.isError).toBe(true);
    expect(again.body.error.details.problems).toMatchObject([{ at: 0, code: 'document_fits' }]);
  });

  it('carries only what it shows in full, and tells the assistant how many fit', async () => {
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
    const before = await db().select({ id: approvals.id }).from(approvals);
    const all = lines.map((id) => payment(id, 'for_accountant'));
    const refused = await call(await kit.ownerTurn(), 'finance_propose_answers', { answers: all });
    expect(refused.isError).toBe(true);
    const fits = refused.body.error.details.fits as number;
    expect(fits).toBeGreaterThan(1);
    expect(fits).toBeLessThan(40);
    expect(refused.text).toContain(`1 to ${fits}`);
    expect(await db().select({ id: approvals.id }).from(approvals)).toHaveLength(before.length);
    // That many go on one card, each of them in its lines, which every app shows.
    const card = await cardOf(
      await call(await kit.ownerTurn(), 'finance_propose_answers', { answers: all.slice(0, fits) }),
    );
    expect(card.whatHappens.join(' ').split('76,36').length - 1).toBe(fits);
    expect(card.explainer).not.toContain('76,36');
  });

  it('changes nothing on a no', async () => {
    const line = await paid(OFFICE, 1200);
    const card = await cardOf(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [payment(line, 'for_accountant')],
      }),
    );
    await decide(card, 'decline');
    expect(await answerOf(line)).toBeNull();
  });

  it('refuses a call with an item twice or one that doesn’t wait, naming each, and makes no card', async () => {
    const line = await paid(OFFICE, 1300);
    const before = await db().select({ id: approvals.id }).from(approvals);
    const refused = await call(await kit.ownerTurn(), 'finance_propose_answers', {
      answers: [
        payment(line, 'for_accountant'),
        payment(line, 'current_account'),
        payment(newId('financeBankLine'), 'for_accountant'),
      ],
    });
    expect(refused.isError).toBe(true);
    expect(refused.body.error.details, refused.text).toBeDefined();
    const problems = refused.body.error.details.problems as { at: number; code: string }[];
    expect(problems.map((p) => [p.at, p.code])).toEqual([
      [1, 'twice'],
      [2, 'gone'],
    ]);
    expect(refused.text).toContain('answer 2');
    expect(await db().select({ id: approvals.id }).from(approvals)).toHaveLength(before.length);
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

  it('is only for the owner’s own turn', async () => {
    const line = await paid(OFFICE, 1400);
    const posted = await t.commit(IDS.mara, sendMessage, { conversationId: IDS.general, text: 'Any news?' });
    if (posted.status !== 'ok') throw new Error(posted.status);
    const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.general, {
      trigger: 'mention',
      messageId: posted.result.id,
    });
    const elsewhere = { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
    const refused = await call(elsewhere, 'finance_propose_answers', {
      answers: [payment(line, 'for_accountant')],
    });
    expect(refused.isError).toBe(true);
    expect(await answerOf(line)).toBeNull();
  });
});

describe('other answers on the card', () => {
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
    expect(read.body.suppliers.cards.map((c: { counterpartyId: string }) => c.counterpartyId)).toContain(
      cloud,
    );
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

    const card = await cardOf(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [
          { kind: 'supplier', administrationId: admin, counterpartyId: cloud, choice: 'software' },
          { kind: 'setup_later', administrationId: admin, key: fact.key },
        ],
      }),
    );
    expect(card.whatHappens.some((l) => l.includes('Example Cloud Ltd') && l.includes('Software'))).toBe(
      true,
    );
    expect(card.whatHappens.some((l) => l.includes('Savings'))).toBe(true);
    expect(card.target).toBe('Supplier Biz');

    expect((await decide(card, 'approve'))?.state).toBe('succeeded');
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

  it('takes out as private only the invoices the card counted, never one that came after', async () => {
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
    const shown = [await invoice(1), await invoice(2)];
    const card = await cardOf(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [{ kind: 'supplier', administrationId: admin, counterpartyId: party, choice: 'private' }],
      }),
    );
    // The card says how many leave, from whom, and each of them.
    const line = card.whatHappens.find((l) => l.includes(shop));
    expect(line).toMatch(/^2 /);
    expect(line?.split('10,90').length).toBe(3);

    // Another invoice of the shop's arrives before the yes.
    const later = await invoice(3);
    expect((await decide(card, 'approve'))?.state).toBe('succeeded');
    const rows = await db()
      .select({
        id: financeDossiers.id,
        adminId: financeDossiers.adminId,
        privateAt: financeDossiers.privateAt,
      })
      .from(financeDossiers)
      .where(eq(financeDossiers.counterpartyId, party));
    for (const id of shown)
      expect(rows.find((r) => r.id === id)).toMatchObject({ adminId: null, privateAt: expect.any(Date) });
    expect(rows.find((r) => r.id === later)).toMatchObject({ adminId: admin, privateAt: null });
    expect(await kit.pendingDraftOf(later)).not.toBeNull();
  });

  it('says how many of a group’s documents changed, and leaves a setup question put off since as it was', async () => {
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
    expect(group).toMatchObject({ waiting: 2 });
    const setup = await call(await kit.ownerTurn(), 'finance_todo_digest', { administrationId: admin });
    const fact = setup.body.setup.find((f: { kind: string }) => f.kind === 'no_statements');
    expect(fact).toBeDefined();
    const card = await cardOf(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [
          {
            kind: 'business_group',
            by: group.by,
            key: group.key,
            answer: { to: 'business', administrationId: admin },
          },
          { kind: 'setup_later', administrationId: admin, key: fact.key },
        ],
      }),
    );

    // Each document the group's answer takes is on the card.
    expect(card.whatHappens.join(' ')).toContain('20,01');
    expect(card.whatHappens.join(' ')).toContain('20,02');

    // Before the yes, one document changes and the owner puts the setup question off themselves.
    await db().update(financeDossiers).set({ version: 2 }).where(eq(financeDossiers.id, second));
    await kit.apiCall(
      'finance.setupDismiss',
      { params: { administrationId: admin }, body: { key: fact.key, later: true } },
      MINOR,
    );
    const [ownWait] = await db()
      .select()
      .from(financeSetupDismissals)
      .where(and(eq(financeSetupDismissals.adminId, admin), eq(financeSetupDismissals.key, fact.key)));

    expect((await decide(card, 'approve'))?.state).toBe('succeeded');
    const [one, two] = await Promise.all(
      [first, second].map(async (id) => {
        const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, id));
        return row;
      }),
    );
    expect(one?.adminId).toBe(admin);
    expect(two?.adminId).toBeNull();
    // The owner's own put-off stands as they left it.
    const [after] = await db()
      .select()
      .from(financeSetupDismissals)
      .where(and(eq(financeSetupDismissals.adminId, admin), eq(financeSetupDismissals.key, fact.key)));
    expect(after).toMatchObject({ dismissedBy: IDS.mara, until: ownWait?.until });
    expect(after?.dismissedAt.getTime()).toBe(ownWait?.dismissedAt.getTime());
    // The assistant hears that the group was used in part and that the setup question was left.
    const result = await grantedResultOf(db(), t.services.custody, card.id);
    expect(result?.text).toContain(supplier);
    expect(result?.text).toMatch(/in part/);
    expect(result?.text).toMatch(/put off/);
  });

  it('puts off no setup question that was solved after the card was made, and says the card did nothing', async () => {
    const made = await kit.apiCall(
      'finance.administrationsCreate',
      { body: kit.adminBody('Solved Biz') },
      MINOR,
    );
    const admin = made.administration.id as string;
    const account = await kit.apiCall(
      'finance.bankAccountsUpsert',
      {
        params: { administrationId: admin },
        body: { iban: 'NL02ABNA0123456789', name: 'Zakelijk', currency: 'EUR', accountCode: '1100' },
      },
      MINOR,
    );
    const setup = await call(await kit.ownerTurn(), 'finance_todo_digest', { administrationId: admin });
    const fact = setup.body.setup.find((f: { kind: string }) => f.kind === 'no_statements');
    expect(fact?.key).toContain(account.bankAccount.id);
    const card = await cardOf(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [{ kind: 'setup_later', administrationId: admin, key: fact.key }],
      }),
    );

    // Before the yes, the account's statements come in: the question asks no more.
    await kit.seedBankLine({
      adminId: admin,
      bankAccountId: account.bankAccount.id,
      amount: -1000,
      bookingDate: '2026-05-04',
    });
    const run = await decide(card, 'approve');
    // Nothing was put off: a question that comes back later asks at once.
    const rows = await db()
      .select()
      .from(financeSetupDismissals)
      .where(and(eq(financeSetupDismissals.adminId, admin), eq(financeSetupDismissals.key, fact.key)));
    expect(rows).toHaveLength(0);
    // The card used nothing: it says it didn't happen in one plain line that names who to ask, never the commands'
    // own sentences, which stay the assistant's.
    expect(run?.state).toBe('failed');
    expect(run?.error).toContain('Dusty');
    expect(run?.error).not.toMatch(/already handled/);
  });

  it('asks again when a business the card names was renamed before the yes', async () => {
    const line = await paid(OFFICE, 1500);
    const card = await cardOf(
      await call(await kit.ownerTurn(), 'finance_propose_answers', {
        answers: [payment(line, 'current_account')],
      }),
    );
    await db()
      .update(financeAdministrations)
      .set({ name: 'Answers Biz Renamed' })
      .where(eq(financeAdministrations.id, biz));
    const run = await decide(card, 'approve');
    expect(run?.state).toBe('failed');
    expect(await answerOf(line)).toBeNull();
    await db()
      .update(financeAdministrations)
      .set({ name: 'Answers Biz' })
      .where(eq(financeAdministrations.id, biz));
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
