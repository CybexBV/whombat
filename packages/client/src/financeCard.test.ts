import type { Approval } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { isFinanceCard } from './financeCard';

const custom = (data: Record<string, string>) =>
  ({ action: { type: 'custom', params: { name: 'finance', data } } }) as unknown as Pick<Approval, 'action'>;

describe('isFinanceCard', () => {
  it('knows a Finance card by the act its data names, so it offers no later time', () => {
    expect(isFinanceCard(custom({ finance: 'post' }))).toBe(true);
    expect(isFinanceCard(custom({ draftId: 'trd_x' }))).toBe(false);
  });
});
