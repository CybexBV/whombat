/**
 * The assistant's Finance cards show the whole change and hold only for it (docs/architecture/finance.md, Assistant):
 * a booking card names a line's amount in another currency and its rate; an accounts card lists every account, new
 * ones with their kind and changed ones from what they are to what they become; a bank account card shows its
 * currency and what a change changes; each changed field has a line of its own, whole however long its names; and a
 * yes to a card whose facts changed since it was asked (an account renamed, a value it changes from) is refused, while
 * a card whose facts are the same posts. A card's question names nothing (a phone shows it outside Chat); its title and
 * lines do.
 * Needs Postgres: turns, approvals, drafts, accounts and the journal are rows, and every change goes through the
 * commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { approvalLiveActivity, FINANCE_TOOL_NAMES, newId } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import { and, asc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../../auth/agent-tokens';
import { decideApproval } from '../../commands/approvals';
import { sendMessage } from '../../commands/messages';
import {
  approvals,
  financeAccounts,
  financeAdministrations,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  financeProposals,
} from '../../db/schema/index';
import { callTool } from '../../mcp/server';
import { toApproval } from '../../read/work';
import { IDS } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { agentTokenFor } from '../../test/tokens';
import { financeCloseOwnAccountQuestions } from '../bank/own-accounts';
import { financeApproveProposal, financeBankPayItem, financeCreateProposal } from '../commands/booking';
import {
  financeCreateAdministration,
  financeSetEnabled,
  financeUpsertAccounts,
  financeUpsertBankAccount,
} from '../commands/settings';

const t = useTestServer({ seed: true });
const CHAT = IDS.dmDusty;
const db = () => t.services.db;

let holding = '';
let expense = '';
let liability = '';
let bank = '';

/** A turn of Dusty's, woken by the owner's message in their Chat. */
async function turn(): Promise<AgentAuth> {
  const res = await t.commit(IDS.mara, sendMessage, { conversationId: CHAT, text: 'Can you do my books?' });
  if (res.status !== 'ok') throw new Error(`not posted: ${res.status}`);
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, CHAT, {
    trigger: 'dm',
    messageId: res.result.id,
  });
  return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
}

async function call(auth: AgentAuth, name: string, args: Record<string, unknown>) {
  const res = await callTool(t.services, auth, name, args);
  const text = res.content.map((c) => ('text' in c ? c.text : '')).join('\n');
  // biome-ignore lint/suspicious/noExplicitAny: a tool's answer, read by the test
  return { isError: res.isError === true, text, body: (res.structuredContent ?? {}) as any };
}

/** The card a tool call asked the owner with. */
async function cardOf(asked: Awaited<ReturnType<typeof call>>) {
  expect(asked.body.status, JSON.stringify(asked.body)).toBe('pending_approval');
  const [card] = await db().select().from(approvals).where(eq(approvals.id, asked.body.approvalId));
  if (!card) throw new Error('no card');
  return card;
}

/** The owner says yes; how the run went. */
async function yes(card: { id: string; number: number }) {
  const res = await t.commit(IDS.mara, decideApproval, { number: card.number, decision: 'approve' });
  expect(res.status).toBe('ok');
  await t.services.background.settle();
  const [done] = await db().select().from(approvals).where(eq(approvals.id, card.id));
  return done?.execution;
}

async function version(): Promise<number> {
  const [row] = await db()
    .select()
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, holding));
  return row?.version ?? 0;
}

/** A draft of the assistant's with these lines, and the card that asks to post it. */
async function askToPost(lines: Record<string, unknown>[]) {
  const mine = await turn();
  const drafted = await call(mine, 'finance_propose', {
    administrationId: holding,
    kind: 'memorial',
    entryDate: '2027-01-30',
    description: 'Office chair',
    lines,
  });
  expect(drafted.isError, JSON.stringify(drafted.body)).toBe(false);
  const proposal = drafted.body.proposal;
  const card = await cardOf(
    await call(mine, 'finance_post', { proposalId: proposal.id, expectedVersion: proposal.version }),
  );
  return { proposal, card };
}

async function draftStatus(id: string) {
  const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, id));
  return row?.status;
}

beforeAll(async () => {
  await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
  const made = await t.commit(IDS.mara, financeCreateAdministration, {
    name: 'Holding',
    legalName: 'Voorbeeld Holding B.V.',
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: null,
    vatId: null,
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
  });
  if (made.status !== 'ok') throw new Error('no administration');
  holding = made.result.id;
  const accounts = await db()
    .select()
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, holding))
    .orderBy(asc(financeAccounts.code));
  expense = accounts.find((a) => a.type === 'expense' && !a.role)?.code ?? '';
  liability = accounts.find((a) => a.type === 'liability' && !a.role)?.code ?? '';
  bank = accounts.find((a) => a.type === 'asset' && a.role === 'bank')?.code ?? '';
  expect([expense, liability, bank].every(Boolean)).toBe(true);
});

describe('a booking card', () => {
  it('names a line’s amount in another currency and the rate it was turned into euros at', async () => {
    const fx = { sourceCurrency: 'USD', sourceAmount: 12000, fxRate: '0.9', fxSource: 'manual' };
    const { card } = await askToPost([
      { accountCode: expense, debit: 10800, ...fx },
      { accountCode: liability, credit: 10800, ...fx },
    ]);
    const line = card.whatHappens.find((l) => l.startsWith(expense));
    expect(line).toContain('USD 120.00');
    expect(line).toContain('0.9');
  });

  it('posts only while it still says what the yes does', async () => {
    const lines = [
      { accountCode: expense, debit: 5000 },
      { accountCode: liability, credit: 5000 },
    ];
    const first = await askToPost(lines);
    // The owner renames the account on the card after it was asked: the draft itself didn't change.
    const [account] = await db()
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, holding), eq(financeAccounts.code, expense)));
    const renamed = await t.commit(IDS.mara, financeUpsertAccounts, {
      administrationId: holding,
      expectedVersion: await version(),
      accounts: [
        {
          code: expense,
          name: 'Furniture',
          type: 'expense',
          rgsCode: account?.rgsCode ?? null,
          defaultVatCode: account?.defaultVatCode ?? null,
          role: null,
          activeFrom: account?.activeFrom ?? null,
          activeUntil: account?.activeUntil ?? null,
        },
      ],
    });
    expect(renamed.status).toBe('ok');
    const refused = await yes(first.card);
    expect(refused?.state, JSON.stringify(refused)).toBe('failed');
    expect(refused?.error).toBeTruthy();
    expect(await draftStatus(first.proposal.id)).toBe('draft');

    // Asked again, the card names the account as it is now, and the yes posts.
    const again = await askToPost(lines);
    expect(again.card.whatHappens.join('\n')).toContain('Furniture');
    expect((await yes(again.card))?.state).toBe('succeeded');
    expect(await draftStatus(again.proposal.id)).toBe('posted');
  });
});

describe('a settings card', () => {
  it('lists every account, new ones with their kind and changed ones from what they are to what they become', async () => {
    const [before] = await db()
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, holding), eq(financeAccounts.code, liability)));
    const added = Array.from({ length: 14 }, (_, i) => ({
      code: String(4600 + i),
      name: `Costs ${i + 1}`,
      type: 'expense',
    }));
    const mine = await turn();
    const card = await cardOf(
      await call(mine, 'finance_settings', {
        setting: {
          change: 'upsert_accounts',
          administrationId: holding,
          expectedVersion: await version(),
          accounts: [...added, { code: liability, name: 'Loans', type: 'liability' }],
        },
      }),
    );
    expect(card.whatHappens).toHaveLength(15);
    const last = card.whatHappens.find((l) => l.startsWith('4613'));
    expect(last).toContain('Costs 14');
    expect(last).toContain('Expense');
    const changed = card.whatHappens.find((l) => l.startsWith(liability));
    expect(changed).toContain(before?.name);
    expect(changed).toContain('→ Loans');
  });

  it('says what a revenue account holds, and keeps it when a later change leaves it out', async () => {
    const ask = async (account: Record<string, unknown>) =>
      cardOf(
        await call(await turn(), 'finance_settings', {
          setting: {
            change: 'upsert_accounts',
            administrationId: holding,
            expectedVersion: await version(),
            accounts: [{ code: '8400', type: 'revenue', ...account }],
          },
        }),
      );
    const kindOf = async () =>
      (
        await db()
          .select({ revenueKind: financeAccounts.revenueKind })
          .from(financeAccounts)
          .where(and(eq(financeAccounts.adminId, holding), eq(financeAccounts.code, '8400')))
      )[0]?.revenueKind;
    const added = await ask({ name: 'Huurontvangsten', revenueKind: 'rent' });
    expect(added.whatHappens.join('\n')).toContain('Rent of property');
    expect((await yes(added))?.state).toBe('succeeded');
    expect(await kindOf()).toBe('rent');
    const renamed = await ask({ name: 'Huur kantoorruimte' });
    expect(renamed.whatHappens.join('\n')).not.toContain('Rent of property');
    expect((await yes(renamed))?.state).toBe('succeeded');
    expect(await kindOf()).toBe('rent');
  });

  it('shows each changed field of an account on its own line however long its names, and holds the yes to all of them', async () => {
    const long = (word: string) =>
      `${word} ${'kantoorkosten en benodigdheden '.repeat(6)}`.trim().slice(0, 150);
    const before = long('Oud');
    const after = long('Nieuw');
    const fields = async () => {
      const [row] = await db()
        .select()
        .from(financeAccounts)
        .where(and(eq(financeAccounts.adminId, holding), eq(financeAccounts.code, expense)));
      if (!row) throw new Error('no account');
      return row;
    };
    const now = await fields();
    const named = await t.commit(IDS.mara, financeUpsertAccounts, {
      administrationId: holding,
      expectedVersion: await version(),
      accounts: [
        {
          code: expense,
          name: before,
          type: 'expense',
          rgsCode: now.rgsCode,
          defaultVatCode: 'nl_high',
          role: null,
          activeFrom: now.activeFrom,
          activeUntil: now.activeUntil,
        },
      ],
    });
    expect(named.status).toBe('ok');
    const ask = async () =>
      cardOf(
        await call(await turn(), 'finance_settings', {
          setting: {
            change: 'upsert_accounts',
            administrationId: holding,
            expectedVersion: await version(),
            accounts: [
              {
                code: expense,
                name: after,
                type: 'expense',
                rgsCode: now.rgsCode,
                defaultVatCode: 'nl_low',
                role: null,
                activeFrom: now.activeFrom,
                activeUntil: now.activeUntil,
              },
            ],
          },
        }),
      );
    const card = await ask();
    // Both changes show, each on a line of its own that an approval keeps whole.
    expect(card.whatHappens.every((l) => l.length <= 280)).toBe(true);
    expect(card.whatHappens.find((l) => l.includes('nl_high → nl_low'))).toBeTruthy();
    expect(card.whatHappens.join(' ')).toContain(`${before} → ${after}`);

    // What the account is now changes where the card's words never showed it in full: the yes doesn't hold.
    await db()
      .update(financeAccounts)
      .set({ defaultVatCode: 'nl_zero' })
      .where(and(eq(financeAccounts.adminId, holding), eq(financeAccounts.code, expense)));
    const refused = await yes(card);
    expect(refused?.state, JSON.stringify(refused)).toBe('failed');
    expect((await fields()).name).toBe(before);

    // Asked again as it is now, the yes changes both.
    const again = await ask();
    expect((await yes(again))?.state).toBe('succeeded');
    expect(await fields()).toMatchObject({ name: after, defaultVatCode: 'nl_low' });
  });

  it('shows a bank account’s currency, and what a change to one changes', async () => {
    const mine = await turn();
    const added = await cardOf(
      await call(mine, 'finance_settings', {
        setting: {
          change: 'upsert_bank_account',
          administrationId: holding,
          bankAccount: { iban: 'NL02RABO0123456789', name: 'Dollars', currency: 'USD', accountCode: bank },
        },
      }),
    );
    expect(added.whatHappens[0]).toContain('USD');
    expect(added.whatHappens[0]).toContain('NL02RABO0123456789');

    const made = await t.commit(IDS.mara, financeUpsertBankAccount, {
      administrationId: holding,
      iban: 'NL91ABNA0417164300',
      name: 'Current',
      currency: 'EUR',
      accountCode: bank,
    });
    if (made.status !== 'ok') throw new Error('no bank account');
    const id = made.result.bankAccount.id;
    const renamed = await cardOf(
      await call(await turn(), 'finance_settings', {
        setting: {
          change: 'upsert_bank_account',
          administrationId: holding,
          bankAccount: { id, iban: 'NL91ABNA0417164300', name: 'Main', currency: 'EUR', accountCode: bank },
        },
      }),
    );
    expect(renamed.whatHappens).toHaveLength(1);
    expect(renamed.whatHappens[0]).toContain('Current');
    expect(renamed.whatHappens[0]).toContain('→ Main');
    expect(renamed.whatHappens[0]).not.toContain('IBAN');
  });
});

describe('a card’s question', () => {
  it('names no business or month, while its title and lines do, so a lock screen built from it shows neither', async () => {
    const dossierId = newId('financeDossier');
    await db()
      .insert(financeDossiers)
      .values({
        id: dossierId,
        burrowId: t.burrowId,
        adminId: null,
        kind: 'purchase_invoice',
        status: 'needs_review',
        fields: { ...emptyInvoiceFields(), documentType: 'invoice', currency: 'EUR' },
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const routed = await cardOf(
      await call(await turn(), 'finance_route', { dossierId, expectedVersion: 1, administrationId: holding }),
    );
    expect(routed.title).toContain('Holding');
    expect(routed.whatHappens.join(' ')).toContain('Holding');
    expect(routed.question).not.toContain('Holding');

    const closing = await cardOf(
      await call(await turn(), 'finance_settings', {
        setting: { change: 'close_month', administrationId: holding, month: '2027-01' },
      }),
    );
    expect(closing.title).toContain('2027-01');
    expect(closing.title).toContain('Holding');
    expect(closing.question).not.toMatch(/2027|Holding/);

    for (const card of [routed, closing]) {
      // An app that shows the question as it is (one installed before this), and one that hides a Finance card's.
      expect(card.question.endsWith('?')).toBe(true);
      const live = approvalLiveActivity(toApproval(card), 'Dusty');
      expect(JSON.stringify(live)).not.toMatch(/2027-01|Holding/);
    }
  });
});

describe('payment guards and live look reasons on assistant cards', () => {
  const seedLine = async (
    bankAccountId: string,
    input: { amount: number; description: string; counterpartyIban: string | null; counterpartyName: string },
  ) => {
    const docId = newId('financeDocument');
    const sha = randomBytes(32).toString('hex');
    const ts = new Date();
    await db()
      .insert(financeDocuments)
      .values({
        id: docId,
        burrowId: t.burrowId,
        sha256: sha,
        size: 16,
        mediaType: 'application/xml',
        originalName: `card-${sha.slice(0, 6)}.xml`,
        path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
        firstSource: 'upload',
        receivedAt: ts,
        createdAt: ts,
        updatedAt: ts,
      });
    const stmtId = newId('financeStatement');
    await db().insert(financeBankStatements).values({
      id: stmtId,
      burrowId: t.burrowId,
      adminId: holding,
      bankAccountId,
      documentId: docId,
      statementRef: stmtId,
      fromDate: '2027-02-01',
      toDate: '2027-02-28',
      openingBalance: 0,
      closingBalance: input.amount,
      currency: 'EUR',
      createdAt: ts,
    });
    const lineId = newId('financeBankLine');
    await db()
      .insert(financeBankLines)
      .values({
        id: lineId,
        burrowId: t.burrowId,
        statementId: stmtId,
        bankAccountId,
        adminId: holding,
        bookingDate: '2027-02-10',
        amount: input.amount,
        currency: 'EUR',
        counterpartyName: input.counterpartyName,
        counterpartyIban: input.counterpartyIban,
        description: input.description,
        lineHash: randomBytes(16).toString('hex'),
        status: 'new',
        createdAt: ts,
        updatedAt: ts,
      });
    return lineId;
  };

  it('refuses a payment whose invoice isn’t in the books yet, refuses own-account item drafts, and marks a card stale when a live look reason appears later', async () => {
    const mainBankRes = await t.commit(IDS.mara, financeUpsertBankAccount, {
      administrationId: holding,
      iban: 'NL44ABNA0123456789',
      name: 'Main Card Bank',
      currency: 'EUR',
      accountCode: bank,
    });
    expect(mainBankRes.status).toBe('ok');
    if (mainBankRes.status !== 'ok') return;
    const mainBankId = mainBankRes.result.bankAccount.id;

    const savingsRes = await t.commit(IDS.mara, financeUpsertBankAccount, {
      administrationId: holding,
      iban: 'NL55INGB0007654321',
      name: 'Savings Card Bank',
      currency: 'EUR',
      accountCode: bank,
    });
    expect(savingsRes.status).toBe('ok');

    const supplierId = newId('financeCounterparty');
    await db()
      .insert(financeCounterparties)
      .values({
        id: supplierId,
        burrowId: t.burrowId,
        name: 'Bakkerij De Vries',
        nameNorm: 'bakkerij de vries',
        country: 'NL',
        ibans: ['NL22RABO0111222333'],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

    // 1. Payment before its invoice: card refuses up front with exact wording, then posts once the invoice is booked.
    const itemRef = itemRefFor(supplierId, '2027-CARD-01') as string;
    const preLine = await seedLine(mainBankId, {
      amount: -8_000,
      description: 'Deposit 2027-CARD-01',
      counterpartyIban: 'NL22RABO0111222333',
      counterpartyName: 'Bakkerij De Vries',
    });
    const mine1 = await turn();
    const depositDraft = await call(mine1, 'finance_propose', {
      administrationId: holding,
      bankLineId: preLine,
      kind: 'bank',
      entryDate: '2027-02-10',
      description: 'Deposit 2027-CARD-01',
      counterpartyId: supplierId,
      invoiceNumber: '2027-CARD-01',
      lines: [
        { accountCode: bank, credit: 8_000, bankLineId: preLine },
        { accountCode: '1600', debit: 8_000, counterpartyId: supplierId, itemRef },
      ],
    });
    expect(depositDraft.isError, JSON.stringify(depositDraft.body)).toBe(false);
    const depositProposal = depositDraft.body.proposal;

    const refusedMissing = await call(mine1, 'finance_post', {
      proposalId: depositProposal.id,
      expectedVersion: depositProposal.version,
    });
    expect(refusedMissing.isError).toBe(true);
    expect(refusedMissing.text).toContain(
      'Its invoice isn’t in the books yet: book it first, and this payment waits for it.',
    );

    // Book the invoice into the journal, then ask again -> card opens and owner's yes posts the payment.
    const invCreated = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      kind: 'purchase',
      entryDate: '2027-02-05',
      description: 'Invoice 2027-CARD-01',
      counterpartyId: supplierId,
      invoiceNumber: '2027-CARD-01',
      lines: [
        {
          accountCode: expense,
          debit: 8_000,
          credit: 0,
          description: 'Goods',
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
        },
        {
          accountCode: '1600',
          debit: 0,
          credit: 8_000,
          description: 'Payable',
          vatCode: null,
          vatRate: null,
          vatBase: null,
          sourceCurrency: null,
          sourceAmount: null,
          fxRate: null,
          fxSource: null,
          counterpartyId: supplierId,
          itemRef,
          documentId: null,
          bankLineId: null,
        },
      ],
    });
    expect(invCreated.status).toBe('ok');
    if (invCreated.status !== 'ok') return;
    expect(
      (
        await t.commit(IDS.mara, financeApproveProposal, {
          proposalId: invCreated.result.id,
          expectedVersion: 1,
          idempotencyKey: `card-inv-${invCreated.result.id}`,
        })
      ).status,
    ).toBe('ok');

    const cardAfterInvoice = await cardOf(
      await call(await turn(), 'finance_post', {
        proposalId: depositProposal.id,
        expectedVersion: depositProposal.version,
      }),
    );
    expect((await yes(cardAfterInvoice))?.state).toBe('succeeded');
    expect(await draftStatus(depositProposal.id)).toBe('posted');

    // 2. Own-account line draft settling an item: refused up front with draft_outdated.
    const inv2Ref = itemRefFor(supplierId, '2027-CARD-02') as string;
    const inv2 = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      kind: 'purchase',
      entryDate: '2027-02-06',
      description: 'Invoice 2027-CARD-02',
      counterpartyId: supplierId,
      invoiceNumber: '2027-CARD-02',
      lines: [
        {
          accountCode: expense,
          debit: 6_000,
          credit: 0,
          description: 'Goods',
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
        },
        {
          accountCode: '1600',
          debit: 0,
          credit: 6_000,
          description: 'Payable',
          vatCode: null,
          vatRate: null,
          vatBase: null,
          sourceCurrency: null,
          sourceAmount: null,
          fxRate: null,
          fxSource: null,
          counterpartyId: supplierId,
          itemRef: inv2Ref,
          documentId: null,
          bankLineId: null,
        },
      ],
    });
    expect(inv2.status).toBe('ok');
    if (inv2.status !== 'ok') return;
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: inv2.result.id,
      expectedVersion: 1,
      idempotencyKey: `card-inv2-${inv2.result.id}`,
    });
    const ownLine = await seedLine(mainBankId, {
      amount: -6_000,
      description: 'Reserve 2027-CARD-02',
      counterpartyIban: 'NL55INGB0007654321',
      counterpartyName: 'Savings Card Bank',
    });
    const ownDraft = await call(await turn(), 'finance_propose', {
      administrationId: holding,
      bankLineId: ownLine,
      kind: 'bank',
      entryDate: '2027-02-10',
      description: 'Own transfer wrongly settling item',
      counterpartyId: supplierId,
      invoiceNumber: '2027-CARD-02',
      lines: [
        { accountCode: bank, credit: 6_000, bankLineId: ownLine },
        { accountCode: '1600', debit: 6_000, counterpartyId: supplierId, itemRef: inv2Ref },
      ],
    });
    expect(ownDraft.isError).toBe(false);
    const ownRefused = await call(await turn(), 'finance_post', {
      proposalId: ownDraft.body.proposal.id,
      expectedVersion: 1,
    });
    expect(ownRefused.isError).toBe(true);
    expect(ownRefused.text).toContain('conflict:');
    expect(ownRefused.text).toContain('Savings Card Bank');

    // 3. Card opens cleanly; then another supplier's IBAN appears matching the bank line -> yes is refused as stale,
    //    and asking again shows the warning in whatHappens and posts on yes.
    const SHARED_NEW_IBAN = 'NL88TRIO0999888777';
    const matchLine = await seedLine(mainBankId, {
      amount: -6_000,
      description: '2027-CARD-02',
      counterpartyIban: SHARED_NEW_IBAN,
      counterpartyName: 'Unknown Sender',
    });
    const matchDraftId = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: matchDraftId,
        burrowId: t.burrowId,
        adminId: holding,
        bankLineId: matchLine,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2027-02-10',
        description: 'Pay 2027-CARD-02',
        counterpartyId: supplierId,
        invoiceNumber: '2027-CARD-02',
        lines: [
          {
            accountCode: bank,
            debit: 0,
            credit: 6_000,
            description: 'Bank',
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
            bankLineId: matchLine,
          },
          {
            accountCode: '1600',
            debit: 6_000,
            credit: 0,
            description: 'Payable',
            vatCode: null,
            vatRate: null,
            vatBase: null,
            sourceCurrency: null,
            sourceAmount: null,
            fxRate: null,
            fxSource: null,
            counterpartyId: supplierId,
            itemRef: inv2Ref,
            documentId: null,
            bankLineId: null,
          },
        ],
        madeBy: 'rule',
        origin: { kind: 'match' },
        edited: false,
        linesBy: 'rule',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    await db()
      .update(financeBankLines)
      .set({ status: 'proposed', proposalId: matchDraftId })
      .where(eq(financeBankLines.id, matchLine));

    const cleanCard = await cardOf(
      await call(await turn(), 'finance_post', { proposalId: matchDraftId, expectedVersion: 1 }),
    );
    expect(cleanCard.whatHappens.join(' ')).not.toContain('belongs to');

    // Another supplier's IBAN appears on the box after the card opened.
    await db()
      .insert(financeCounterparties)
      .values({
        id: newId('financeCounterparty'),
        burrowId: t.burrowId,
        name: 'Koffiehandel Noord',
        nameNorm: 'koffiehandel noord',
        country: 'NL',
        ibans: [SHARED_NEW_IBAN],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

    const staleYes = await yes(cleanCard);
    expect(staleYes?.state, JSON.stringify(staleYes)).toBe('failed');
    expect(await draftStatus(matchDraftId)).toBe('draft');

    // Asked again, the card warns about the other counterparty's IBAN and the owner's yes posts.
    const warnedCard = await cardOf(
      await call(await turn(), 'finance_post', { proposalId: matchDraftId, expectedVersion: 1 }),
    );
    expect(warnedCard.whatHappens.join(' ')).toContain('Koffiehandel Noord');
    expect(warnedCard.whatHappens.join(' ')).toContain('right invoice');
    expect((await yes(warnedCard))?.state).toBe('succeeded');
    expect(await draftStatus(matchDraftId)).toBe('posted');
  });

  it('gives new A1 commands no assistant form', async () => {
    expect(FINANCE_TOOL_NAMES).not.toContain('finance_close_own_account_questions');
    expect(FINANCE_TOOL_NAMES).not.toContain('finance_book_all');
    expect(FINANCE_TOOL_NAMES).not.toContain('finance_bank_pay_item');
    await expect(t.commit(IDS.dusty, financeCloseOwnAccountQuestions, {})).rejects.toMatchObject({
      extra: { details: { code: 'owner_only' } },
    });
    await expect(
      t.commit(IDS.dusty, financeBankPayItem, {
        bankLineId: newId('financeBankLine'),
        itemRef: `${newId('financeCounterparty')}:INV-1`,
        side: 'payable',
        dossierId: null,
        applied: 1000,
        open: 1000,
        replacesDraft: null,
      }),
    ).rejects.toMatchObject({
      extra: { details: { code: 'owner_only' } },
    });
  });
});
