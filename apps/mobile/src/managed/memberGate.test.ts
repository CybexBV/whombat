/** A member's phone asks for nothing of the owner's (members-channels.md): the gate on the session's calls. */
import type { ApplianceSession } from '@whombat/client/session';
import { describe, expect, it, vi } from 'vitest';
import { memberMayAsk, withMemberGate } from './memberGate';

function fakeSession() {
  const invoke = vi.fn(async (op: string) => ({ status: 200, body: { op }, requestId: 'r' }));
  const call = vi.fn(async (endpoint: { id: string }) => ({
    status: 200,
    body: { op: endpoint.id },
    requestId: 'r',
  }));
  const session = { invoke, call, state: 'open', close: () => 'closed' } as unknown as ApplianceSession;
  return { session, invoke, call };
}

describe('memberMayAsk', () => {
  it('opens exactly the ops a member’s session resolves', () => {
    expect(memberMayAsk('channels.list')).toBe(true);
    expect(memberMayAsk('me.get')).toBe(true);
    expect(memberMayAsk('enroll.invite.accept')).toBe(true);
    expect(memberMayAsk('enroll.link.create')).toBe(true);
    // Claiming and pairing are the owner's, though they share the enrollment channel's prefix.
    expect(memberMayAsk('enroll.claim.begin')).toBe(false);
    expect(memberMayAsk('conversations.bootstrap')).toBe(false);
    expect(memberMayAsk('members.list')).toBe(false);
    expect(memberMayAsk('approvals.decide')).toBe(false);
  });
});

describe('withMemberGate', () => {
  it('sends a member’s ops at once, and holds the owner’s until the role is known', async () => {
    const { session, invoke } = fakeSession();
    const { session: gated, gate } = withMemberGate(session);
    await gated.invoke('me.get', {});
    expect(invoke).toHaveBeenCalledTimes(1);
    const held = gated.invoke('conversations.bootstrap', {});
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(1);
    gate.set('owner');
    await expect(held).resolves.toMatchObject({ status: 200 });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('answers the owner’s ops itself for a member, as the box would', async () => {
    const { session, invoke, call } = fakeSession();
    const { session: gated, gate } = withMemberGate(session);
    const held = gated.invoke('appliance.status', {});
    gate.set('member');
    await expect(held).resolves.toMatchObject({ status: 404, body: { error: { code: 'unknown_op' } } });
    await expect(gated.call({ id: 'conversations.bootstrap' } as never, {} as never)).resolves.toMatchObject({
      status: 404,
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    await gated.call({ id: 'channels.list' } as never, {} as never);
    expect(call).toHaveBeenCalledTimes(1);
    expect(gate.role()).toBe('member');
  });

  it('lets an admin’s own ops through, and still nothing else of the owner’s', async () => {
    const { session, invoke } = fakeSession();
    const { session: gated, gate } = withMemberGate(session);
    gate.set('member', true);
    expect(gate.admin()).toBe(true);
    await expect(gated.invoke('members.invite', {})).resolves.toMatchObject({ status: 200 });
    await expect(gated.invoke('channels.create', {})).resolves.toMatchObject({ status: 200 });
    await expect(gated.invoke('members.setRole', {})).resolves.toMatchObject({ status: 404 });
    await expect(gated.invoke('members.remove', {})).resolves.toMatchObject({ status: 404 });
    expect(invoke).toHaveBeenCalledTimes(2);
    // Made a member again: the admin's ops close at once.
    gate.set('member', false);
    await expect(gated.invoke('members.invite', {})).resolves.toMatchObject({ status: 404 });
    expect(gate.role()).toBe('member');
  });

  it('keeps the session’s own fields', () => {
    const { session } = fakeSession();
    const { session: gated } = withMemberGate(session);
    expect((gated as unknown as { state: string }).state).toBe('open');
    expect((gated as unknown as { close: () => string }).close()).toBe('closed');
  });
});
