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
import { approvalLiveActivity, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { and, asc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../../auth/agent-tokens';
import { decideApproval } from '../../commands/approvals';
import { sendMessage } from '../../commands/messages';
import {
  approvals,
  financeAccounts,
  financeAdministrations,
  financeDossiers,
  financeProposals,
} from '../../db/schema/index';
import { callTool } from '../../mcp/server';
import { toApproval } from '../../read/work';
import { IDS } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { agentTokenFor } from '../../test/tokens';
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
  // biome-ignore lint/suspicious/noExplicitAny: a tool's answer, read by the test
  return { isError: res.isError === true, body: (res.structuredContent ?? {}) as any };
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
