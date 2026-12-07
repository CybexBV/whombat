/**
 * The payment groups' fixture answers as the contracts say: To do's groups, invoice waits and what the rules booked, the
 * Bank tab's hints, the rules and their bookings parse; a group's answer drafts the ticked payments and keeps the rule
 * when asked; *Undo* puts a payment back in To do. Without the switch the rules' endpoints answer with nothing kept.
 */
import { api, endpointUrl } from '@whombat/core/contracts';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { createFinanceFixtures } from './financeFixtures';

const f = api.finance;
const B = { burrow: burrow.slug };

async function call(
  fx: ReturnType<typeof createFinanceFixtures>,
  ep: (typeof f)[keyof typeof f],
  params: Record<string, string> = {},
  query: Record<string, string> = {},
  body?: unknown,
) {
  const url = `http://fixtures.local${endpointUrl(ep as never, { ...B, ...params } as never, query as never)}`;
  const res = await fx.handle(
    new Request(url, {
      method: ep.method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    }),
  );
  if (!res) throw new Error(`not answered: ${ep.id}`);
  return { status: res.status, body: (await res.json()) as unknown };
}

describe('payment groups in the fixture world', () => {
  it('answers To do, the Bank tab and the rules as the contracts say', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded', paymentRules: true });
    const todo = f.todo.response.parse((await call(fx, f.todo, {}, { group: 'choice', limit: '50' })).body);
    const groups = todo.paymentGroups ?? [];
    expect(groups.length).toBeGreaterThanOrEqual(3);
    expect(groups.map((g) => g.direction)).toContain('in');
    // A group's payments leave the rows.
    const inGroups = new Set(groups.flatMap((g) => g.lines.map((l) => l.id)));
    expect(todo.items.some((i) => i.bankLine && inGroups.has(i.bankLine.id))).toBe(false);
    expect(todo.invoiceWaits?.waiting).toBe(1);
    // The energy rule's three, the card payment Whombat paired with its invoice and the VAT refund it booked.
    expect(todo.ruleBooked).toMatchObject({ count: 5, paired: 1, sure: 1 });
    // The hosting payment past its two weeks asks for its invoice; the energy settlement waits on its size.
    const hints = todo.items.flatMap((i) => (i.paymentHint ? [i.paymentHint] : []));
    expect(hints.some((h) => h.invoice !== null)).toBe(true);
    expect(hints.some((h) => h.rule?.waits === 'amount')).toBe(true);

    const lines = f.bankLines.response.parse((await call(fx, f.bankLines, {}, { open: 'true' })).body);
    expect(lines.hints?.length).toBeGreaterThan(0);
    const rules = f.bankRules.response.parse((await call(fx, f.bankRules)).body).rules;
    expect(rules.map((r) => r.stoppedAt === null)).toEqual([true, false]);
    const booked = f.bankRuleBooked.response.parse((await call(fx, f.bankRuleBooked)).body).bookings;
    expect(booked).toHaveLength(5);
    expect(booked.filter((b) => b.paired)).toHaveLength(1);
    expect(booked.filter((b) => b.sure)).toHaveLength(1);
    expect(booked.every((b) => b.canUndo && !b.undone)).toBe(true);
  });

  it('answers a group together, keeps the rule when asked, and takes a rule’s booking back', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded', paymentRules: true });
    const todo = f.todo.response.parse((await call(fx, f.todo, {}, { group: 'choice', limit: '50' })).body);
    const telecom = todo.paymentGroups?.find((g) => g.hint.last !== null);
    if (!telecom) throw new Error('no group with a last answer');
    const kept = telecom.lines.slice(1).map((l) => l.id);
    const done = await call(
      fx,
      f.bankAnswerGroup,
      { bankLineId: telecom.line.id },
      {},
      {
        body: { answer: 'no_receipt_kind', accountCode: '4400', expectedDraft: null },
        bankLineIds: kept,
        remember: true,
      },
    );
    const parsed = f.bankAnswerGroup.response.parse(done.body);
    expect(parsed.done).toBe(kept.length);
    expect(parsed.rule?.answer).toEqual({ answer: 'no_receipt_kind', accountCode: '4400' });
    const after = f.todo.response.parse((await call(fx, f.todo, {}, { group: 'choice', limit: '50' })).body);
    expect(after.paymentGroups?.some((g) => g.key === telecom.key)).toBe(false);

    const [first] = f.bankRuleBooked.response.parse((await call(fx, f.bankRuleBooked)).body).bookings;
    if (!first) throw new Error('nothing booked');
    const undone = await call(
      fx,
      f.bankRuleUndo,
      { proposalId: first.proposalId },
      {},
      { idempotencyKey: 'undo_fixture_key_0001' },
    );
    expect(f.bankRuleUndo.response.parse(undone.body).bankLine.status).toBe('new');
    const again = f.bankRuleBooked.response.parse((await call(fx, f.bankRuleBooked)).body).bookings;
    expect(again.find((b) => b.proposalId === first.proposalId)?.undone).toBe(true);
  });

  it('keeps a card payment a booked invoice points to under that invoice, in no group', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded', paymentRules: true, itemPayment: true });
    const todo = f.todo.response.parse((await call(fx, f.todo, {}, { group: 'choice', limit: '50' })).body);
    const asked = todo.items.find((i) => i.itemAsk?.paidBy);
    const paidBy = asked?.itemAsk?.paidBy?.id;
    expect(paidBy).toBeTruthy();
    const inGroups = new Set((todo.paymentGroups ?? []).flatMap((g) => g.lines.map((l) => l.id)));
    expect(inGroups.has(paidBy as string)).toBe(false);
    // The printer's own card payments still wait together.
    expect(
      (todo.paymentGroups ?? []).some((g) => g.lines.some((l) => l.id.startsWith('fbn_fxprprint'))),
    ).toBe(true);
  });

  it('keeps nothing without the switch', async () => {
    const fx = createFinanceFixtures({ kind: 'seeded', paymentRules: false });
    const todo = f.todo.response.parse((await call(fx, f.todo, {}, { group: 'choice', limit: '50' })).body);
    expect(todo.paymentGroups).toBeUndefined();
    expect(f.bankRules.response.parse((await call(fx, f.bankRules)).body).rules).toEqual([]);
  });
});
