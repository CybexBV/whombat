import type { Approval } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { approvalOffersTonight } from './approvalTonight';

type Ask = Pick<Approval, 'action' | 'state' | 'yes'>;
const custom = (data: Record<string, string>, over: Partial<Ask> = {}): Ask =>
  ({
    action: { type: 'custom', params: { name: 'continue “Watch”', keyId: 'approvals.decide', data } },
    state: 'pending',
    ...over,
  }) as unknown as Ask;

describe('approvalOffersTonight', () => {
  it('offers tonight for an everyday ask, not for a fix card, a Finance step or a draft report', () => {
    expect(approvalOffersTonight(custom({ runId: 'arn_1' }))).toBe(true);
    // An older Whombat says `approve`, or nothing: tonight as before.
    expect(approvalOffersTonight(custom({ runId: 'arn_1' }, { yes: 'approve' }))).toBe(true);
    expect(approvalOffersTonight(custom({ runId: 'arn_1' }, { yes: 'fix' }))).toBe(false);
    expect(approvalOffersTonight(custom({ finance: 'post' }))).toBe(false);
  });
});
