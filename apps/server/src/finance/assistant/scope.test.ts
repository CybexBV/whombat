/**
 * What a thread started from To do keeps to: a call may narrow it but never name another business or period, a period
 * asks To do for its rows one by one, and an answer counts as inside only when what it acts on waits there. The
 * selection only the server sets can't be posted by an agent.
 */
import { FinanceChatScope, type FinanceProposedAnswer, PostableCard } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { answerInScope, type ScopeWaiting, scopeFor, todoFilter } from './scope';

const BIZ = 'fad_one';
const OTHER = 'fad_two';

describe('the selection a thread keeps to', () => {
  it('needs a business or a period', () => {
    expect(FinanceChatScope.safeParse({}).success).toBe(false);
    expect(FinanceChatScope.safeParse({ period: '2026-Q1' }).success).toBe(true);
    expect(FinanceChatScope.safeParse({ period: 'Q1' }).success).toBe(false);
  });

  it('is never on a card an agent posts', () => {
    const posted = PostableCard.parse({
      kind: 'pill',
      text: 'Q1 2026',
      tone: 'neutral',
      financeScope: { period: '2026-Q1' },
    });
    expect(posted).not.toHaveProperty('financeScope');
  });

  it('narrows a read and refuses another business or period', () => {
    const thread = { administrationId: BIZ, period: '2026-Q1' };
    expect(scopeFor(thread, {})).toEqual(thread);
    expect(scopeFor(thread, { administrationId: BIZ })).toEqual(thread);
    expect(scopeFor({ administrationId: BIZ }, { period: '2026-Q2' })).toEqual({
      administrationId: BIZ,
      period: '2026-Q2',
    });
    expect(() => scopeFor(thread, { administrationId: OTHER })).toThrow();
    expect(() => scopeFor(thread, { period: '2026-Q2' })).toThrow();
    expect(scopeFor(null, { period: '2026-Q2' })).toEqual({ administrationId: undefined, period: '2026-Q2' });
  });

  it('reads a period row by row', () => {
    expect(todoFilter({ period: '2026-Q1' })).toEqual({ period: '2026-Q1', individual: true });
    expect(todoFilter({ administrationId: BIZ })).toEqual({ administrationId: BIZ });
    expect(todoFilter({})).toEqual({});
  });

  it('takes an answer only for what waits inside', () => {
    const w: ScopeWaiting = {
      bankLines: new Set(['fbl_in']),
      dossiers: new Set(['fdo_in']),
      suppliers: new Set(),
      businessGroups: new Set(),
      setup: new Set(),
      complete: true,
    };
    const pay = (id: string): FinanceProposedAnswer => ({
      kind: 'payment',
      bankLineId: id,
      answer: { answer: 'for_accountant' },
    });
    expect(answerInScope(pay('fbl_in'), w)).toBe(true);
    expect(answerInScope(pay('fbl_out'), w)).toBe(false);
    expect(answerInScope({ kind: 'receipt', dossierId: 'fdo_in', answer: 'cash' }, w)).toBe(true);
    // A supplier's choice and a group reach past the period: not unless their card waits inside.
    expect(
      answerInScope(
        { kind: 'supplier', administrationId: BIZ, counterpartyId: 'fcp_x', choice: 'private' },
        w,
      ),
    ).toBe(false);
    expect(answerInScope({ kind: 'setup_later', administrationId: BIZ, key: 'statements' }, w)).toBe(false);
  });
});
