/**
 * Where the VAT return meets the ICP and KOR release (docs/architecture/finance.md, “VAT return: filed, settled, paid”
 * and “VAT limits”): the settlement a filed return drafts is no sale, so neither the KOR hold nor its €20,000 count takes
 * it. Needs Postgres: each case books, ends KOR, files and approves through the commit pipeline and reads the journal
 * back.
 */
import { randomBytes } from 'node:crypto';
import { FINANCE_ICP_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { sendMessage } from '../../commands/messages';
import { financeAccounts, financeAdministrations, financeProposals } from '../../db/schema/index';
import { callTool } from '../../mcp/server';
import { IDS } from '../../seed/test-world';
import { line, vat, vatFilingKit } from '../../test/finance-vat-filing';
import { useTestServer } from '../../test/harness';
import { agentTokenFor } from '../../test/tokens';

const t = useTestServer({ seed: true });
const kit = vatFilingKit(t);
const { db, post, sale, covered, fileAsComputed } = kit;

beforeAll(() => kit.init());

const call = (
  id: Parameters<typeof kit.apiCall>[0],
  input: Parameters<typeof kit.apiCall>[1],
  // biome-ignore lint/suspicious/noExplicitAny: the kit calls typed finance endpoints by id
): Promise<any> => kit.apiCall(id, input, FINANCE_ICP_MINOR);

const KOR_ALL_YEAR = {
  vatFiling: 'kor',
  vatSchemes: [{ startsOn: '2025-01-01', endsOn: null, scheme: 'kor' }],
};

/** A sale without VAT, on account, as KOR books one. */
const untaxed = (admin: string, day: string, cents: number) =>
  post(admin, day, [line('1300', cents, 0), line('8000', 0, cents, vat('none', cents))]);

async function endKor(admin: string, crossingDay: string) {
  const [row] = await db()
    .select({ version: financeAdministrations.version })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, admin));
  return call('finance.korEnd', {
    params: { administrationId: admin },
    body: { expectedVersion: row?.version, crossingDay },
  });
}

async function proposal(id: string) {
  const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, id));
  if (!row) throw new Error('missing proposal');
  return row;
}

/** The KOR reasons live `look` gives a draft. */
const korReasons = async (id: string) =>
  ((await call('finance.proposalsGet', { params: { proposalId: id } })).proposal.lookReasons ?? []).filter(
    (r: { code: string }) => r.code.startsWith('kor_'),
  );

const book = async (id: string, all = false) => {
  const p = await proposal(id);
  return call('finance.proposalsApprove', {
    params: { proposalId: id },
    body: {
      expectedVersion: p.version,
      idempotencyKey: `kor-${randomBytes(6).toString('hex')}`,
      ...(all ? { bookAll: { pressId: `press_${randomBytes(6).toString('hex')}` } } : {}),
    },
  });
};

/** A turn of the owner's assistant, for its *post* card. */
async function ownerTurn() {
  const posted = await t.commit(IDS.mara, sendMessage, {
    conversationId: IDS.dmDusty,
    text: 'Book the VAT return',
  });
  if (posted.status !== 'ok') throw new Error('sendMessage failed');
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
    trigger: 'dm',
    messageId: posted.result.id,
  });
  return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
}

/** KOR turnover this year as the thresholds report counts it. */
const korCount = async (admin: string) =>
  (
    await call('finance.reportsThresholds', {
      query: { administrationId: admin, year: 2025, quarter: '2025-Q4' },
    })
  ).kor.thisYear as number;

describe('a filed return’s settlement after KOR ended', () => {
  it('is no sale: Book, Book all and the card take it, and the €20,000 count leaves it out', async () => {
    const { admin } = await covered('Kor settlement BV', KOR_ALL_YEAR);
    // The return's rounding on an account the chart keeps among the revenue, as an imported chart may.
    await db()
      .update(financeAccounts)
      .set({ type: 'revenue' })
      .where(and(eq(financeAccounts.adminId, admin), eq(financeAccounts.role, 'rounding')));
    // €19,900 without VAT, then a €200 sale with its VAT passes €20,000 on 3 March: KOR ends from it.
    await untaxed(admin, '2025-02-03', 1_990_000);
    await sale(admin, '2025-03-03', 4_200);
    await endKor(admin, '2025-03-03');

    // €210.50 VAT in each later quarter, filed as €210: 50 cents of each settlement go to rounding.
    await sale(admin, '2025-05-01', 21_050);
    await sale(admin, '2025-08-01', 21_050);
    const counted = await korCount(admin);
    const q2 = await fileAsComputed(admin, '2025-Q2');
    const q3 = await fileAsComputed(admin, '2025-Q3');
    if (!q2 || !q3) throw new Error('no settlement drafted');
    expect((await proposal(q2)).lines).toContainEqual(
      expect.objectContaining({ credit: 50, vatCode: 'none' }),
    );

    expect(await korReasons(q2)).toEqual([]);
    const card = await callTool(t.services, await ownerTurn(), 'finance_post', {
      proposalId: q2,
      expectedVersion: (await proposal(q2)).version,
      decision: 'post',
    });
    expect(card.isError, JSON.stringify(card.content)).toBeFalsy();
    await book(q2);
    await book(q3, true);
    expect((await proposal(q2)).status).toBe('posted');
    expect((await proposal(q3)).status).toBe('posted');
    expect(await korCount(admin)).toBe(counted);
  });
});
