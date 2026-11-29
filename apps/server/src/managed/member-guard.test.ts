import { MEMBER_SESSION_OPS } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { Services } from '../services';
import { guardMemberOp, MEMBER_GUARD_RULES } from './member-guard';

const member = { principalId: 'prn_noor', burrowId: 'bur_burrow-hq', access: 'ask' as const };
/** Nothing here reaches the database: a rule that tried would fail the test. */
const services = {} as Services;

describe('the member guard', () => {
  it('has a rule for every op a member may run, and none for anything else', () => {
    expect(Object.keys(MEMBER_GUARD_RULES).sort()).toEqual([...MEMBER_SESSION_OPS].sort());
  });

  it('refuses an op that isn’t a member’s, whatever its input', async () => {
    for (const op of ['members.list', 'conversations.bootstrap', 'channels.create', 'approvals.decide'])
      await expect(guardMemberOp(services, member, { op, channel: 'app' }, {}), op).rejects.toMatchObject({
        code: 'not_found',
      });
  });

  it('lets the enrollment channel’s ops through: they touch no channel', async () => {
    await expect(
      guardMemberOp(services, member, { op: 'enroll.invite.check', channel: 'enroll' }, {}),
    ).resolves.toBeUndefined();
  });

  it('shows a member only the live channels', async () => {
    await expect(
      guardMemberOp(services, member, { op: 'channels.list', channel: 'app' }, { query: { archived: true } }),
    ).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(
      guardMemberOp(services, member, { op: 'channels.list', channel: 'app' }, { query: {} }),
    ).resolves.toBeUndefined();
  });
});
